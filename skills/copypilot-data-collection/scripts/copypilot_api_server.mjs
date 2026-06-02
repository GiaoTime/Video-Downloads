import { createServer } from "node:http";

const PORT = Number(process.env.COPY_PILOT_API_PORT || process.env.PORT || 8787);
const API_KEY = process.env.COPY_PILOT_API_KEY || "";
const COPYPILOT_BASE_URL = process.env.COPYPILOT_UPSTREAM_BASE || "https://copypilot.cc";
const UPSTREAM_TIMEOUT_MS = Number(process.env.COPY_PILOT_TIMEOUT_MS || 90000);
const MAX_BODY_BYTES = Number(process.env.COPY_PILOT_MAX_BODY_BYTES || 1024 * 1024);

const jsonHeaders = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization,X-API-Key"
};

const server = createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") return write(res, 204, "");

    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, { ok: true, service: "copypilot-data-collection", auth: Boolean(API_KEY) });
    }

    if (req.method === "POST" && url.pathname === "/api/extract") {
      requireApiKey(req);
      const body = await readJson(req);
      return sendJson(res, 200, await extract(body));
    }

    if (req.method === "POST" && url.pathname === "/api/transcribe") {
      requireApiKey(req);
      return proxyTranscribe(req, res);
    }

    if (req.method === "GET" && url.pathname === "/api/video-proxy") {
      requireApiKey(req);
      return proxyMedia(res, "/api/video-proxy", url);
    }

    if (req.method === "GET" && url.pathname === "/api/image-proxy") {
      requireApiKey(req);
      return proxyMedia(res, "/api/image-proxy", url);
    }

    return sendJson(res, 404, { ok: false, message: "Not found" });
  } catch (error) {
    return sendJson(res, error.status || 500, {
      ok: false,
      message: error.message || "Server error",
      upstreamStatus: error.upstreamStatus
    });
  }
});

server.listen(PORT, () => {
  console.log(`CopyPilot data collection API listening on http://localhost:${PORT}`);
});

async function extract(input) {
  const sourceUrl = normalizeHttpUrl(input?.url);
  const type = String(input?.type || "auto");
  const includeRaw = Boolean(input?.includeRaw);
  const shouldTranscribe = Boolean(input?.transcribe);

  const extractResponse = await callCopyPilotJson("/api/extract", { url: sourceUrl, type });
  if (!extractResponse.ok) throw httpError(502, extractResponse.message || "CopyPilot extract failed");

  let data = extractResponse.data;
  let transcription = null;
  if (shouldTranscribe) {
    try {
      transcription = await callCopyPilotJson("/api/transcribe-link", { url: sourceUrl, type: "text" });
      if (transcription.ok && transcription.data) {
        data = {
          ...data,
          ...transcription.data,
          transcript: transcription.data.transcript || transcription.data.text || data?.transcript || "",
          publishedText: transcription.data.publishedText || data?.publishedText
        };
      }
    } catch (error) {
      transcription = { ok: false, message: error.message };
    }
  }

  return {
    ok: true,
    sourceUrl,
    type,
    data: normalizeResult(data, sourceUrl),
    upstream: {
      extract: pickUpstreamMeta(extractResponse),
      transcription: transcription ? pickUpstreamMeta(transcription) : undefined
    },
    raw: includeRaw ? data : undefined
  };
}

