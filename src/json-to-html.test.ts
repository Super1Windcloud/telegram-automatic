import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { readContentExportOptions } from "./content-export.js";
import { renderContentHtml, writeContentHtml } from "./json-to-html.js";

const image = { mimeType: "image/png", base64: "AQID" };

test("HTML paths follow the scan settings and HTML overrides are format-specific", () => {
  const defaults = readContentExportOptions("html", [], {});
  assert.equal(defaults.input, resolve("weight-scan", "folder-content.json"));
  assert.equal(defaults.output, resolve("weight-scan", "folder-content.html"));
  assert.equal(defaults.assetsDirectory, resolve("weight-scan", "folder-content.assets"));
  assert.equal(defaults.imageWidth, 96);
  assert.equal(defaults.requireImages, true);

  const options = readContentExportOptions("html", ["--output", "html/custom.htm", "--include-text-only"], {
    TELEGRAM_SCAN_OUTPUT: "archives", TELEGRAM_SCAN_EXPORT_FILE: "scan.json",
    TELEGRAM_HTML_OUTPUT: "ignored.html", TELEGRAM_HTML_ASSETS_DIR: "pictures",
    TELEGRAM_HTML_IMAGE_WIDTH: "80", TELEGRAM_MARKDOWN_INPUT: "ignored.json",
  });
  assert.equal(options.input, resolve("archives", "scan.json"));
  assert.equal(options.output, resolve("html", "custom.htm"));
  assert.equal(options.assetsDirectory, resolve("html", "pictures"));
  assert.equal(options.imageWidth, 80);
  assert.equal(options.requireImages, false);
  assert.throws(() => readContentExportOptions("html", ["--output", "archive.md"], {}), /\.html/);
});

