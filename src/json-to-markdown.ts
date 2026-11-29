import { readFile } from "node:fs/promises";
import { contentAssetPrefix, escapeHtml, prepareContentExport, readContentExportOptions, writeContentExport, type ContentExportTarget } from "./content-export.js";
import { loadEnvironment } from "./env.js";

export function readMarkdownOptions(argv: string[], environment: NodeJS.ProcessEnv = process.env) {
  return readContentExportOptions("markdown", argv, environment);
}

function inline(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/[\\`*_[\]<>]/g, "\\$&");
}

export function renderContentMarkdown(payload: unknown, imageUrlPrefix = "images", width = 120, requireImages = true, timeZone = "Asia/Shanghai", sortOrder: ContentExportTarget["sortOrder"] = "asc") {
  const content = prepareContentExport(payload, "markdown", width, requireImages, timeZone, sortOrder);
  let postNumber = 0;
  const sections = content.sections.map(({ batch, posts }) => {
    const label = batch ? `## 第 ${batch.number} 批 · ${batch.imported ? "本地补录" : "新增"} ${batch.recordCount} 条\n\n${batch.imported ? "Telegram Desktop 导入完成" : "采集完成"}：${batch.finishedAt ?? "未知"}${batch.incomplete ? " · 部分采集" : ""}` : "";
    const renderedPosts = posts.map(({ text, date, imageFiles }) => {
      const images = imageFiles.map((fileName, index) => {
        const url = escapeHtml(`${imageUrlPrefix}/${fileName}`);
        return `<a href="${url}"><img src="${url}" alt="图片 ${index + 1}" width="${content.thumbnailWidth}" loading="lazy"></a>`;
      });
      const quote = text.trim() ? text.split(/\r\n|\n|\r/).map((line) => `> ${line}${line ? "  " : ""}`).join("\n") : "";
      // Zed routes standalone HTML blocks through its image parser, unlike bare inline HTML.
      const gallery = images.length ? `<p>\n${images.join(" ")}\n</p>` : "";
      postNumber += 1;
      return [`${batch ? "###" : "##"} ${postNumber}`, `发布日期：${date ?? "未知"}`, quote, gallery].filter(Boolean).join("\n\n");
    });
    return [label, renderedPosts.join("\n\n---\n\n")].filter(Boolean).join("\n\n");
  });
  const { exported, skipped, imageCount, assets } = content;
  const incomplete = content.incomplete ? "> 原始 JSON 标记为未完成采集，本文仅包含其中已导出的内容。\n\n" : "";
  const snapshot = content.finishedAt ? `快照采集完成：${content.finishedAt}\n\n` : "";
  const markdown = `# ${inline(content.folder)} · 消息内容\n\n${incomplete}${snapshot}${content.hasBatches ? "批次内排序" : "排序"}：${content.orderLabel}。\n\n共 ${content.recordCount} 条内容，导出 ${exported} 条${requireImages ? "带图片的" : ""}内容、${imageCount} 张图片，跳过 ${skipped} 条内容。\n\n${sections.join("\n\n---\n\n")}\n`;
  return { markdown, exported, skipped, imageCount, assets };
}

export async function writeContentMarkdown(payload: unknown, options: ContentExportTarget) {
  const prefix = contentAssetPrefix(options, "markdown");
  const result = renderContentMarkdown(payload, prefix, options.imageWidth, options.requireImages, options.timeZone, options.sortOrder);
  await writeContentExport(options, result.markdown, result.assets);
  return result;
}

export async function jsonToMarkdown(argv: string[]): Promise<void> {
  loadEnvironment();
  const options = readMarkdownOptions(argv);
  if (options.help) {
    console.log("npm run json-to-markdown -- [--input <JSON路径>] [--output <Markdown路径>] [--assets-dir <图片目录>] [--image-width <像素>] [--timezone <时区>] [--sort-order asc|desc|source] [--include-text-only | --images-only]\n默认只保留带图片条目，按批次显示分割线、采集时间和新增条数；每批按发布日期从早到晚排列，可用 TELEGRAM_MARKDOWN_SORT_ORDER 配置排序。每条标注原消息时间，默认 Asia/Shanghai，可用 TELEGRAM_MARKDOWN_TIMEZONE 配置。\n图片默认宽 120px，使用兼容 Zed 的独立 HTML 段落紧凑排列、自动换行，点击查看原图。不显示来源链接，不调用 Telegram、OCR 或模型。");
    return;
  }
  const payload: unknown = JSON.parse(await readFile(options.input, "utf8"));
  const result = await writeContentMarkdown(payload, options);
  console.log(`已转换 ${result.exported} 条内容、${result.imageCount} 张图片（${result.assets.length} 个图片文件），跳过 ${result.skipped} 条内容；输出：${options.output}\n图片目录：${options.assetsDirectory}`);
}
