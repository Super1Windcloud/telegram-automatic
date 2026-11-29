import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { stat, unlink } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve } from "node:path";
import { contentAssetPrefix, imageAsset, readContentExportOptions, writeContentExport, type ContentExportTarget } from "./content-export.js";
import { loadEnvironment } from "./env.js";
import { renderContentHtml } from "./json-to-html.js";
import { acquireArchiveLock, archiveBatchNumber, archiveRecordId, ArchiveLockedError, readArchive, writeArchive } from "./scan-archive.js";

type EditorOptions = ContentExportTarget & { input: string };

const imageTypes = { ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif",
  ".bmp": "image/bmp", ".avif": "image/avif", ".svg": "image/svg+xml" } as Record<string, string>;

function renderArchive(payload: unknown, options: EditorOptions, prefix: string, token?: string) {
  return renderContentHtml(payload, prefix, options.imageWidth, options.requireImages, options.timeZone, options.sortOrder, token);
}

async function deleteRecords(options: EditorOptions, ids: Set<string>) {
  const release = await acquireArchiveLock(options.input);
  try {
    const archive = await readArchive(options.input);
    if (!archive) return { found: false };
    const found = new Set<string>();
    const removedIndexes: number[] = [];
    const records = archive.records.filter((row, index) => {
      if (!ids.has(row.id)) return true;
      if (found.has(row.id)) throw new Error("归档含重复记录 ID。");
      found.add(row.id);
      removedIndexes.push(index);
      return false;
    });
    const deleted = new Set(archive.deletedRecordIds);
    for (const id of ids) {
      if (!found.has(id) && !deleted.has(id)) return { found: false };
      deleted.add(id);
    }
    if (!found.size) return { found: true };

    let offset = 0;
    let removed = 0;
    let previousNumber = -1;
    const batches = archive.batches?.flatMap((batch, i) => {
      const number = archiveBatchNumber(batch.number, previousNumber, i);
      previousNumber = number;
      offset += batch.recordCount;
      const removedBefore = removed;
      while (removed < removedIndexes.length && removedIndexes[removed] < offset) removed += 1;
      const recordCount = batch.recordCount - (removed - removedBefore);
      return recordCount ? [{ ...batch, number, recordCount }] : [];
    });
    const updated = { ...archive, records, deletedRecordIds: [...deleted] };
    if (batches) updated.batches = batches;
    const result = renderArchive(updated, options, contentAssetPrefix(options, "html"));
    const retainedAssets = new Set(result.assets.map(({ fileName }) => fileName));
    const removedAssets = new Set<string>();
    for (const index of removedIndexes) {
      const row = archive.records[index];
      if (!("images" in row) || !Array.isArray(row.images)) continue;
      for (const [imageIndex, image] of row.images.entries()) {
        try {
          const { fileName } = imageAsset(image, `records[${index}].images[${imageIndex}]`);
          if (!retainedAssets.has(fileName)) removedAssets.add(fileName);
        } catch {
          // Invalid images cannot be mapped safely to an exported file.
        }
      }
    }
    await writeArchive(options.input, updated);
    try {
      await writeContentExport(options, result.html, result.assets);
    } catch (error) {
      console.error("静态 HTML 刷新失败：", error);
      return { found: true, warning: "消息已从归档删除。请用 npm run json-to-html 刷新静态页面。" };
    }
    let failures = 0;
    for (const fileName of removedAssets) {
      try {
        await unlink(resolve(options.assetsDirectory, fileName));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        failures += 1;
        console.error("归档图片清理失败：", error);
      }
    }
    const warning = failures ? `消息已从归档删除，另有 ${failures} 个图片文件清理失败。` : undefined;
    return { found: true, warning };
  } finally { await release(); }
}

async function readDeletionIds(request: IncomingMessage): Promise<Set<string> | undefined> {
  const maxBytes = 1024 * 1024;
  if (Number(request.headers["content-length"]) > maxBytes) return;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) return;
    chunks.push(bytes);
  }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return; }
  if (!body || typeof body !== "object" || !("ids" in body) || !Array.isArray(body.ids) || !body.ids.length
    || !body.ids.every((id) => typeof id === "string" && archiveRecordId.test(id))) return;
  return new Set(body.ids);
}

