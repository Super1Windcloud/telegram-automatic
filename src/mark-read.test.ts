import assert from "node:assert/strict";
import { test } from "node:test";
import type { CollectedDialog } from "./telegram.js";
import { markChannelsRead, readMarkReadOptions } from "./mark-read.js";

type ReadClient = Parameters<typeof markChannelsRead>[0];
type Peer = { channelId: number };

function channel(id: number, top: number, lastRead: number, unreadCount: number, manuallyUnread = false): CollectedDialog {
  return { info: { id, title: `channel-${id}`, inputPeer: { channelId: id } },
    dialog: { peer: { id }, raw: { topMessage: top }, lastReadIngoing: lastRead, unreadCount, isManuallyUnread: manuallyUnread } } as unknown as CollectedDialog;
}

test("read options select the configured folder and validate per-channel boundaries", () => {
  assert.equal(readMarkReadOptions([], { TELEGRAM_SCAN_FOLDER: "test" }).folder, "test");
  const options = readMarkReadOptions(["--folder", "another", "--dry-run", "--through", "-1001234:25"], {});
  assert.equal(options.folder, "another");
  assert.equal(options.dryRun, true);
  assert.deepEqual([...options.through], [[-1001234, 25]]);
  assert.equal(readMarkReadOptions(["--help"], {}).help, true);
  for (const through of ["-1:0", "1:1", "-1:2147483648", "-9007199254740992:1", "-1:bad"]) {
    assert.throws(() => readMarkReadOptions(["--folder", "test", "--through", through], {}), /--through/);
  }
  assert.throws(() => readMarkReadOptions(["--folder", "test", "--through", "-1:1", "--through", "-1:2"], {}), /已指定/);
});

test("preview returns current boundaries and out-of-folder IDs abort before any API write", async () => {
  const scope = [channel(-1, 20, 5, 15), channel(-2, 10, 10, 0)];
  const client = {} as ReadClient; // The preview and scope validation need no further API calls.
  const preview = await markChannelsRead(client, scope, { dryRun: true, through: new Map() });
  assert.deepEqual(preview.map((row) => [row.channelId, row.maxId, row.unreadBefore]), [[-1, 20, 15], [-2, 10, 0]]);
  await assert.rejects(markChannelsRead(client, scope, { dryRun: false, through: new Map([[-1, 5], [-3, 20]]) }), /不在目标文件夹/);
});

test("marks unread channels to their snapshot and clears an existing manual unread mark", async () => {
  const channels = [channel(-1, 20, 5, 15), channel(-2, 10, 10, 0, true), channel(-3, 0, 0, 0)];
  const reads: Array<[number, number]> = [];
  let cleared = false;
  const client = {
    readHistory: async (peer: Peer, { maxId }: {maxId: number}) => { reads.push([peer.channelId, maxId]); },
    getPeerDialogs: async (peers: Peer[]) => peers.map(({ channelId }) => (channelId === -1 ? channel(-1, 21, 20, 1)
      : channelId === -2 ? channel(-2, 10, 10, 0, !cleared) : channels[2]).dialog),
    call: async (request: unknown) => {
      assert.deepEqual(request, { _: "messages.markDialogUnread", unread: false, peer: { _: "inputDialogPeer", peer: channels[1].info.inputPeer } });
      cleared = true;
      return true;
    },
  } as unknown as ReadClient;
  const results = await markChannelsRead(client, channels, { dryRun: false, through: new Map() });
  assert.deepEqual(reads, [[-1, 20]]);
  assert.deepEqual(results.map((row) => [row.unreadAfter, row.manuallyUnreadAfter, row.error]), [[1, false, undefined], [0, false, undefined], [0, false, undefined]]);
  assert.ok(cleared);
});

test("an explicit upper bound leaves later messages unread and skips other channels", async () => {
  const scope = [channel(-1, 20, 5, 15, true), channel(-2, 10, 5, 5)];
  const client = {
    readHistory: async (peer: Peer, options: unknown) => {
      assert.equal(peer.channelId, -1);
      assert.deepEqual(options, { maxId: 15 });
    },
    getPeerDialogs: async (peers: Peer[]) => {
      assert.deepEqual(peers, [scope[0].info.inputPeer]);
      return [channel(-1, 20, 15, 5, true).dialog];
    },
  } as unknown as ReadClient;
  const rows = await markChannelsRead(client, scope, { dryRun: false, through: new Map([[-1, 15]]) });
  assert.deepEqual(rows.map((row) => [row.channelId, row.unreadAfter, row.manuallyUnreadAfter, row.error]), [[-1, 5, true, undefined]]);
});

test("failed reads and mismatched read positions are reported separately from successful channels", async () => {
  const client = {
    readHistory: async ({ channelId }: Peer) => { if (channelId === -1) throw new Error("CHANNEL_PRIVATE"); },
    getPeerDialogs: async () => [null, channel(-2, 20, 19, 1).dialog, channel(-3, 20, 20, 0).dialog],
  } as unknown as ReadClient;
  const scope = [-1, -2, -3].map((id) => channel(id, 20, 10, 10));
  const rows = await markChannelsRead(client, scope, { dryRun: false, through: new Map() });
  assert.deepEqual(rows.map((row) => row.unreadAfter), [null, 1, 0]);
  assert.deepEqual(rows.map((row) => row.error), ["CHANNEL_PRIVATE", "Telegram 未确认指定范围已读。", undefined]);
});
