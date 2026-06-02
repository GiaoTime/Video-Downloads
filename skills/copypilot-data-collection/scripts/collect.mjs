import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const port = Number(process.env.COPY_PILOT_API_PORT || 8787);
const base = process.env.COPY_PILOT_API_BASE || `http://localhost:${port}`;
const apiKey = process.env.COPY_PILOT_API_KEY || "";
const workDir = path.join(process.cwd(), "work", "copypilot-data-collection");
fs.mkdirSync(workDir, { recursive: true });

execFileSync(process.execPath, [path.join(__dirname, "ensure_server.mjs")], { stdio: "pipe" });

const result = args.file ? await collectFile(args.file) : await collectLink();
const finalResult = await maybeDownload(result);
const rawResultPath = path.join(workDir, `result-${Date.now()}.json`);
fs.writeFileSync(rawResultPath, JSON.stringify(result.raw || result, null, 2));
finalResult.rawResultPath = rawResultPath;

console.log(JSON.stringify(finalResult, null, 2));

async function collectLink() {
  const input = args.text || args.url || "";
  const url = args.url || extractUrl(input);
  if (!url) throw new Error("No public URL found. Provide --url or --text containing a URL.");
  const response = await fetch(`${base}/api/extract`, {
    method: "POST",
    headers: jsonHeaders(),
    body: JSON.stringify({
      url,
      type: args.type || "auto",
      transcribe: args.transcribe !== "false",
      includeRaw: args.includeRaw === "true"
    })
  });
  const raw = await response.json();
  if (!response.ok || !raw.ok) throw new Error(raw.message || `extract failed: HTTP ${response.status}`);
  const data = raw.data || {};
  return {
    step: "data-download-collection",
    ok: true,
    source: { input, url, platform: detectPlatform(url), kind: "link" },
    content: {
      title: data.title || "",
      tags: data.tags || [],
      publishedText: data.publishedText || "",
      transcript: data.transcript || data.text || ""
    },
    assets: {
      videoFile: "",
      videoUrls: (data.videoDownloadUrls || []).map((entry) => entry.url),
      imageUrls: (data.imageUrls || []).map((entry) => entry.url),
      firstProxyUrl: data.videoDownloadUrls?.[0]?.proxyUrl || ""
    },
    limits: {
      transcriptSkipped: Boolean(data.transcriptSkipped),
      reason: data.transcriptSkipReason || ""
    },
    raw
  };
}

async function collectFile(filePath) {
  const absolutePath = path.resolve(filePath);
  if (!fs.existsSync(absolutePath)) throw new Error(`File not found: ${absolutePath}`);
  const form = new FormData();
  const bytes = fs.readFileSync(absolutePath);
  form.set("file", new Blob([bytes]), path.basename(absolutePath));
  form.set("durationSeconds", String(args.durationSeconds || 0));
  const response = await fetch(`${base}/api/transcribe`, {
    method: "POST",
    headers: authHeaders(),
    body: form
  });
  const raw = await response.json();
  if (!response.ok || !raw.ok) throw new Error(raw.message || `transcribe failed: HTTP ${response.status}`);
  const data = raw.data || {};
  return {
    step: "data-download-collection",
    ok: true,
    source: { input: absolutePath, url: "", platform: "local-file", kind: "file" },
    content: {
      title: data.title || path.basename(absolutePath),
      tags: data.tags || [],
      publishedText: data.publishedText || "",
      transcript: data.transcript || data.text || ""
    },
    assets: {
      videoFile: absolutePath,
      videoUrls: [],
      imageUrls: [],
      firstProxyUrl: ""
    },
    limits: {
      transcriptSkipped: Boolean(data.transcriptSkipped),
      reason: data.transcriptSkipReason || raw.message || ""
    },
    raw
  };
}

async function maybeDownload(result) {
  const output = structuredCloneWithoutRaw(result);
  if (!args.download || !result.assets.firstProxyUrl) return output;
  const outDir = path.resolve(args.outDir || defaultDownloadsDir());
  fs.mkdirSync(outDir, { recursive: true });
  const safeTitle = sanitizeFilename(result.content.title || "copypilot-video");
  const outFile = path.join(outDir, `${safeTitle}-${Date.now()}.mp4`);
  const response = await fetch(`${base}${result.assets.firstProxyUrl}`, { headers: authHeaders() });
  if (!response.ok || !response.body) throw new Error(`download failed: HTTP ${response.status} ${await response.text()}`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(outFile));
  output.assets.videoFile = outFile;
  output.assets.videoFileBytes = fs.statSync(outFile).size;
  return output;
}

function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) parsed[key] = true;
    else {
      parsed[key] = next;
      i += 1;
    }
  }
  return parsed;
}

function extractUrl(text) {
  return String(text || "").match(/https?:\/\/[^\s，。]+/i)?.[0] || "";
}

function detectPlatform(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes("douyin")) return "douyin";
    if (host.includes("tiktok")) return "tiktok";
    if (host.includes("youtube") || host.includes("youtu.be")) return "youtube";
    if (host.includes("bilibili") || host.includes("b23.tv")) return "bilibili";
    if (host.includes("kuaishou") || host.includes("gifshow")) return "kuaishou";
    if (host.includes("xiaohongshu") || host.includes("xhs")) return "xiaohongshu";
    if (host.includes("instagram")) return "instagram";
    if (host.includes("weibo")) return "weibo";
    if (host.includes("twitter") || host === "x.com" || host.endsWith(".x.com")) return "x-twitter";
    if (host.includes("mp.weixin.qq.com")) return "wechat-article";
    if (host.includes("zhihu")) return "zhihu";
    return host.replace(/^www\./, "").split(".")[0] || "unknown";
  } catch {
    return "unknown";
  }
}

function jsonHeaders() {
  return { "Content-Type": "application/json", ...authHeaders() };
}

function authHeaders() {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

function defaultDownloadsDir() {
  return path.join(os.homedir(), "Downloads");
}

function sanitizeFilename(value) {
  return String(value || "copypilot-video").replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "copypilot-video";
}

function structuredCloneWithoutRaw(value) {
  return JSON.parse(JSON.stringify({ ...value, raw: undefined }));
}