function reply(response: ServerResponse, status: number, data: Buffer | string, contentType: string): void {
  response.writeHead(status, { "Content-Type": contentType });
  response.end(data);
}

function json(response: ServerResponse, status: number, data: object): void {
  reply(response, status, JSON.stringify(data), "application/json; charset=utf-8");
}

export async function startArchiveEditor(options: EditorOptions, port = 3333) {
  const token = randomBytes(32).toString("hex");
  type View = { html: string; assets: Map<string, Buffer> };
  let cached: { version: string; view: Promise<View> } | undefined;
  let origin: URL;

  async function getView() {
    const info = await stat(options.input);
    const version = `${info.ino}:${info.size}:${info.mtimeMs}`;
    if (cached?.version === version) return cached.view;
    const view = (async () => {
      const archive = await readArchive(options.input);
      if (!archive) throw new Error("找不到归档 JSON。");
      const result = renderArchive(archive, options, "/assets", token);
      return { html: result.html, assets: new Map(result.assets.map(({ fileName, bytes }) => [fileName, bytes])) };
    })();
    cached = { version, view };
    void view.catch(() => { if (cached?.view === view) cached = undefined; });
    return view;
  }

  const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    try {
      if (request.headers.host !== origin.host) {
        json(response, 403, { error: "请使用终端显示的本地地址。" });
        return;
      }
      const path = new URL(request.url ?? "/", origin).pathname;
      if (request.method === "GET" && path === "/") {
        reply(response, 200, (await getView()).html, "text/html; charset=utf-8");
        return;
      }
      const assetName = /^\/assets\/([0-9a-f]{64}\.[a-z]+)$/.exec(path)?.[1];
      if (request.method === "GET" && assetName) {
        const bytes = (await getView()).assets.get(assetName);
        if (bytes) {
          response.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
          reply(response, 200, bytes, imageTypes[extname(assetName)]);
          return;
        }
      }
      const id = /^\/api\/records\/([0-9a-f]{64})$/.exec(path)?.[1];
      if (request.method === "DELETE" && (id || path === "/api/records")) {
        if (request.headers.origin !== origin.origin || request.headers["x-archive-token"] !== token) {
          json(response, 403, { error: "无效的本地删除请求。" });
          return;
        }
        const ids = id ? new Set([id]) : await readDeletionIds(request);
        if (!ids) {
          json(response, 400, { error: "请选择要删除的有效消息。" });
          return;
        }
        const result = await deleteRecords(options, ids);
        if (result.found) {
          cached = undefined;
          json(response, 200, { warning: result.warning });
        } else {
          json(response, 404, { error: "归档中找不到所选消息，请刷新后重试。" });
        }
        return;
      }
      json(response, 404, { error: "未找到资源。" });
    } catch (error) {
      if (error instanceof ArchiveLockedError) {
        json(response, 409, { error: "归档正在写入，请等扫描或转换完成后重试。" });
      } else {
        console.error("本地归档操作失败：", error);
        json(response, 500, { error: "本地归档操作失败，请查看终端。" });
      }
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("无法确定本地归档管理地址。");
  origin = new URL(`http://127.0.0.1:${address.port}/`);
  return { server, url: origin.href };
}

export async function editArchive(argv: string[]): Promise<void> {
  loadEnvironment();
  const options = readContentExportOptions("html", argv);
  if (options.help) {
    console.log("npm run edit-archive -- [--input <JSON路径>] [--output <HTML路径>]\n本地归档管理地址：http://127.0.0.1:3333/。可使用 HTML 转换的显示选项。");
    return;
  }
  await stat(options.input);
  const { url } = await startArchiveEditor(options);
  console.log(`本地归档管理：${url}\n在浏览器中打开地址，可单条删除或勾选后批量删除。Ctrl+C 停止服务。`);
}
