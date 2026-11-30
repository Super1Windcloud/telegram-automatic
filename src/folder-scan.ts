import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { Message, TelegramClient } from "@mtcute/node";
import { loadConfig } from "./config.js";
import { loadEnvironment } from "./env.js";
import { acquireArchiveLock, readArchive, replaceArchiveFile, type ScanError } from "./scan-archive.js";
import { collectDialogsWithState, createTelegramClient, startTelegramClient, type CollectedDialog } from "./telegram.js";
import { iterPosts, readScanOptions, selectChannels, type ScanOptions } from "./weight-scan.js";

type ExportOptions = ScanOptions & { exportFile: string; downloadTimeoutMs: number };
type UnreadRange = { afterId: number; throughId: number; unreadCount: number };
type ImageReference = { messageId: number; fileId: string; mimeType: string; fileSize?: number; dcId?: number };
type Source = { channelId: number; channelTitle: string; messageIds: number[]; links: string[]; date: string };
type Content = { id: string; text: string; sources: Source[]; images: ImageReference[] };
type ExportImage = { messageId: number; mimeType: string; byteLength: number; sha256: string; base64: string };

export function normalizedText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim();
}

export function readExportOptions(argv: string[], environment: NodeJS.ProcessEnv = process.env): ExportOptions {
  if (argv.includes("--below")) throw new Error("scan 仅采集和去重，不进行体重筛选，请移除 --below。");
  const options = readScanOptions(argv, environment, false);
  const exportFile = resolve(options.output, environment.TELEGRAM_SCAN_EXPORT_FILE?.trim() || "folder-content.json");
  if (!exportFile.endsWith(".json")) throw new Error("TELEGRAM_SCAN_EXPORT_FILE 必须以 .json 结尾。");
  const downloadTimeoutMs = Number(environment.TELEGRAM_SCAN_DOWNLOAD_TIMEOUT_MS?.trim() || "60000");
  if (!Number.isInteger(downloadTimeoutMs) || downloadTimeoutMs <= 0 || downloadTimeoutMs > 2_147_483_647) throw new Error("TELEGRAM_SCAN_DOWNLOAD_TIMEOUT_MS 必须是 1 到 2147483647 的整数。");
  return { ...options, exportFile, downloadTimeoutMs };
}

export function getUnreadScanRanges(channels: CollectedDialog[]) {
  const ranges = new Map<number, UnreadRange>();
  for (const { info, dialog } of channels) {
    const { lastReadIngoing, unreadCount } = dialog;
    const throughId = dialog.raw.topMessage;
    if (unreadCount > 0 && throughId > lastReadIngoing) {
      ranges.set(info.id, { afterId: lastReadIngoing, throughId, unreadCount });
    }
  }
  return ranges;
}

async function* iterUnreadHistory(client: TelegramClient, peer: CollectedDialog["info"]["inputPeer"], range: UnreadRange) {
  const { afterId, throughId } = range;
  const maxId = throughId < 2_147_483_647 ? throughId + 1 : 0;
  const offset = maxId ? { id: maxId, date: 0 } : undefined;
  for await (const message of client.iterHistory(peer, { minId: afterId, maxId, offset })) {
    if (message.id <= afterId) break;
    if (message.id <= throughId && !message.isOutgoing) yield message;
  }
}

function isVideo(message: Message): boolean {
  const media = message.media;
  return media?.type === "video" || (media?.type === "document" && media.mimeType.startsWith("video/"));
}

function imageReference(message: Message): ImageReference | undefined {
  const media = message.media;
  if (media?.type !== "photo" && !(media?.type === "document" && media.mimeType.startsWith("image/"))) return;
  return { messageId: message.id, fileId: media.fileId, mimeType: media.type === "photo" ? "image/jpeg" : media.mimeType, fileSize: media.fileSize, dcId: media.dcId };
}

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

async function readImage(client: TelegramClient, image: ImageReference, byteLimit: number, timeoutMs: number): Promise<ExportImage> {
  if (image.fileSize !== undefined && image.fileSize > byteLimit) throw new Error("图片超过配置的大小限制。");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of client.downloadAsIterable(image.fileId, { fileSize: image.fileSize, dcId: image.dcId, abortSignal: AbortSignal.timeout(timeoutMs) })) {
    size += chunk.byteLength;
    if (size > byteLimit) throw new Error("图片超过配置的大小限制。");
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks, size);
  return { messageId: image.messageId, mimeType: image.mimeType, byteLength: size,
    sha256: createHash("sha256").update(buffer).digest("hex"), base64: buffer.toString("base64") };
}

