import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { archiveBatchNumber, archiveRecordId, replaceArchiveFile } from "./scan-archive.js";

type ExportFormat = "markdown" | "html";
type SortOrder = "asc" | "desc" | "source";
export const sortOrderLabels: Record<SortOrder, string> = {
  asc: "发布日期从早到晚",
  desc: "发布日期从晚到早",
  source: "原始 JSON 顺序",
};
type Asset = { fileName: string; bytes: Buffer };
type Batch = { number: number; recordCount: number; recordIds: string[]; finishedAt: string | null; incomplete: boolean; imported: boolean };
type Post = { id?: string; text: string; date: string | null; imageFiles: string[]; timestamp: number | null; sourceIndex: number };
export type ContentExportTarget = {
  output: string;
  assetsDirectory: string;
  imageWidth?: number;
  requireImages?: boolean;
  timeZone?: string;
  sortOrder?: SortOrder;
};

function exportName(format: ExportFormat) { return format === "markdown" ? "Markdown" : "HTML"; }

function imageWidth(value: string | number, format: ExportFormat): number {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw new Error(`TELEGRAM_${format.toUpperCase()}_IMAGE_WIDTH / --image-width 必须是正整数（像素）。`);
  }
  return Number(value);
}

function publicationDateFormatter(timeZone: string, format: ExportFormat): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  } catch { throw new Error(`TELEGRAM_${format.toUpperCase()}_TIMEZONE / --timezone 不是有效时区。`); }
}

function timestamp(value: unknown): number | null {
  const date = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(date) ? null : date;
}

function parseSortOrder(value: string, format: ExportFormat): SortOrder {
  if (value !== "asc" && value !== "desc" && value !== "source") {
    throw new Error(`TELEGRAM_${format.toUpperCase()}_SORT_ORDER / --sort-order 必须是 asc、desc 或 source。`);
  }
  return value;
}

const defaultImageWidths = { markdown: 120, html: 96 };

export function readContentExportOptions(format: ExportFormat, argv: string[], environment: NodeJS.ProcessEnv = process.env) {
  const prefix = `TELEGRAM_${format.toUpperCase()}_`;
  let input = environment[`${prefix}INPUT`]?.trim()
    || resolve(environment.TELEGRAM_SCAN_OUTPUT?.trim() || "weight-scan", environment.TELEGRAM_SCAN_EXPORT_FILE?.trim() || "folder-content.json");
  let output = environment[`${prefix}OUTPUT`]?.trim();
  let assetsDirectory = environment[`${prefix}ASSETS_DIR`]?.trim();
  let width = environment[`${prefix}IMAGE_WIDTH`]?.trim() || String(defaultImageWidths[format]);
  let requireImages = environment[`${prefix}REQUIRE_IMAGES`]?.trim() || "true";
  let timeZone = environment[`${prefix}TIMEZONE`]?.trim() || "Asia/Shanghai";
  let sortOrder = environment[`${prefix}SORT_ORDER`]?.trim() || "asc";
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--help") { help = true; continue; }
    if (arg === "--images-only") { requireImages = "true"; continue; }
    if (arg === "--include-text-only") { requireImages = "false"; continue; }
    if (!["--input", "--output", "--assets-dir", "--image-width", "--timezone", "--sort-order"].includes(arg)) throw new Error(`未知转换参数: ${arg}`);
    const value = argv[++i];
    if (!value?.trim() || value.startsWith("--")) throw new Error(`${arg} 缺少路径。`);
    if (arg === "--input") input = value;
    else if (arg === "--output") output = value;
    else if (arg === "--assets-dir") assetsDirectory = value;
    else if (arg === "--image-width") width = value;
    else if (arg === "--timezone") timeZone = value;
    else sortOrder = value;
  }
  const extensions = format === "markdown" ? [".md", ".markdown"] : [".html", ".htm"];
  input = resolve(input);
  output = resolve(output || `${input.slice(0, input.length - extname(input).length)}${extensions[0]}`);
  if (input.toLowerCase() === output.toLowerCase()) throw new Error(`${exportName(format)} 输出路径不能与输入 JSON 相同。`);
  if (!extensions.includes(extname(output).toLowerCase())) throw new Error(`输出文件必须使用 ${extensions.join(" 或 ")} 扩展名。`);
  assetsDirectory = resolve(dirname(output), assetsDirectory || `${basename(output, extname(output))}.assets`);
  if (!["true", "false"].includes(requireImages)) throw new Error(`${prefix}REQUIRE_IMAGES 必须是 true 或 false。`);
  publicationDateFormatter(timeZone, format);
  return { input, output, assetsDirectory, imageWidth: imageWidth(width, format), requireImages: requireImages === "true", timeZone, sortOrder: parseSortOrder(sortOrder, format), help };
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function imageAsset(value: unknown, context: string): Asset {
  if (!value || typeof value !== "object" || !("base64" in value) || typeof value.base64 !== "string"
    || !("mimeType" in value) || typeof value.mimeType !== "string") throw new Error(`${context} 缺少 base64 或 mimeType。`);
  const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
    "image/gif": "gif", "image/bmp": "bmp", "image/avif": "avif", "image/svg+xml": "svg" };
  const extension = extensions[value.mimeType.toLowerCase()];
  if (typeof extension !== "string") throw new Error(`${context} 不支持图片类型 ${value.mimeType}。`);
  const bytes = Buffer.from(value.base64, "base64");
  if (!bytes.length || bytes.toString("base64") !== value.base64) throw new Error(`${context} 的 Base64 无效。`);
  const hash = createHash("sha256").update(bytes).digest("hex");
  if ("sha256" in value && value.sha256 !== hash) throw new Error(`${context} 的 SHA-256 校验失败。`);
  if ("byteLength" in value && value.byteLength !== bytes.length) throw new Error(`${context} 的字节数校验失败。`);
  return { fileName: `${hash}.${extension}`, bytes };
}