test("HTML escapes archive text and retains visible batches and compact image groups", () => {
  const payload = {
    folder: '<b>归档 & "图片"</b>',
    complete: false,
    records: [
      { text: '首批\n<script>alert("x")</script>', images: [image, image], sources: [{ date: "2026-11-17T00:00:00Z", links: ["https://t.me/example/1"] }] },
      { text: "纯文字" },
      { text: "追加较晚", images: [image], sources: [{ date: "2026-11-16T00:00:00Z" }] },
      { text: "追加较早", images: [image], sources: [{ date: "2026-11-15T00:00:00Z" }] },
    ],
    batches: [{ recordCount: 2 }, { recordCount: 2, finishedAt: "2026-11-18T16:00:00Z", complete: false }],
  };
  const result = renderContentHtml(payload);
  assert.match(result.html, /<h1>&lt;b&gt;归档 &amp; &quot;图片&quot;&lt;\/b&gt; · 消息内容<\/h1>/);
  assert.match(result.html, /首批\n&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.doesNotMatch(result.html, /<script>alert|https:\/\/t\.me\/|纯文字/);
  assert.match(result.html, /第 2 批 · 新增 2 条/);
  assert.match(result.html, /2026-11-19 00:00:00（Asia\/Shanghai） · 部分采集/);
  assert.deepEqual([...result.html.matchAll(/<p class="caption">([\s\S]*?)<\/p>/g)].map((match) => match[1].split("\n")[0]),
    ["首批", "追加较早", "追加较晚"]);
  assert.equal((result.html.match(/class="photo"/g) ?? []).length, 4);
  assert.equal(result.exported, 3);
  assert.equal(result.skipped, 1);
  assert.equal(result.assets.length, 1);
  assert.equal(renderContentHtml(payload, "images", 96, false).exported, 4);
});

test("sidebar exposes search and links to visible batch dividers with a matching script hash", () => {
  const payload = {
    finishedAt: "2026-11-29T09:53:22Z",
    records: [{ text: "", images: [image] }, { text: "没有图片" }, { text: "", images: [image] }],
    batches: [{ recordCount: 1, finishedAt: "2026-11-15T16:00:00Z" }, { recordCount: 1 }, { recordCount: 1 }],
  };
  const { html } = renderContentHtml(payload);
  const navigation = html.match(/<nav class="batch-nav"[\s\S]+?<\/nav>/)?.[0];
  assert.ok(navigation);
  assert.match(navigation, /^<nav[^>]*>\n<h1>Telegram · 消息内容<\/h1>/);
  assert.equal((html.match(/<h1>/g) ?? []).length, 1);
  assert.match(navigation, /role="tablist" aria-label="归档消息"/);
  assert.match(navigation, /id="archive-favorites-tab" type="button" role="tab" aria-selected="false" aria-controls="archive-favorites"/);
  assert.match(html, /id="archive-batches" role="tabpanel" aria-labelledby="archive-batches-tab"/);
  assert.match(html, /id="archive-favorites" role="tabpanel" aria-labelledby="archive-favorites-tab" hidden/);
  assert.equal((html.match(/class="favorite-post"/g) ?? []).length, 2);
  const legacyIds = [...html.matchAll(/data-favorite-id="(legacy:[0-9a-f]{64}:\d+)"/g)].map(([, id]) => id);
  assert.equal(new Set(legacyIds).size, 2);
  assert.match(navigation, /<input id="archive-search" type="search"/);
  assert.match(navigation, /<\/ol>\n<p class="archive-meta" aria-live="polite">显示 2 \/ 3 条 · 2 张图片<\/p>\n<\/nav>$/);
  assert.doesNotMatch(html, /2026-11-29 17:53:22/);
  assert.deepEqual([...navigation.matchAll(/href="#(batch-\d+)"/g)].map((match) => match[1]), ["batch-1", "batch-3"]);
  assert.deepEqual([...html.matchAll(/<section class="batch" id="([^"]+)"/g)].map((match) => match[1]), ["batch-1", "batch-3"]);
  assert.match(navigation, /<time>2026-11-16 00:00:00<\/time>/);
  assert.match(navigation, /aria-label="上一批"[^>]*>↑/);
  assert.match(navigation, /aria-label="下一批"[^>]*>↓/);
  const script = html.match(/<script>([\s\S]+?)<\/script>/)?.[1];
  assert.ok(script);
  assert.ok(html.includes(`script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`));

  const singleBatch = renderContentHtml({ records: payload.records.slice(0, 1), batches: [payload.batches[0]] }).html;
  assert.doesNotMatch(singleBatch, /<nav/);
  assert.match(singleBatch, /<header class="archive-header">\n<h1>Telegram · 消息内容<\/h1>/);
  assert.match(singleBatch, /<p class="archive-meta" aria-live="polite">显示 1 \/ 1 条 · 1 张图片<\/p>/);
  assert.match(singleBatch, /<input id="archive-search" type="search"/);
  assert.match(singleBatch, /id="archive-search-empty" role="status" hidden>没有匹配的消息/);
  const singleScript = singleBatch.match(/<script>([\s\S]+?)<\/script>/)?.[1];
  assert.ok(singleScript);
  assert.ok(singleBatch.includes(`script-src 'sha256-${createHash("sha256").update(singleScript).digest("base64")}'`));

  const emptyArchive = renderContentHtml({ records: [] }).html;
  assert.doesNotMatch(emptyArchive, /id="archive-search"|<script>|script-src/);
  assert.match(emptyArchive, /没有可显示的消息/);
});

test("sort options retain the configured default and the original position of each visible post", () => {
  const payload = { records: [
    { text: "未知日期", images: [image] },
    { text: "早", images: [image], sources: [{ date: "2026-11-17T00:00:00Z" }] },
    { text: "晚", images: [image], sources: [{ date: "2026-11-18T00:00:00Z" }] },
  ] };
  const { html } = renderContentHtml(payload, "images", 96, true, "UTC", "desc");
  assert.match(html, /<label class="archive-sort" hidden>\n  <span>排序<\/span>/);
  assert.match(html, /<option value="asc">发布日期从早到晚<\/option>/);
  assert.match(html, /<option value="desc" selected>发布日期从晚到早<\/option>/);
  assert.match(html, /<option value="source">原始 JSON 顺序<\/option>/);
  assert.deepEqual([...html.matchAll(/<article data-source-index="(\d+)" data-published-at="([^"]*)" data-favorite-id="[^"]+">/g)]
    .map(([, index, date]) => [index, date]), [
    ["2", String(Date.parse("2026-11-18T00:00:00Z"))],
    ["1", String(Date.parse("2026-11-17T00:00:00Z"))],
    ["0", ""],
  ]);
  const script = html.match(/<script>([\s\S]+?)<\/script>/)?.[1];
  assert.ok(script);
  assert.ok(html.includes(`script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`));
});

test("HTML previews images in-page and keeps relative image links with an SVG download fallback", async () => {
  const root = await mkdtemp(join(tmpdir(), "telegram-html-test-"));
  const output = join(root, "归档.html");
  const assetsDirectory = join(root, "图片 (1)");
  try {
    const svg = { mimeType: "image/svg+xml", base64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString("base64") };
    await writeContentHtml({ records: [{ text: "", images: [image, svg] }] }, { output, assetsDirectory });
    const html = await readFile(output, "utf8");
    assert.match(html, /<dialog class="image-preview" aria-label="图片预览">/);
    assert.match(html, /<button class="image-preview-close" type="button" aria-label="关闭预览" autofocus>×<\/button>/);
    const links = [...html.matchAll(/<a class="photo" href="([^"]+)"( download)?><img src="([^"]+)"/g)];
    assert.equal(links.length, 2);
    assert.equal(links[0][2], undefined);
    assert.equal(links[1][2], " download");
    for (const [index, link] of links.entries()) {
      assert.match(link[1], /%20%281%29/);
      assert.equal(link[1], link[3]);
      const assetPath = resolve(dirname(output), decodeURIComponent(link[1]));
      assert.deepEqual(await readFile(assetPath), Buffer.from([image, svg][index].base64, "base64"));
    }
  } finally {
    for (const file of await readdir(assetsDirectory)) await unlink(join(assetsDirectory, file));
    await rmdir(assetsDirectory);
    await unlink(output);
    await rmdir(root);
  }
});

test("an imported batch zero keeps the original and subsequent scan anchors", () => {
  const payload = {
    records: Array.from({ length: 4 }, () => ({ text: "", images: [image] })),
    batches: [{ number: 0, origin: "telegram_desktop_html", recordCount: 1 }, ...Array.from({ length: 3 }, () => ({ recordCount: 1 }))],
  };
  const { html } = renderContentHtml(payload);
  assert.deepEqual([...html.matchAll(/<section class="batch" id="([^"]+)"/g)].map((match) => match[1]),
    ["batch-0", "batch-1", "batch-2", "batch-3"]);
  assert.match(html, /第 0 批 · 本地补录 1 条/);
  assert.match(html, /Telegram Desktop 导入完成/);
});

test("batch deletion uses all record IDs, including messages filtered out of HTML", () => {
  const visible = { id: "a".repeat(64), text: "图文", images: [image] };
  const hidden = { id: "b".repeat(64), text: "纯文字" };
  const later = { id: "c".repeat(64), text: "后批", images: [image] };
  const payload = { records: [visible, hidden, later], batches: [{ number: 0, recordCount: 2 }, { recordCount: 1 }] };
  const managed = renderContentHtml(payload, "images", 96, true, "UTC", "asc", "test-token").html;
  assert.doesNotMatch(managed, /纯文字/);
  assert.ok(managed.includes(`data-batch-number="0" data-record-ids="${visible.id},${hidden.id}"`));
  assert.ok(managed.includes(`data-batch-number="1" data-record-ids="${later.id}"`));
  assert.doesNotMatch(renderContentHtml(payload).html, /class="delete-batch"/);

  const single = renderContentHtml({ records: [visible, hidden], batches: [payload.batches[0]] },
    "images", 96, true, "UTC", "asc", "test-token").html;
  assert.match(single, /<div class="batch-title-row"><h2>[^<]+<\/h2><button class="delete-batch"/);
  assert.doesNotMatch(single, /<nav class="batch-nav"/);
});