export async function exportFolderContents(client: TelegramClient, channels: CollectedDialog[], options: ExportOptions,
  unreadRanges?: ReadonlyMap<number, UnreadRange>): Promise<boolean> {
  const startedAt = new Date().toISOString();
  const releaseLock = await acquireArchiveLock(options.exportFile, startedAt);
  const selectedChannels = unreadRanges ? channels.filter(({ info }) => unreadRanges.has(info.id)) : channels;
  const stats = { channels: selectedChannels.length, channelsCompleted: 0, messagesRead: 0, postsRead: 0,
    videosSkipped: 0, unsupportedMessagesSkipped: 0, uniquePosts: 0, duplicatesRemoved: 0, archivedPostsSkipped: 0, imagesExported: 0 };
  const records = new Map<string, Content>();
  const errors: ScanError[] = [];
  try {
    const archive = await readArchive(options.exportFile);
    const archivedIds = new Set(archive?.records.map(({ id }) => id));
    for (const id of archive?.deletedRecordIds ?? []) archivedIds.add(id);
    // Finish text deduplication across all channels before downloading retained images.
    for (const channel of selectedChannels) {
      try {
        const peer = channel.info.inputPeer;
        const range = unreadRanges?.get(channel.info.id);
        const history = range ? iterUnreadHistory(client, peer, range) : client.iterHistory(peer);
        for await (const post of iterPosts(history, options)) {
          stats.messagesRead += post.length;
          stats.postsRead += 1;
          const messages = post.filter((message) => { if (isVideo(message)) { stats.videosSkipped += 1; return false; } return true; })
            .sort((a, b) => a.id - b.id);
          const text = [...new Set(messages.map((message) => message.text.trim()).filter(Boolean))].join("\n");
          const images = messages.flatMap((message) => { const image = imageReference(message); return image ? [image] : []; });
          if (!text && !images.length) { stats.unsupportedMessagesSkipped += messages.length; continue; }
          const source: Source = { channelId: channel.info.id, channelTitle: channel.info.title,
            messageIds: messages.map((message) => message.id), links: messages.map((message) => message.link), date: messages[0].date.toISOString() };
          const normalized = normalizedText(text);
          // Empty captions cannot identify duplicate pictures, so keep each such album.
          const id = createHash("sha256").update(normalized ? `text:${normalized}` : `source:${source.channelId}:${source.messageIds.join(",")}`).digest("hex");
          if (archivedIds.has(id)) stats.archivedPostsSkipped += 1;
          else {
            const existing = records.get(id);
            if (existing) { existing.sources.push(source); stats.duplicatesRemoved += 1; }
            else { records.set(id, { id, text, sources: [source], images }); stats.uniquePosts += 1; }
          }
          if (stats.postsRead % 1000 === 0) console.log(`[采集] 已读 ${stats.messagesRead} 条消息，待追加 ${stats.uniquePosts} 条内容。`);
        }
        stats.channelsCompleted += 1;
      } catch (error) {
        errors.push({ channelId: channel.info.id, error: errorText(error) });
        console.error(`[频道失败] ${channel.info.title}：${errorText(error)}`);
      }
      console.log(`[采集] ${channel.info.title}；累计 ${stats.messagesRead} 条消息，已归档 ${stats.archivedPostsSkipped} 条，待追加 ${stats.uniquePosts} 条，本次重复 ${stats.duplicatesRemoved} 条。`);
    }
    if (unreadRanges && errors.length) throw new Error(`增量扫描有 ${errors.length} 个频道读取失败，原归档已保留。`);
    if (!records.size) {
      console.log(`没有新增内容，跳过已归档 ${stats.archivedPostsSkipped} 条，错误 ${errors.length} 条。`);
      if (errors.length) throw new Error("采集有失败，本次没有写入归档。");
      return Boolean(archive);
    }
    const range = { limitPerChannel: options.limit, since: options.since?.toISOString() ?? null };
    const batches = [...(archive?.batches ?? [])];
    if (archive?.records.length && !batches.length) {
      const { folder, startedAt, finishedAt, range, complete } = archive;
      batches.push({ folder, startedAt, finishedAt, range, complete, recordCount: archive.records.length });
    }
    await replaceArchiveFile(options.exportFile, async (file) => {
      const header = { schemaVersion: 1, stage: "collected", nextStep: "awaiting_user", folder: options.folder, startedAt, range,
        deduplication: { method: "normalized_text", normalization: "NFKC and collapsed whitespace", imagesCompared: false, emptyText: "keep_each_post", retainedImages: "first_occurrence" } };
      await file.writeFile(`${JSON.stringify(header, null, 2).slice(0, -2)},\n  "records": [`);
      const writeRecord = (row: object, separator: string) => file.writeFile(`${separator}${JSON.stringify(row, null, 2).replace(/^/gm, "    ")}`);
      let archivedWritten = 0;
      if (archive) {
        for (const batch of batches) {
          for (let index = 0; index < batch.recordCount; index += 1) {
            await writeRecord(archive.records[archivedWritten], index ? ",\n" : archivedWritten ? ",\n\n" : "\n");
            archivedWritten += 1;
          }
        }
      }
      let written = 0;
      for (const record of records.values()) {
        const images: ExportImage[] = [];
        const imageErrors: Array<{ messageId: number; error: string }> = [];
        let bytes = 0;
        for (const image of record.images) {
          try {
            const exported = await readImage(client, image, Math.min(options.maxImageBytes, options.maxAlbumBytes - bytes), options.downloadTimeoutMs);
            bytes += exported.byteLength;
            images.push(exported);
            stats.imagesExported += 1;
          } catch (error) {
            const row = { messageId: image.messageId, error: errorText(error) };
            imageErrors.push(row);
            errors.push({ channelId: record.sources[0].channelId, ...row });
          }
        }
        const row = { id: record.id, text: record.text, sources: record.sources, images, imageErrors };
        await writeRecord(row, written ? ",\n" : archivedWritten ? ",\n\n" : "\n");
        written += 1;
        if (written % 50 === 0 || written === records.size) console.log(`[导出] ${written}/${records.size} 条内容，${stats.imagesExported} 张图片。`);
      }
      if (unreadRanges && errors.length) {
        throw new Error(`增量扫描有 ${errors.length} 张图片下载失败，原归档已保留。${errors[0].error}`);
      }
      const finishedAt = new Date().toISOString();
      batches.push({ folder: options.folder, startedAt, finishedAt, range, recordCount: written, complete: errors.length === 0 });
      const tail = { complete: archive?.complete !== false && errors.length === 0, finishedAt, stats,
        errors: [...(archive?.errors ?? []), ...errors], batches, deletedRecordIds: archive?.deletedRecordIds };
      await file.writeFile(`\n  ],\n${JSON.stringify(tail, null, 2).slice(2)}\n`);
    });
  } finally {
    await releaseLock();
  }
  console.log(`已输出：${options.exportFile}；新增 ${stats.uniquePosts} 条，跳过已归档 ${stats.archivedPostsSkipped} 条，本次重复 ${stats.duplicatesRemoved} 条，新增图片 ${stats.imagesExported} 张，错误 ${errors.length} 条。`);
  if (errors.length) throw new Error("采集或图片下载有失败，已保留 JSON 部分结果（complete=false）；未执行后续分析。");
  console.log("采集完成，等待用户指定下一步；未执行 OCR、摘要或体重筛选。");
  return true;
}

