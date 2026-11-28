import { readFile } from "node:fs/promises";
import { contentAssetPrefix, escapeHtml, prepareContentExport, readContentExportOptions, writeContentExport, type ContentExportTarget } from "./content-export.js";
import { loadEnvironment } from "./env.js";

const styles = `
  :root {
    color-scheme: light dark;
    --background: #f6f7f5;
    --surface: #fff;
    --text: #1c2521;
    --muted: #55625c;
    --line: #dce3de;
    --accent: #305e4d;
    --fill: #edf3ef;
    background: var(--background);
    color: var(--text);
    font: 15px/1.55 system-ui, "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --background: #161b19;
      --surface: #1e2522;
      --text: #e2ebe5;
      --muted: #aebcb4;
      --line: #37443d;
      --accent: #a3cfb7;
      --fill: #28352e;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; }
  .archive { max-width: 820px; min-height: 100vh; margin-inline: auto; background: var(--surface); }
  .archive-header { padding: 28px 32px 20px; border-bottom: 1px solid var(--line); }
  h1 { margin: 0 0 6px; font-size: 24px; line-height: 1.3; overflow-wrap: anywhere; }
  .archive-meta, .batch-meta, .date, .empty { color: var(--muted); font-size: 13px; }
  .archive-meta { margin: 4px 0 0; }
  .notice { margin: 12px 0 0; padding: 8px 12px; background: var(--fill); color: var(--accent); border-radius: 4px; }
  main { padding: 0 32px 32px; }
  .batch + .batch { margin-top: 24px; }
  .batch-header { padding: 12px 0 8px; border-bottom: 1px solid var(--line); }
  .batch-header h2 { color: var(--accent); font-size: 15px; margin: 0; }
  .batch-meta { margin: 2px 0 0; }
  article { padding: 12px 0; border-bottom: 1px solid var(--line); }
  .date { margin: 0 0 6px; font-variant-numeric: tabular-nums; }
  .photos { display: flex; flex-wrap: wrap; gap: 4px; }
  .photo {
    display: block;
    width: min(var(--thumbnail-width), 100%);
    aspect-ratio: 3 / 4;
    overflow: hidden;
    border-radius: 4px;
    background: var(--fill);
  }
  .photo img { display: block; width: 100%; height: 100%; object-fit: cover; }
  .photo:hover, .photo:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .caption { margin: 8px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  @media (max-width: 600px) {
    .archive-header { padding: 20px 16px 16px; }
    main { padding-inline: 16px; }
  }
`;

export function renderContentHtml(payload: unknown, imageUrlPrefix = "images", width?: number, requireImages?: boolean,
  timeZone?: string, sortOrder?: ContentExportTarget["sortOrder"]) {
  const content = prepareContentExport(payload, "html", width, requireImages, timeZone, sortOrder);
  const title = `${escapeHtml(content.folder)} · 消息内容`;
  const sections = content.sections.map(({ batch, posts }) => {
    const heading = batch ? `<header class="batch-header">
  <h2>第 ${batch.number} 批 · 新增 ${batch.recordCount} 条</h2>
  <p class="batch-meta">采集完成：${escapeHtml(batch.finishedAt ?? "未知")}${batch.incomplete ? " · 部分采集" : ""}</p>
</header>` : "";
    const articles = posts.map(({ text, date, imageFiles }) => {
      const images = imageFiles.map((fileName, index) => {
        const url = escapeHtml(`${imageUrlPrefix}/${fileName}`);
        // SVG thumbnails are rendered as images. Download the original to avoid opening it as an active document.
        const link = fileName.endsWith(".svg") ? "download" : 'target="_blank" rel="noopener"';
        const alt = fileName.endsWith(".svg") ? "下载原图" : "查看原图";
        return `<a class="photo" href="${url}" ${link}><img src="${url}" alt="${alt} ${index + 1}" loading="lazy" decoding="async"></a>`;
      });
      const gallery = images.length ? `<div class="photos">\n${images.join("\n")}\n</div>` : "";
      const caption = text.trim() ? `<p class="caption">${escapeHtml(text)}</p>` : "";
      return `<article>
<p class="date">发布日期：${escapeHtml(date ?? "未知")}</p>
${[gallery, caption].filter(Boolean).join("\n")}
</article>`;
    });
    return `<section class="batch">\n${[heading, ...articles].filter(Boolean).join("\n")}\n</section>`;
  });
  const finishedAt = content.finishedAt ? `<p class="archive-meta">采集完成：${escapeHtml(content.finishedAt)}</p>` : "";
  const notice = content.incomplete ? '<p class="notice">归档含未完成的采集批次。</p>' : "";
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${title}</title>
<style>
  .archive { --thumbnail-width: ${content.thumbnailWidth}px; }
${styles}</style>
</head>
<body>
<div class="archive">
<header class="archive-header">
<h1>${title}</h1>
<p class="archive-meta">显示 ${content.exported} / ${content.recordCount} 条 · ${content.imageCount} 张图片 · ${content.hasBatches ? "批次内排序：" : ""}${content.orderLabel}</p>
${finishedAt}
${notice}
</header>
<main>
${sections.join("\n") || '<p class="empty">没有可显示的消息。</p>'}
</main>
</div>
</body>
</html>
`;
  const { exported, skipped, imageCount, assets } = content;
  return { html, exported, skipped, imageCount, assets };
}

export async function writeContentHtml(payload: unknown, options: ContentExportTarget) {
  const prefix = contentAssetPrefix(options, "html");
  const result = renderContentHtml(payload, prefix, options.imageWidth, options.requireImages, options.timeZone, options.sortOrder);
  await writeContentExport(options, result.html, result.assets);
  return result;
}

export async function jsonToHtml(argv: string[]): Promise<void> {
  loadEnvironment();
  const options = readContentExportOptions("html", argv);
  if (options.help) {
    console.log("npm run json-to-html -- [--input <JSON路径>] [--output <HTML路径>] [--assets-dir <图片目录>] [--image-width <像素>] [--timezone <时区>] [--sort-order asc|desc|source] [--include-text-only | --images-only]\n默认输出与输入同名的 .html。页面按批次展示带图消息和发布日期，缩略图宽度默认 96px。\n可用 TELEGRAM_HTML_* 配置上述选项。");
    return;
  }
  const payload: unknown = JSON.parse(await readFile(options.input, "utf8"));
  const result = await writeContentHtml(payload, options);
  console.log(`已转换 ${result.exported} 条内容、${result.imageCount} 张图片（${result.assets.length} 个图片文件），跳过 ${result.skipped} 条内容；输出：${options.output}\n图片目录：${options.assetsDirectory}`);
}
