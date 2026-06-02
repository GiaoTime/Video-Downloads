---
name: copypilot-data-collection
description: Data download and collection workflow for CopyPilot-supported public content links, share text, and local audio/video files. Use when the user asks to extract or collect titles, tags, published captions, spoken transcripts, video/image download URLs, article text, or to download media files from Douyin, TikTok, YouTube, Bilibili, Kuaishou, Weibo, X/Twitter, Instagram, Xiaohongshu, Lemon8, WeChat public articles, Zhihu, web articles, or local media.
---

# CopyPilot Data Collection

Use this skill for Step 1 of a content workflow: data download, collection, and initial organization. The job is to turn a shared link, complete share text, webpage/article URL, or local audio/video file into stable structured data and optionally save media assets to the system Downloads folder.

## Quick Start

Use the bundled script. It starts the local CopyPilot wrapper if needed.

```bash
node skills/copypilot-data-collection/scripts/collect.mjs \
  --text "完整分享文案或公开链接" \
  --download
```

For a local audio/video file:

```bash
node skills/copypilot-data-collection/scripts/collect.mjs \
  --file "/path/to/video.mp4"
```

The script prints JSON with:

- `content.title`
- `content.tags`
- `content.publishedText`
- `content.transcript`
- `assets.videoFile`
- `assets.videoUrls`
- `assets.imageUrls`
- `rawResultPath`

## Workflow

1. Extract the first public URL from the user text, or use the provided `--url`.
2. Ensure the local API server is running.
3. Call `/api/extract` for public links or `/api/transcribe` for local files.
4. Normalize results into the Step 1 output schema.
5. If `--download` is present and video URLs exist, download the first video to the system Downloads folder unless `--out-dir` is provided.
6. Return a concise summary to the user and link the downloaded file when present.

## Environment

Require:

- Node.js 20+
- Network access to `https://copypilot.cc`
- Public access to the target content link

Optional environment variables:

- `COPY_PILOT_API_BASE`: local wrapper URL, default `http://localhost:8787`
- `COPY_PILOT_API_PORT`: local wrapper port, default `8787`
- `COPY_PILOT_API_KEY`: optional local wrapper API key. If set, requests include `Authorization: Bearer ...`; if unset, the wrapper runs without local auth.

## Limits

- Only process public, reachable content. Private, deleted, expired, login-only, or platform-restricted content may fail.
- CopyPilot upstream may impose usage, rate, platform, or availability limits.
- Videos or audio longer than 5 minutes may return title, tags, published text, and media links, but may not return spoken transcript text.
- Do not bypass platform permissions, login requirements, copyright restrictions, or access controls.

## Resources

- `scripts/collect.mjs`: main entry for agents and workflows.
- `scripts/ensure_server.mjs`: checks and starts the local wrapper.
- `scripts/copypilot_api_server.mjs`: local CopyPilot API wrapper for extraction, transcription proxying, and media proxying.