export async function scanFolderContents(argv: string[], unreadOnly = false): Promise<string | undefined> {
  loadEnvironment();
  const options = readExportOptions(argv);
  if (options.help) {
    const command = unreadOnly ? "scan-incremental" : "scan";
    console.log(`npm run ${command} -- [--folder <名称>] [--limit <条数>] [--since <ISO日期>] [--output <目录>] [--dry-run]`);
    console.log(unreadOnly
      ? "读取 Telegram 各频道启动时的未读消息，去重后追加到 JSON 并刷新 HTML。预览仅列出未读范围，已读状态由 mark-read 管理。"
      : "读取文件夹频道并去重，跳过已归档内容和视频。新内容的图片编码为 Base64，按批次追加到 JSON。\n输出文件由 TELEGRAM_SCAN_EXPORT_FILE 配置。不需要模型 API，不自动执行 OCR、摘要或筛选。");
    return;
  }
  const config = await loadConfig();
  const client = createTelegramClient(config);
  try {
    await startTelegramClient(client, config);
    const channels = selectChannels(await collectDialogsWithState(client), (await client.getFolders()).filters, options.folder);
    const unreadRanges = unreadOnly ? getUnreadScanRanges(channels) : undefined;
    const scope = unreadRanges ? `${unreadRanges.size}/${channels.length} 个频道有未读消息` : `${channels.length} 个频道`;
    const limit = options.limit ? `每频道最多 ${options.limit} 条消息` : unreadOnly ? "读取全部未读消息" : "读取每频道全部历史";
    console.log(`文件夹“${options.folder}”：${scope}；${limit}；仅采集，文字去重。`);
    for (const { info } of channels) {
      const range = unreadRanges?.get(info.id);
      const detail = range ? `；未读 ${range.unreadCount} 条，消息 ID > ${range.afterId} 且 ≤ ${range.throughId}`
        : unreadRanges ? "；未读范围为空，跳过历史" : "";
      console.log(`  ${info.title} (${info.id})${detail}`);
    }
    if (options.dryRun) return;
    if (!channels.length) throw new Error("文件夹中没有可访问的频道。");
    const hasArchive = await exportFolderContents(client, channels, options, unreadRanges);
    if (hasArchive) return options.exportFile;
  } finally { await client.destroy(); }
}