async function callCopyPilotJson(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(`${COPYPILOT_BASE_URL}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": COPYPILOT_BASE_URL,
        "Referer": `${COPYPILOT_BASE_URL}/video`,
        "User-Agent": browserUserAgent()
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await response.text();
    const json = parseJson(text);
    if (!response.ok) {
      throw httpError(502, compactUpstreamMessage(json?.message || text, response.status), response.status);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function proxyTranscribe(req, res) {
  const response = await fetch(`${COPYPILOT_BASE_URL}/api/transcribe`, {
    method: "POST",
    headers: {
      "Content-Type": req.headers["content-type"] || "multipart/form-data",
      "Referer": `${COPYPILOT_BASE_URL}/video`,
      "User-Agent": browserUserAgent()
    },
    body: req,
    duplex: "half"
  });
  const text = await response.text();
  const json = parseJson(text);
  if (!response.ok) {
    return sendJson(res, 502, {
      ok: false,
      message: compactUpstreamMessage(json?.message || text, response.status),
      upstreamStatus: response.status
    });
  }
  return sendJson(res, 200, json);
}

async function proxyMedia(res, upstreamPath, requestUrl) {
  const mediaUrl = normalizeHttpUrl(requestUrl.searchParams.get("url"));
  const upstreamUrl = `${COPYPILOT_BASE_URL}${upstreamPath}?url=${encodeURIComponent(mediaUrl)}`;
  const response = await fetch(upstreamUrl, {
    headers: {
      "Referer": `${COPYPILOT_BASE_URL}/video`,
      "User-Agent": browserUserAgent()
    }
  });
  if (!response.ok || !response.body) {
    return sendJson(res, 502, {
      ok: false,
      message: `CopyPilot proxy returned HTTP ${response.status}`,
      upstreamStatus: response.status
    });
  }
  res.writeHead(200, {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": response.headers.get("content-type") || "application/octet-stream",
    "Content-Disposition": response.headers.get("content-disposition") || "attachment",
    "Cache-Control": "no-store"
  });
  for await (const chunk of response.body) res.write(chunk);
  res.end();
}

function normalizeResult(raw, sourceUrl) {
  const item = unwrapItem(raw) || {};
  const title = firstString(
    raw?.title,
    item?.title,
    item?.desc,
    item?.description,
    item?.share_info?.title,
    item?.shareInfo?.title,
    item?.note?.title,
    item?.noteCard?.displayTitle,
    item?.itemInfo?.itemStruct?.desc,
    deepFind(raw, ["title", "displayTitle", "name"])
  );
  const publishedText = firstString(
    raw?.publishedText,
    item?.description,
    item?.desc,
    item?.caption,
    item?.share_info?.content,
    item?.shareInfo?.content,
    item?.share_info?.desc,
    item?.object_desc,
    item?.objectDesc,
    raw?.data?.caption,
    deepFind(raw, ["publishedText", "full_text", "content", "text", "description", "desc", "caption", "object_desc", "objectDesc"])
  );
  const transcript = firstString(raw?.transcript, raw?.text, item?.transcript, item?.text);
  const text = transcript || publishedText;
  const videos = unique([
    ...toArray(item?.video?.play_addr?.url_list),
    ...toArray(item?.video?.download_addr?.url_list),
    ...toArray(raw?.video?.play_addr?.url_list),
    ...toArray(raw?.video?.download_addr?.url_list),
    item?.video_url,
    raw?.video_url,
    ...(raw?.videos?.items || []).sort((a, b) => Number(b?.hasAudio) - Number(a?.hasAudio)).map((entry) => entry?.url),
    ...(raw?.photo?.mainMvUrls || []).map((entry) => entry?.url),
    ...(item?.mainMvUrls || []).map((entry) => entry?.url),
    ...findVideoUrls(item),
    ...findVideoUrls(raw)
  ].map(normalizeUrl).filter(isLikelyVideoUrl)).slice(0, 8);
  const images = unique([
    item?.cover?.url_list?.[0],
    imageUrl(item?.cover),
    item?.cover_url,
    item?.msg_cdn_url,
    ...toArray(item?.imageList).map(imageUrl),
    ...toArray(item?.images).map(imageUrl),
    ...toArray(item?.content?.article?.images).map(imageUrl),
    ...toArray(item?.image_post_info?.images).map(imageUrl),
    ...toArray(raw?.images).map(imageUrl),
    ...toArray(item?.thumbnails).map(imageUrl),
    ...toArray(raw?.thumbnails).map(imageUrl),
    ...findImageUrls(item),
    ...findImageUrls(raw)
  ].map(normalizeUrl).filter(Boolean)).slice(0, 8);
  const tags = unique([
    ...toArray(item?.tagList),
    ...toArray(item?.tag_list),
    ...toArray(item?.foot_tags),
    ...toArray(item?.tags),
    ...toArray(item?.hashtags),
    ...toArray(raw?.tags),
    ...toArray(raw?.hashtags),
    ...toArray(raw?.keywords)
  ].map(tagText).filter(Boolean).map(formatTag).concat(extractHashTags(`${publishedText} ${title}`)));

  return {
    title: cleanTitle(title || publishedText),
    tags,
    text,
    transcript,
    publishedText,
    videoDownloadUrls: videos.map((url) => ({
      url,
      proxyUrl: `/api/video-proxy?url=${encodeURIComponent(url)}`,
      upstreamProxyUrl: `${COPYPILOT_BASE_URL}/api/video-proxy?url=${encodeURIComponent(url)}`
    })),
    imageUrls: images.map((url, index) => ({
      url,
      proxyUrl: `/api/image-proxy?url=${encodeURIComponent(url)}&index=${index + 1}`,
      upstreamProxyUrl: `${COPYPILOT_BASE_URL}/api/image-proxy?url=${encodeURIComponent(url)}&index=${index + 1}`
    })),
    sourceUrl,
    hasTranscript: Boolean(transcript),
    transcriptSkipped: Boolean(raw?.transcriptSkipped),
    transcriptSkipReason: raw?.transcriptSkipReason || ""
  };
}

function unwrapItem(value) {
  if (!value) return null;
  if (Array.isArray(value)) return value[0]?.note_list?.[0] || value[0]?.data?.[0] || value[0] || null;
  return value.payload?.extra?.data?.[0]
    || value.payload?.detail?.data?.items?.[0]?.noteCard
    || value.payload?.detail?.data?.items?.[0]?.note_card
    || value.payload?.detail?.data?.items?.[0]
    || value.payload?.detail?.data?.noteCard
    || value.payload?.detail?.data?.note_card
    || value.payload?.detail?.data
    || value.payload?.extra?.data
    || value.payload?.extra
    || value.payload?.detail
    || value.aweme_details?.[0]
    || value.data?.aweme_details?.[0]
    || value.noteCard
    || value.note
    || value.article
    || value.mp_article
    || value.aweme_detail
    || value.itemInfo?.itemStruct
    || value.data?.items?.[0]?.noteCard
    || value.items?.[0]?.noteCard
    || value.data?.article
    || value.data?.mp_article
    || value.data?.noteCard
    || value.data?.note
    || (value.data?.caption ? value.data : null)
    || value.photo
    || value.data
    || null;
}

function findVideoUrls(value) {
  const output = [];
  walk(value, (node) => {
    if (typeof node === "string" && isLikelyVideoUrl(node)) output.push(node);
    if (!node || typeof node !== "object") return;
    const url = node.url || node.src || node.video_url || node.play_url || node.download_url;
    const hint = `${node.type || ""} ${node.mimeType || ""} ${node.format || ""} ${node.extension || ""}`;
    if (url && /video|mp4|webm|mov|m3u8/i.test(hint)) output.push(url);
  });
  return output;
}

function findImageUrls(value) {
  const output = [];
  walk(value, (node) => {
    if (typeof node === "string") {
      if (/https?:\/\/.+(?:\.(?:jpe?g|png|webp|gif)(?:[?#].*)?|mmbiz|qpic|wx_fmt|xhscdn|rednote|douyinpic)/i.test(node)) output.push(node);
      return;
    }
    if (node && typeof node === "object") {
      const url = imageUrl(node);
      if (url && /https?:\/\/.+(?:\.(?:jpe?g|png|webp|gif)(?:[?#].*)?|mmbiz|qpic|wx_fmt|xhscdn|rednote|douyinpic)/i.test(url)) output.push(url);
    }
  });
  return output;
}

function walk(value, visitor, seen = new Set()) {
  if (!value || seen.has(value)) return;
  visitor(value);
  if (typeof value !== "object") return;
  seen.add(value);
  for (const child of Object.values(value)) {
    if (child && (typeof child === "object" || typeof child === "string")) walk(child, visitor, seen);
  }
}

function imageUrl(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  const wbDefault = value.infoList?.find((entry) => entry?.imageScene === "WB_DFT");
  return value.urlDefault || value.src || value.data_src || value.dataSrc || wbDefault?.url || value.url || value.url_list?.[0] || value.display_image?.url_list?.[0] || value.urlPre || value.infoList?.[0]?.url || "";
}

function deepFind(root, keys) {
  const keySet = new Set(keys.map((key) => key.toLowerCase()));
  let found = "";
  walk(root, (node) => {
    if (found || !node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "string" && keySet.has(key.toLowerCase()) && value.trim()) {
        found = stripHtml(value).trim();
        return;
      }
    }
  });
  return found;
}

function toArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "object") {
    if (Array.isArray(value.items)) return value.items;
    if (Array.isArray(value.list)) return value.list;
    if (Array.isArray(value.data)) return value.data;
  }
  return [value];
}

function isLikelyVideoUrl(value) {
  const raw = String(value || "");
  const decoded = safeDecode(raw).toLowerCase();
  if (/mime=audio|audio\/|itag=(?:139|140|141|249|250|251)(?:[&?#]|$)/i.test(decoded)) return false;
  return /googlevideo\.com\/videoplayback|mime=video|video\/tos|douyinvod|\.mp4(?:[?#]|$)|\.webm(?:[?#]|$)|\.mov(?:[?#]|$)|\.m3u8(?:[?#]|$)/i.test(raw);
}

function tagText(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value.name || value.title || value.text || value.tag_name || value.keyword || "";
}

function formatTag(value) {
  const tag = String(value || "").replace(/^#/, "").replace(/\[话题\]$/g, "").trim();
  return tag ? `#${tag}` : "";
}

function extractHashTags(value) {
  return [...String(value || "").matchAll(/#[^\s#，,。；;]+/g)].map((match) => formatTag(match[0]));
}

function cleanTitle(value) {
  return String(value || "").trim().split(/[#\n\r]/)[0].replace(/^[\s"“”'‘’]+|[\s"“”'‘’]+$/g, "").replace(/[，,。；;！!？?]$/g, "").slice(0, 120);
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && stripHtml(value).trim()) return stripHtml(value).trim();
  }
  return "";
}

function stripHtml(value) {
  return String(value || "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

function normalizeUrl(value) {
  const url = String(value || "").trim();
  if (!url || !/^https?:\/\//i.test(url)) return "";
  return url.startsWith("http://") ? `https://${url.slice(7)}` : url;
}

function normalizeHttpUrl(value) {
  const url = normalizeUrl(value);
  if (!url) throw httpError(400, "A valid http(s) url is required");
  return url;
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function pickUpstreamMeta(value) {
  if (!value) return undefined;
  return { ok: Boolean(value.ok), message: value.message, transcriptSkipped: value.data?.transcriptSkipped };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, message: text };
  }
}

function compactUpstreamMessage(message, status) {
  const text = String(message || "").trim();
  if (!text) return `CopyPilot returned HTTP ${status}`;
  if (/<html[\s>]/i.test(text) || /<!DOCTYPE html>/i.test(text)) {
    const title = text.match(/<title>(.*?)<\/title>/is)?.[1]?.replace(/\s+/g, " ").trim();
    return title || `CopyPilot returned HTTP ${status}`;
  }
  return stripHtml(text).slice(0, 500) || `CopyPilot returned HTTP ${status}`;
}

async function readJson(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw httpError(413, "Request body too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, "Request body must be valid JSON");
  }
}

function requireApiKey(req) {
  if (!API_KEY) return;
  const authorization = String(req.headers.authorization || "");
  const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  const headerKey = req.headers["x-api-key"];
  const provided = bearer || (Array.isArray(headerKey) ? headerKey[0] : headerKey);
  if (provided === API_KEY) return;
  throw httpError(401, "Invalid or missing API key");
}

function sendJson(res, status, payload) {
  write(res, status, JSON.stringify(payload, null, 2), jsonHeaders);
}

function write(res, status, body, headers = jsonHeaders) {
  res.writeHead(status, headers);
  res.end(body);
}

function httpError(status, message, upstreamStatus) {
  const error = new Error(message);
  error.status = status;
  error.upstreamStatus = upstreamStatus;
  return error;
}

function browserUserAgent() {
  return "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
}
