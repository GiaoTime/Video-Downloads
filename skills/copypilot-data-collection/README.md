# CopyPilot Data Collection Skill

`copypilot-data-collection` 是第一阶段「数据下载收集整理」工具。它把分享链接、完整分享文案、网页文章链接、本地视频或本地音频文件整理成稳定 JSON，并可把视频素材下载到系统下载文件夹。

目标很简单：任何人、任何设备、任何 agent，只要满足基础环境，拿来就用。

## 能做什么

输入：

- 完整分享文案
- 公开内容链接
- 本地视频文件
- 本地音频文件

输出：

- 标题
- 标签
- 发布文案
- 口播原文转写
- 视频下载地址
- 图片素材地址
- 文章正文
- 可选：下载到本地 `Downloads` 的视频文件

## 运行环境

必需：

- Node.js 20+
- 能访问 `https://copypilot.cc`
- 能访问目标内容平台的公开链接
- macOS / Linux / Windows 均可运行

可选：

- `COPY_PILOT_API_KEY`：如果希望本地 API 开启鉴权，就设置这个环境变量。
- `COPY_PILOT_API_PORT`：本地 API 端口，默认 `8787`。
- `COPY_PILOT_API_BASE`：本地 API 地址，默认 `http://localhost:8787`。

默认情况下，不设置 `COPY_PILOT_API_KEY` 也能使用，避免复杂配置。

## 使用方式

分享文案或链接：

```bash
node skills/copypilot-data-collection/scripts/collect.mjs \
  --text "复制来的完整分享文案或公开链接" \
  --download
```

只传链接：

```bash
node skills/copypilot-data-collection/scripts/collect.mjs \
  --url "https://v.douyin.com/example/" \
  --download
```

本地视频或音频：

```bash
node skills/copypilot-data-collection/scripts/collect.mjs \
  --file "/path/to/video.mp4"
```

指定下载目录：

```bash
node skills/copypilot-data-collection/scripts/collect.mjs \
  --text "完整分享文案" \
  --download \
  --out-dir "$HOME/Downloads"
```

## 输出结构

```json
{
  "step": "data-download-collection",
  "ok": true,
  "source": {
    "input": "...",
    "url": "https://...",
    "platform": "douyin"
  },
  "content": {
    "title": "...",
    "tags": ["#..."],
    "publishedText": "...",
    "transcript": "..."
  },
  "assets": {
    "videoFile": "/Users/name/Downloads/video.mp4",
    "videoUrls": ["https://..."],
    "imageUrls": ["https://..."]
  },
  "limits": {
    "transcriptSkipped": false,
    "reason": ""
  },
  "rawResultPath": "work/copypilot-data-collection/result.json"
}
```

标题、标签、发布文案、口播原文默认不单独保存为文本文件，而是作为 JSON 返回给 agent 或工作流。视频文件会在指定 `--download` 时保存到下载文件夹，方便后续工作流继续处理。

## 核心功能

- 首页
- 提取视频
- 提取文案
- 提取图文
- 提取文章

## 热门工具

- 抖音视频提取
- 快手视频提取
- YouTube 视频提取
- 视频号视频提取
- 皮皮虾视频提取
- 小红书图文提取
- Lemon8 图文提取
- 公众号文章提取
- 知乎文章提取
- 视频转文字
- 本地视频提取文案
- TikTok 视频提取
- B站视频提取
- 微博视频提取
- X/Twitter 内容提取
- Instagram 视频提取
- Instagram 图文提取
- 微博图文提取
- 公众号二创排版
- 网页文章提取
- 音频转文字
- 本地音频提取文案

## 限制说明

- 只能处理公开可访问内容。
- 私密、删除、过期、需要登录或平台限制的内容可能失败。
- CopyPilot 上游可能有免费额度、频率限制、平台解析限制或临时不可用。
- 超过 5 分钟的视频/音频，可能只返回标题、发布文案、标签和素材链接，不提供口播原文转写。
- 本 skill 不绕过平台权限、版权限制、登录限制或访问控制。
