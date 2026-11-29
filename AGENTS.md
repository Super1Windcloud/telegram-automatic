# Telegram 聚合工作流

- Agent 执行 `npm run scan` 时，须等到正式扫描和 HTML 聚合均成功，再将本次实际扫描的频道标为已读。零新增的成功扫描也执行此步骤。
- 仅处理本次扫描范围的频道，已读上限取本轮扫描覆盖的最新消息 ID。标记后向 Telegram 回查各频道未读数，并在结果中报告。
- 用 `npm run mark-read -- --dry-run` 获取频道 ID 和已读上限。聚合成功后，运行 `npm run mark-read -- --through <频道ID>:<消息ID>`，为每个本轮覆盖的频道分别传入 `--through`。