export function prepareContentExport(payload: unknown, format: ExportFormat, width = defaultImageWidths[format], requireImages = true,
  timeZone = "Asia/Shanghai", sortOrder: SortOrder = "asc") {
  const thumbnailWidth = imageWidth(width, format);
  const formatter = publicationDateFormatter(timeZone, format);
  const formattedDate = (date: number | null) => {
    if (date === null) return null;
    const parts = Object.fromEntries(formatter.formatToParts(new Date(date)).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}（${timeZone}）`;
  };
  if (!payload || typeof payload !== "object" || !("records" in payload) || !Array.isArray(payload.records)) {
    throw new Error("输入 JSON 缺少 records 数组，请使用 scan 导出的 JSON。");
  }
  const folder = "folder" in payload && typeof payload.folder === "string" ? payload.folder : "Telegram";
  const order = parseSortOrder(sortOrder, format);
  const records = payload.records.map((row, index) => {
    if (!row || typeof row !== "object" || typeof row.text !== "string") throw new Error(`records[${index}].text 必须是字符串。`);
    const date = Array.isArray(row.sources) ? row.sources[0]?.date : undefined;
    const id = typeof row.id === "string" && archiveRecordId.test(row.id) ? row.id : undefined;
    return { row, id, index, timestamp: timestamp(date) };
  });
  const hasBatches = "batches" in payload;
  const groups: Array<{ batch?: Batch; records: typeof records }> = [];
  if (hasBatches) {
    if (!Array.isArray(payload.batches)) throw new Error("输入 JSON 的 batches 必须是数组。");
    let offset = 0;
    let previousNumber = -1;
    for (const [index, batch] of payload.batches.entries()) {
      if (!Number.isSafeInteger(batch?.recordCount) || batch.recordCount <= 0 || offset + batch.recordCount > records.length) {
        throw new Error(`batches[${index}].recordCount 超出归档记录范围。`);
      }
      const { recordCount } = batch;
      const number = archiveBatchNumber(batch.number, previousNumber, index);
      const batchRecords = records.slice(offset, offset + recordCount);
      const recordIds = batchRecords.flatMap(({ id }) => id ? [id] : []);
      groups.push({ batch: { number, recordCount, recordIds, finishedAt: formattedDate(timestamp(batch.finishedAt)),
        incomplete: batch.complete === false, imported: batch.origin === "telegram_desktop_html" }, records: batchRecords });
      offset += recordCount;
      previousNumber = number;
    }
    if (offset !== records.length) throw new Error("批次记录数与 records 不一致。");
  } else {
    groups.push({ records });
  }
  const compareRecords = (left: typeof records[number], right: typeof records[number]) => {
    if (left.timestamp === null) return right.timestamp === null ? left.index - right.index : 1;
    if (right.timestamp === null) return -1;
    return (order === "asc" ? 1 : -1) * (left.timestamp - right.timestamp) || left.index - right.index;
  };
  const assets = new Map<string, Asset>();
  const sections: Array<{ batch?: Batch; posts: Post[] }> = [];
  let exported = 0;
  let imageCount = 0;
  let skipped = 0;
  for (const { batch, records: batchRecords } of groups) {
    if (order !== "source") batchRecords.sort(compareRecords);
    const posts: Post[] = [];
    for (const { row, id, index, timestamp } of batchRecords) {
      if (row.images !== undefined && !Array.isArray(row.images)) throw new Error(`records[${index}].images 必须是数组。`);
      const imageFiles = (row.images ?? []).map((image: unknown, imageIndex: number) => {
        const asset = imageAsset(image, `records[${index}].images[${imageIndex}]`);
        if (!assets.has(asset.fileName)) assets.set(asset.fileName, asset);
        imageCount += 1;
        return asset.fileName;
      });
      if (!imageFiles.length && (requireImages || !row.text.trim())) { skipped += 1; continue; }
      exported += 1;
      posts.push({ id, text: row.text, date: formattedDate(timestamp), imageFiles, timestamp, sourceIndex: index });
    }
    if (posts.length) sections.push({ batch, posts });
  }
  const finishedAt = formattedDate(timestamp("finishedAt" in payload ? payload.finishedAt : undefined));
  const incomplete = "complete" in payload && payload.complete === false;
  return { folder, finishedAt, incomplete, hasBatches, orderLabel: sortOrderLabels[order], sortOrder: order, thumbnailWidth, recordCount: records.length, sections,
    exported, skipped, imageCount, assets: [...assets.values()] };
}

export function contentAssetPrefix(options: ContentExportTarget, format: ExportFormat): string {
  const assetPath = relative(dirname(options.output), options.assetsDirectory);
  if (isAbsolute(assetPath)) throw new Error(`图片目录必须与 ${exportName(format)} 位于同一驱动器，以生成相对图片链接。`);
  return assetPath.split(sep).map((part) => encodeURIComponent(part).replace(/\(/g, "%28").replace(/\)/g, "%29")).join("/") || ".";
}

export async function writeContentExport(options: ContentExportTarget, content: string, assets: Asset[]): Promise<void> {
  await mkdir(dirname(options.output), { recursive: true });
  if (assets.length) await mkdir(options.assetsDirectory, { recursive: true });
  for (const asset of assets) await writeFile(resolve(options.assetsDirectory, asset.fileName), asset.bytes);
  await replaceArchiveFile(options.output, (file) => file.writeFile(content, "utf8"));
}
