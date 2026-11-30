import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, readdir, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, TelegramClient } from "@mtcute/node";
import type { CollectedDialog } from "./telegram.js";
import { exportFolderContents, getUnreadScanRanges, normalizedText, readExportOptions } from "./folder-scan.js";

function message(id: number, text: string, media: unknown = null, album: string | null = null): Message {
  return { id, text, media, groupedIdUnique: album, date: new Date("2026-11-15T00:00:00Z"), isService: false,
    link: `https://t.me/test/${id}` } as unknown as Message;
}
const photo = (id: string, size = 3) => ({ type: "photo", fileId: id, fileSize: size, dcId: 5 });
const channel = (id: number) => ({ info: { id, title: `channel-${id}`, inputPeer: { channelId: id } } }) as unknown as CollectedDialog;
async function* history(messages: Message[]) { yield* messages; }
async function clean(directory: string) {
  for (const file of await readdir(directory)) await unlink(join(directory, file));
  await rmdir(directory);
}

test("collection options require neither weight nor model configuration", () => {
  const options = readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test", TELEGRAM_SCAN_BELOW_JIN: "invalid", TELEGRAM_SCAN_REQUEST_TIMEOUT_MS: "invalid" });
  assert.equal(options.folder, "test");
  assert.equal(options.limit, 0);
  assert.ok(options.exportFile.endsWith("folder-content.json"));
  assert.throws(() => readExportOptions(["--below", "95"], { TELEGRAM_SCAN_FOLDER: "test" }), /仅采集/);
  assert.throws(() => readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test", TELEGRAM_SCAN_EXPORT_FILE: "bad.txt" }), /\.json/);
  assert.throws(() => readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test", TELEGRAM_SCAN_DOWNLOAD_TIMEOUT_MS: "0" }), /TIMEOUT/);
  assert.equal(normalizedText(" ＡＢＣ\n  ９０斤\t"), "ABC 90斤");
});

test("dedup is text-only across the entire folder; video is skipped; uncaptioned images remain separate", async () => {
  const directory = await mkdtemp(join(tmpdir(), "telegram-collect-test-"));
  const originalFetch = globalThis.fetch;
  const downloaded: string[] = [];
  const historyRead: number[] = [];
  const histories: Record<number, Message[]> = {
    1: [message(9, "体重９０斤\n身高165", photo("first")), message(8, "不应出现", { type: "video" }),
      message(7, "", photo("empty-a")), message(6, "same image, different text", photo("first"))],
    2: [message(5, "体重90斤 身高165", photo("different-image")), message(4, "", photo("empty-b")),
      message(3, "文字独立保留"), message(2, "也应跳过", { type: "document", mimeType: "video/mp4" })],
  };
  const client = { iterHistory: (peer: { channelId: number }) => {
    historyRead.push(peer.channelId); return history(histories[peer.channelId]);
  }, downloadAsIterable: (id: string, params: { dcId?: number; fileSize?: number; abortSignal?: AbortSignal }) => (async function* () {
    assert.deepEqual(historyRead, [1, 2], "all channels must be deduplicated before image download");
    assert.equal(params.dcId, 5);
    assert.equal(params.fileSize, 3);
    assert.ok(params.abortSignal instanceof AbortSignal);
    downloaded.push(id); yield new Uint8Array([1, 2, 3]);
  })() } as unknown as TelegramClient;
  try {
    globalThis.fetch = async () => { throw new Error("scan must never call model APIs"); };
    await exportFolderContents(client, [channel(1), channel(2)], { ...readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test" }), exportFile: join(directory, "result.json") });
    const text = await readFile(join(directory, "result.json"), "utf8");
    const result = JSON.parse(text);
    assert.match(text, /\n  "records": \[/, "output is formatted JSON rather than JSONL");
    assert.equal(result.complete, true);
    assert.equal(result.stage, "collected");
    assert.equal(result.nextStep, "awaiting_user");
    assert.equal(result.stats.duplicatesRemoved, 1);
    assert.equal(result.stats.videosSkipped, 2);
    assert.equal(result.records.length, 5);
    assert.equal(result.records[0].sources.length, 2);
    assert.equal(result.records[0].images[0].base64, "AQID");
    assert.deepEqual(downloaded, ["first", "empty-a", "first", "empty-b"]);
    assert.equal(result.records.filter((record: { text: string }) => record.text === "").length, 2);
    assert.equal(result.records.some((record: { text: string }) => record.text.includes("应跳过") || record.text.includes("不应出现")), false);
    assert.equal("analysis" in result.records[0], false);
    assert.deepEqual(await readdir(directory), ["result.json"]);
  } finally { globalThis.fetch = originalFetch; await clean(directory); }
});

test("mixed albums combine text and keep static images, including image documents", async () => {
  const directory = await mkdtemp(join(tmpdir(), "telegram-collect-test-"));
  const client = { iterHistory: () => history([message(3, "视频说明应被跳过", { type: "video" }, "album"),
    message(2, "90斤", { type: "document", fileId: "png", mimeType: "image/png", fileSize: 2 }, "album"),
    message(1, "165cm", photo("jpeg", 2), "album")]),
    downloadAsIterable: () => (async function* () { yield new Uint8Array([1, 2]); })() } as unknown as TelegramClient;
  try {
    await exportFolderContents(client, [channel(1)], { ...readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test" }), exportFile: join(directory, "result.json") });
    const result = JSON.parse(await readFile(join(directory, "result.json"), "utf8"));
    assert.equal(result.records[0].text, "165cm\n90斤");
    assert.deepEqual(result.records[0].images.map((image: { mimeType: string }) => image.mimeType), ["image/jpeg", "image/png"]);
    assert.deepEqual(result.records[0].sources[0].messageIds, [1, 2]);
    assert.equal(result.stats.videosSkipped, 1);
  } finally { await clean(directory); }
});

test("rescans skip legacy records and append only new batches without downloading archived images", async () => {
  const directory = await mkdtemp(join(tmpdir(), "telegram-collect-test-"));
  const exportFile = join(directory, "result.json");
  const options = { ...readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test" }), exportFile };
  const channels = [channel(1), channel(2)];
  const histories = [[message(5, "ＡＢＣ\n旧消息", photo("old")), message(4, "", photo("old-uncaptioned"))], []];
  const downloaded: string[] = [];
  const client = { iterHistory: (peer: { channelId: number }) => history(histories[peer.channelId - 1]),
    downloadAsIterable: (id: string) => (async function* () {
      downloaded.push(id); yield new Uint8Array([1, 2, 3]);
    })() } as unknown as TelegramClient;
  try {
    await exportFolderContents(client, channels, options);
    const legacy = JSON.parse(await readFile(exportFile, "utf8"));
    delete legacy.batches;
    const legacyText = JSON.stringify(legacy, null, 2);
    await writeFile(exportFile, legacyText);
    const oldMtime = (await stat(exportFile)).mtimeMs;

    histories[0].shift(); // The original captioned message is no longer available.
    histories[1].push(message(8, "ABC 旧消息", photo("duplicate-old")));
    await exportFolderContents(client, channels, options);
    assert.equal(await readFile(exportFile, "utf8"), legacyText);
    assert.equal((await stat(exportFile)).mtimeMs, oldMtime);
    assert.deepEqual(downloaded, ["old", "old-uncaptioned"]);

    histories[0].unshift(message(9, "新消息", photo("new")));
    histories[1].unshift(message(10, " 新消息 ", photo("duplicate-new")), message(4, "", photo("new-uncaptioned")));
    await exportFolderContents(client, channels, options);
    const appendedText = await readFile(exportFile, "utf8");
    const appended = JSON.parse(appendedText);
    assert.deepEqual(appended.records.slice(0, 2), legacy.records);
    assert.deepEqual(appended.records.slice(2).map((row: { text: string }) => row.text), ["新消息", ""]);
    assert.equal(appended.records[2].sources.length, 2);
    assert.equal(appended.stats.uniquePosts, 2);
    assert.equal(appended.stats.archivedPostsSkipped, 2);
    assert.equal(appended.stats.duplicatesRemoved, 1);
    assert.deepEqual(downloaded, ["old", "old-uncaptioned", "new", "new-uncaptioned"]);
    assert.deepEqual(appended.batches.map((batch: { recordCount: number }) => batch.recordCount), [2, 2]);
    assert.equal(appended.batches[0].finishedAt, legacy.finishedAt);
    assert.equal(appended.batches[1].finishedAt, appended.finishedAt);
    assert.match(appendedText, /    },\r?\n\r?\n    \{/);

    await exportFolderContents(client, channels, options);
    assert.equal(await readFile(exportFile, "utf8"), appendedText);
    histories[0].unshift(message(11, "下一批"));
    await exportFolderContents(client, channels, options);
    const finalText = await readFile(exportFile, "utf8");
    const final = JSON.parse(finalText);
    assert.deepEqual(final.records.slice(0, 4), appended.records);
    assert.deepEqual(final.batches.slice(0, 2), appended.batches);
    assert.equal(final.batches[2].recordCount, 1);
    assert.equal((finalText.match(/    },\r?\n\r?\n    \{/g) ?? []).length, 2);
    assert.deepEqual(downloaded, ["old", "old-uncaptioned", "new", "new-uncaptioned"]);
    assert.deepEqual(await readdir(directory), ["result.json"]);
  } finally { await clean(directory); }
});

test("an unread scan requests only the snapshot range and skips channels with no unread messages", async () => {
  const directory = await mkdtemp(join(tmpdir(), "telegram-unread-test-"));
  const exportFile = join(directory, "result.json");
  const options = { ...readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test" }), exportFile };
  const channels = [
    { ...channel(1), dialog: { lastReadIngoing: 7, unreadCount: 3, raw: { topMessage: 10 } } },
    { ...channel(2), dialog: { lastReadIngoing: 15, unreadCount: 0, raw: { topMessage: 20 }, isManuallyUnread: true } },
    { ...channel(3), dialog: { lastReadIngoing: 30, unreadCount: 1, raw: { topMessage: 30 } } },
  ] as unknown as CollectedDialog[];
  const ranges = getUnreadScanRanges(channels);
  assert.deepEqual([...ranges], [[1, { afterId: 7, throughId: 10, unreadCount: 3 }]]);
  const requests: unknown[] = [];
  const outgoing = { ...message(8, "自己发的消息"), isOutgoing: true } as Message;
  const client = { iterHistory: (peer: { channelId: number }, params: unknown) => {
    requests.push([peer.channelId, params]);
    return history([message(11, "启动后才到达"), message(10, "未读新消息"), message(9, "旧归档重复"), outgoing,
      message(7, "最后一条已读"), message(6, "更早的消息")]);
  } } as unknown as TelegramClient;
  try {
    const initialClient = { iterHistory: () => history([message(5, "旧归档重复")]) } as unknown as TelegramClient;
    await exportFolderContents(initialClient, [channel(1)], options);
    assert.equal(await exportFolderContents(client, channels, options, ranges), true);
    const result = JSON.parse(await readFile(exportFile, "utf8"));
    assert.deepEqual(requests, [[1, { minId: 7, maxId: 11, offset: { id: 11, date: 0 } }]]);
    assert.deepEqual(result.records.map((record: { text: string }) => record.text), ["旧归档重复", "未读新消息"]);
    assert.equal(result.stats.channels, 1);
    assert.equal(result.stats.messagesRead, 2);
    assert.equal(result.stats.archivedPostsSkipped, 1);

    assert.equal(await exportFolderContents(client, channels, { ...options, exportFile: join(directory, "empty.json") }, new Map()), false);
    assert.equal(requests.length, 1);
    assert.deepEqual(await readdir(directory), ["result.json"]);
  } finally { await clean(directory); }
});

test("an unread scan leaves the previous archive usable and retryable after an image download fails", async () => {
  const directory = await mkdtemp(join(tmpdir(), "telegram-unread-test-"));
  const exportFile = join(directory, "result.json");
  const options = { ...readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test" }), exportFile };
  const ranges = new Map([[1, { afterId: 5, throughId: 6, unreadCount: 1 }]]);
  let fail = true;
  const client = { iterHistory: () => history([message(6, "新图文", photo("new"))]),
    downloadAsIterable: () => (async function* () {
      if (fail) throw new Error("下载中断");
      yield new Uint8Array([1, 2, 3]);
    })() } as unknown as TelegramClient;
  try {
    const initialClient = { iterHistory: () => history([message(5, "旧记录")]) } as unknown as TelegramClient;
    await exportFolderContents(initialClient, [channel(1)], options);
    const before = await readFile(exportFile, "utf8");
    await assert.rejects(exportFolderContents(client, [channel(1)], options, ranges), /原归档已保留.*下载中断/);
    assert.equal(await readFile(exportFile, "utf8"), before);
    assert.deepEqual(await readdir(directory), ["result.json"]);
    fail = false;
    await exportFolderContents(client, [channel(1)], options, ranges);
    const result = JSON.parse(await readFile(exportFile, "utf8"));
    assert.equal(result.records.length, 2);
    assert.equal(result.records[1].images[0].base64, "AQID");
  } finally { await clean(directory); }
});

test("an unreadable existing archive is left intact", async () => {
  const directory = await mkdtemp(join(tmpdir(), "telegram-collect-test-"));
  const exportFile = join(directory, "result.json");
  const options = { ...readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test" }), exportFile };
  try {
    await writeFile(exportFile, '{"records":[');
    await assert.rejects(exportFolderContents({} as TelegramClient, [channel(1)], options), /无法读取已有归档/);
    assert.equal(await readFile(exportFile, "utf8"), '{"records":[');
    assert.deepEqual(await readdir(directory), ["result.json"]);
  } finally { await clean(directory); }
});

test("nearly identical full text with different weights is never merged", async () => {
  const directory = await mkdtemp(join(tmpdir(), "telegram-collect-test-"));
  const shared = "共同说明".repeat(100);
  const client = { iterHistory: () => history([message(2, `${shared}体重90斤`), message(1, `${shared}体重95斤`)]) } as unknown as TelegramClient;
  try {
    await exportFolderContents(client, [channel(1)], { ...readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test" }), exportFile: join(directory, "result.json") });
    const report = JSON.parse(await readFile(join(directory, "result.json"), "utf8"));
    assert.equal(report.records.length, 2, "more than 99% similar text still must not merge when a weight differs");
    assert.equal(report.stats.duplicatesRemoved, 0);
  } finally { await clean(directory); }
});

test("bounded image downloads and channel failures produce valid incomplete JSON", async () => {
  const directory = await mkdtemp(join(tmpdir(), "telegram-collect-test-"));
  let chunks = 0;
  const client = { iterHistory: (peer: { channelId: number }) => (async function* () {
    if (peer.channelId === 2) throw new Error("CHANNEL_PRIVATE");
    yield message(1, "image", { ...photo("big"), fileSize: undefined });
  })(), downloadAsIterable: () => (async function* () {
    chunks += 1; yield new Uint8Array([1, 2]); chunks += 1; yield new Uint8Array([3, 4]);
    chunks += 1; yield new Uint8Array([5]);
  })() } as unknown as TelegramClient;
  try {
    await assert.rejects(exportFolderContents(client, [channel(1), channel(2)], {
      ...readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test" }), maxImageBytes: 3, exportFile: join(directory, "result.json"),
    }), /complete=false/);
    const result = JSON.parse(await readFile(join(directory, "result.json"), "utf8"));
    assert.equal(result.complete, false);
    assert.equal(result.errors.length, 2);
    assert.equal(result.records[0].imageErrors.length, 1);
    assert.equal(chunks, 2, "download stops as soon as the configured size limit is exceeded");
    assert.deepEqual(await readdir(directory), ["result.json"]);
  } finally { await clean(directory); }
});
