import type { TelegramClient } from "@mtcute/node";
import { readDryRunFlag } from "./cli.js";
import { loadConfig } from "./config.js";
import { loadEnvironment } from "./env.js";
import { collectDialogsWithState, createTelegramClient, startTelegramClient, type CollectedDialog } from "./telegram.js";
import { selectChannels } from "./weight-scan.js";

const maxMessageId = 2_147_483_647;

export function readMarkReadOptions(argv: string[], environment: NodeJS.ProcessEnv = process.env) {
  const dryRun = readDryRunFlag(argv) ?? false;
  const through = new Map<number, number>();
  let folder = environment.TELEGRAM_SCAN_FOLDER?.trim() ?? "";
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--" || readDryRunFlag([arg]) !== undefined) continue;
    if (arg === "--help") { help = true; continue; }
    if (arg !== "--folder" && arg !== "--through") throw new Error(`未知已读参数：${arg}`);
    const value = argv[++i]?.trim();
    if (!value || value.startsWith("--")) throw new Error(`${arg} 缺少值。`);
    if (arg === "--folder") {
      folder = value;
    } else {
      const match = /^(-[1-9]\d*):([1-9]\d*)$/.exec(value);
      const channelId = Number(match?.[1]);
      const messageId = Number(match?.[2]);
      if (!Number.isSafeInteger(channelId) || !Number.isInteger(messageId) || messageId > maxMessageId) {
        throw new Error("--through 格式为 <负数频道ID>:<正整数消息ID>。");
      }
      if (through.has(channelId)) throw new Error(`频道 ${channelId} 的 --through 已指定。`);
      through.set(channelId, messageId);
    }
  }
  if (!help && !folder) throw new Error("缺少 TELEGRAM_SCAN_FOLDER，请填写 .env 或使用 --folder。");
  return { folder, dryRun, through, help };
}

type ReadResult = {
  channelId: number;
  title: string;
  maxId: number;
  unreadBefore: number;
  unreadAfter: number | null;
  manuallyUnreadAfter: boolean;
  error?: string;
};
type ReadClient = Pick<TelegramClient, "readHistory" | "getPeerDialogs" | "call">;

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export async function markChannelsRead(client: ReadClient, channels: CollectedDialog[], options: { dryRun: boolean; through: ReadonlyMap<number, number> }) {
  const selected = options.through.size ? channels.filter(({ info }) => options.through.has(info.id)) : channels;
  if (options.through.size && selected.length !== options.through.size) {
    const available = new Set(channels.map(({ info }) => info.id));
    const missing = [...options.through.keys()].filter((id) => !available.has(id));
    throw new Error(`以下频道不在目标文件夹内：${missing.join("、")}`);
  }
  const rows: ReadResult[] = selected.map(({ info, dialog }) => {
    const top = dialog.raw.topMessage;
    if (!Number.isInteger(top) || top < 0 || top > maxMessageId) throw new Error(`频道「${info.title}」的最新消息 ID 无效。`);
    return { channelId: info.id, title: info.title, maxId: Math.min(top, options.through.get(info.id) ?? top),
      unreadBefore: dialog.unreadCount, unreadAfter: null, manuallyUnreadAfter: false };
  });
  if (options.dryRun || !selected.length) return rows;

  for (const [index, { info, dialog }] of selected.entries()) {
    const row = rows[index];
    const peer = info.inputPeer;
    try {
      const coversLatest = row.maxId === dialog.raw.topMessage;
      if (row.maxId > 0 && (dialog.lastReadIngoing < row.maxId || (coversLatest && dialog.unreadCount > 0))) {
        await client.readHistory(peer, { maxId: row.maxId });
      }
      if (coversLatest && dialog.isManuallyUnread) {
        const [current] = await client.getPeerDialogs([peer]);
        if (!current || current.peer.id !== info.id) throw new Error("无法回查手动未读标记。");
        if (current.isManuallyUnread && current.raw.topMessage <= row.maxId) {
          const cleared = await client.call({ _: "messages.markDialogUnread", unread: false, peer: { _: "inputDialogPeer", peer } });
          if (!cleared) throw new Error("Telegram 未确认清除手动未读标记。");
        }
      }
    } catch (error) {
      row.error = errorText(error);
    }
  }

  try {
    const verified = await client.getPeerDialogs(selected.map(({ info }) => info.inputPeer));
    for (const [index, row] of rows.entries()) {
      const dialog = verified[index];
      if (!dialog || dialog.peer.id !== row.channelId) {
        row.error ??= "无法回查频道已读状态。";
        continue;
      }
      row.unreadAfter = dialog.unreadCount;
      row.manuallyUnreadAfter = Boolean(dialog.isManuallyUnread);
      const top = dialog.raw.topMessage;
      if (dialog.lastReadIngoing < Math.min(row.maxId, top)
        || (top <= row.maxId && (row.unreadAfter > 0 || row.manuallyUnreadAfter))) {
        row.error ??= "Telegram 未确认指定范围已读。";
      }
    }
  } catch (error) {
    for (const row of rows) row.error ??= `回查失败：${errorText(error)}`;
  }
  return rows;
}

export async function markFolderChannelsRead(argv: string[]): Promise<void> {
  loadEnvironment();
  const options = readMarkReadOptions(argv);
  if (options.help) {
    console.log("npm run mark-read -- [--folder <名称>] [--dry-run] [--through <频道ID>:<消息ID>]\n默认标记 TELEGRAM_SCAN_FOLDER 中的频道，已读上限为执行开始时各频道的最新消息 ID。\n--dry-run 列出频道、上限和未读数；可重复使用 --through，仅处理指定频道并保留上限之后的未读消息。");
    return;
  }
  const config = await loadConfig();
  const client = createTelegramClient(config);
  try {
    await startTelegramClient(client, config);
    const channels = selectChannels(await collectDialogsWithState(client), (await client.getFolders()).filters, options.folder);
    const rows = await markChannelsRead(client, channels, options);
    console.log(`文件夹「${options.folder}」：${options.dryRun ? "预览" : "已读处理"} ${rows.length} 个频道。`);
    console.table(rows.map((row) => ({ 频道: row.title, ID: row.channelId, 已读上限: row.maxId, 原未读: row.unreadBefore,
      回查未读: row.unreadAfter ?? "—", 状态: row.error ?? (options.dryRun ? "预览" : row.unreadAfter || row.manuallyUnreadAfter ? "保留后续未读" : "已读") })));
    if (rows.some((row) => row.error)) throw new Error("部分频道的已读操作或回查失败，请查看上表。");
  } finally { await client.destroy(); }
}
