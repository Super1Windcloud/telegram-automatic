import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Message, TelegramClient } from "@mtcute/node";
import { startArchiveEditor } from "./edit-archive.js";
import { exportFolderContents, readExportOptions } from "./folder-scan.js";
import { writeContentHtml } from "./json-to-html.js";
import { acquireArchiveLock, readArchive } from "./scan-archive.js";
import type { CollectedDialog } from "./telegram.js";

const recordId = (text: string) => createHash("sha256").update(`text:${text}`).digest("hex");
const image = { mimeType: "image/png", base64: "AQID" };
const date = "2026-11-29T00:00:00Z";
const record = (text: string) => ({ id: recordId(text), text, images: [image], sources: [{ date }] });
const imageName = (base64: string, extension: string) => `${createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex")}.${extension}`;

test("loopback editor authorizes single and bulk deletion, updates the static page, and keeps surviving batch numbers", async () => {
  const root = await mkdtemp(join(tmpdir(), "telegram-edit-test-"));
  const options = { input: join(root, "archive.json"), output: join(root, "archive.html"), assetsDirectory: join(root, "images"), requireImages: false };
  let editor: Awaited<ReturnType<typeof startArchiveEditor>> | undefined;
  try {
    const deletedPng = { mimeType: "image/png", base64: "BAUG" };
    const deletedJpg = { mimeType: "image/jpeg", base64: "BwgJ" };
    const payload = {
      schemaVersion: 1, folder: "test", complete: true, errors: [],
      records: [record("首批保留"), { ...record("待删除内容"), images: [image, deletedPng, deletedJpg] }, record("后批保留")],
      batches: [{ number: 0, recordCount: 1 }, { recordCount: 1 }, { recordCount: 1 }],
    };
    await writeFile(options.input, JSON.stringify(payload));
    await writeContentHtml(payload, options);
    const historicalAsset = imageName("CgsM", "jpg");
    const sharedAsset = imageName(image.base64, "png");
    await writeFile(join(options.assetsDirectory, historicalAsset), Buffer.from("CgsM", "base64"));
    const initialAssets = [sharedAsset, historicalAsset, imageName(deletedPng.base64, "png"), imageName(deletedJpg.base64, "jpg")].sort();
    assert.deepEqual((await readdir(options.assetsDirectory)).sort(), initialAssets);
    editor = await startArchiveEditor(options, 0);
    assert.match(editor.url, /^http:\/\/127\.0\.0\.1:/);
    const initial = await fetch(editor.url).then((result) => result.text());
    assert.equal((initial.match(/class="delete-post"/g) ?? []).length, 3);
    assert.equal((initial.match(/class="select-post"/g) ?? []).length, 3);
    assert.match(initial, /class="delete-selected" type="button" disabled/);
    assert.match(initial, /class="delete-search-matches" type="button" hidden>删除全部匹配/);
    assert.match(initial, /<dialog class="archive-delete-progress" aria-labelledby="archive-delete-status">\s*<p id="archive-delete-status">[^\n]+正在删除消息…/);
    const token = initial.match(/name="archive-edit-token" content="([^"]+)"/)?.[1];
    assert.ok(token);
    const origin = new URL(editor.url).origin;
    const id = recordId("待删除内容");
    const target = new URL(`api/records/${id}`, editor.url);
    const headers = { Origin: origin, "X-Archive-Token": token };
    assert.equal((await fetch(target, { method: "DELETE", headers: { ...headers, Origin: "http://example.test" } })).status, 403);
    assert.equal((await fetch(target, { method: "DELETE", headers: { Origin: origin } })).status, 403);
    const release = await acquireArchiveLock(options.input);
    try {
      assert.equal((await fetch(target, { method: "DELETE", headers })).status, 409);
    } finally { await release(); }
    assert.deepEqual((await readdir(options.assetsDirectory)).sort(), initialAssets);

    const response = await fetch(target, { method: "DELETE", headers });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {});
    const snapshot = await readArchive(options.input);
    assert.deepEqual(snapshot?.records.map(({ id }) => id), [recordId("首批保留"), recordId("后批保留")]);
    assert.deepEqual(snapshot?.batches?.map(({ number, recordCount }) => [number, recordCount]), [[0, 1], [2, 1]]);
    assert.deepEqual(snapshot?.deletedRecordIds, [id]);
    assert.deepEqual((await readdir(options.assetsDirectory)).sort(), [historicalAsset, sharedAsset].sort());
    const html = await readFile(options.output, "utf8");
    assert.doesNotMatch(html, /待删除内容|id="batch-1"|<meta name="archive-edit-token"/);
    assert.doesNotMatch(html, /class="select-post"/);
    assert.doesNotMatch(html, /<dialog class="archive-delete-progress"/);
    assert.match(html, /class="delete-search-matches" type="button" hidden>删除全部匹配/);
    assert.match(html, /id="batch-2"/);
    const updatedView = await fetch(editor.url).then((result) => result.text());
    assert.doesNotMatch(updatedView, /待删除内容/);
    const asset = updatedView.match(/<img src="(\/assets\/[^"]+)"/)?.[1];
    assert.ok(asset);
    const resource = await fetch(new URL(asset, editor.url));
    assert.equal(resource.status, 200);
    assert.deepEqual(Buffer.from(await resource.arrayBuffer()), Buffer.from(image.base64, "base64"));

    const messages = ["待删除内容", "新消息"].map((text, index) => ({ id: 10 - index, text, media: null, isService: false,
      groupedIdUnique: null, date: new Date(date), link: "" }) as unknown as Message);
    const client = { iterHistory: async function* () { yield* messages; } } as unknown as TelegramClient;
    const channel = { info: { id: 1, title: "test", inputPeer: { channelId: 1 } } } as unknown as CollectedDialog;
    await exportFolderContents(client, [channel], { ...readExportOptions([], { TELEGRAM_SCAN_FOLDER: "test" }), exportFile: options.input });
    const afterScan = await readArchive(options.input);
    assert.deepEqual(afterScan?.deletedRecordIds, [id]);
    assert.deepEqual(afterScan?.records.map(({ id }) => id), [recordId("首批保留"), recordId("后批保留"), recordId("新消息")]);
    const afterScanView = await fetch(editor.url).then((result) => result.text());
    assert.match(afterScanView, /id="batch-3"/);
    assert.doesNotMatch(afterScanView, /待删除内容/);

    const bulk = (ids: string[]) => fetch(new URL("api/records", editor!.url), { method: "DELETE",
      headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ ids }) });
    const first = recordId("首批保留");
    const last = recordId("新消息");
    const beforeBulk = await readFile(options.input, "utf8");
    assert.equal((await bulk([])).status, 400);
    assert.equal((await bulk([first, recordId("未找到")])).status, 404);
    assert.equal(await readFile(options.input, "utf8"), beforeBulk);
    assert.equal((await bulk([first, last, last])).status, 200);
    const afterBulk = await readArchive(options.input);
    assert.deepEqual(afterBulk?.records.map(({ id }) => id), [recordId("后批保留")]);
    assert.deepEqual(afterBulk?.batches?.map(({ number, recordCount }) => [number, recordCount]), [[2, 1]]);
    assert.deepEqual(afterBulk?.deletedRecordIds, [id, first, last]);
    assert.equal((await bulk([first, last])).status, 200);
    assert.deepEqual((await readdir(options.assetsDirectory)).sort(), [historicalAsset, sharedAsset].sort());

    // Archives created before batch tracking still support deletions.
    assert.ok(afterBulk);
    delete afterBulk.batches;
    await writeFile(options.input, JSON.stringify(afterBulk));
    assert.equal((await bulk([recordId("后批保留")])).status, 200);
    const emptyArchive = await readArchive(options.input);
    assert.deepEqual(emptyArchive?.records, []);
    assert.equal(emptyArchive?.batches, undefined);
    assert.deepEqual(await readdir(options.assetsDirectory), [historicalAsset]);
  } finally {
    if (editor) await new Promise<void>((done) => editor!.server.close(() => done()));
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) {
        for (const file of await readdir(path)) await unlink(join(path, file));
        await rmdir(path);
      } else {
        await unlink(path);
      }
    }
    await rmdir(root);
  }
});
