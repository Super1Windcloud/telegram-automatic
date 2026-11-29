import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export type ScanError = { channelId: number; messageId?: number; error: string };
export type ScanBatch = {
  number?: number;
  folder: string;
  startedAt: string;
  finishedAt: string;
  range: { limitPerChannel: number; since: string | null };
  recordCount: number;
  complete: boolean;
};
export type ScanArchive = Omit<ScanBatch, "number" | "recordCount"> & {
  schemaVersion: number;
  records: Array<{ id: string }>;
  batches?: ScanBatch[];
  errors: ScanError[];
  deletedRecordIds?: string[];
};

export const archiveRecordId = /^[0-9a-f]{64}$/;

export class ArchiveLockedError extends Error {}

export async function acquireArchiveLock(path: string, startedAt = new Date().toISOString()): Promise<() => Promise<void>> {
  await mkdir(dirname(path), { recursive: true });
  const lockPath = `${path}.lock`;
  const lock = await open(lockPath, "wx").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new ArchiveLockedError(`归档正在写入：${lockPath}`);
    throw error;
  });
  const release = async () => {
    try { await lock.close(); } finally { await unlink(lockPath); }
  };
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, startedAt }));
    return release;
  } catch (error) {
    await release();
    throw error;
  }
}

export async function readArchive(path: string): Promise<ScanArchive | undefined> {
  try {
    const archive = JSON.parse(await readFile(path, "utf8")) as ScanArchive;
    if (archive?.schemaVersion !== 1 || !Array.isArray(archive.records)
      || !archive.records.every((row) => typeof row?.id === "string") || !Array.isArray(archive.errors)
      || (archive.deletedRecordIds !== undefined && (!Array.isArray(archive.deletedRecordIds)
        || !archive.deletedRecordIds.every((id) => typeof id === "string" && archiveRecordId.test(id))))
      || (archive.batches !== undefined && (!Array.isArray(archive.batches)
        || !archive.batches.every((batch) => Number.isSafeInteger(batch?.recordCount) && batch.recordCount > 0)
        || archive.batches.reduce((count, batch) => count + batch.recordCount, 0) !== archive.records.length))) {
      throw new Error("记录或批次格式不符合 scan 归档。");
    }
    return archive;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`无法读取已有归档 ${path}：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

export function archiveBatchNumber(value: unknown, previousNumber: number, index: number): number {
  const number = value === undefined ? Math.max(1, previousNumber + 1) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= previousNumber) {
    throw new Error(`batches[${index}].number 必须是递增的非负整数。`);
  }
  return number;
}

export async function replaceArchiveFile(path: string, write: (file: Awaited<ReturnType<typeof open>>) => Promise<void>): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx");
  try {
    try { await write(file); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function writeArchive(path: string, archive: ScanArchive): Promise<void> {
  const { records, ...metadata } = archive;
  const boundaries = new Set<number>();
  let offset = 0;
  for (const batch of archive.batches ?? []) {
    offset += batch.recordCount;
    boundaries.add(offset);
  }
  await replaceArchiveFile(path, async (file) => {
    await file.writeFile(`${JSON.stringify(metadata, null, 2).slice(0, -2)},\n  "records": [`);
    for (const [index, row] of records.entries()) {
      const separator = index ? boundaries.has(index) ? ",\n\n" : ",\n" : "\n";
      await file.writeFile(`${separator}${JSON.stringify(row, null, 2).replace(/^/gm, "    ")}`);
    }
    await file.writeFile("\n  ]\n}\n");
  });
}
