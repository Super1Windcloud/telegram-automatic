# telegram-automatic

Utilities for exporting Telegram dialogs, classifying them with an OpenAI-compatible API, and rebuilding Telegram folders from the classification results.

## Features

- Export all dialogs to `dialogs_snapshot.json`
- Classify dialogs through an OpenAI-compatible API
- Rebuild Telegram folders from `classified_dialogs.json`
- Export dialogs that are not in any custom Telegram folder
- Export statistics for all current Telegram folders
- Export dialogs that belong to two or more custom Telegram folders
- Add dialogs from `unfiled_dialogs.json` to a named Telegram folder
- Fall back to local rules when model output cannot be parsed
- Support both a full workflow run and step-by-step commands
- Export folder channel content as formatted JSON, deduplicated by text, with Base64 images and videos skipped

## Configuration

Commands automatically load `.env` from the working directory, using Node.js 20.12+ built-in environment parsing. Existing shell environment variables take precedence over `.env`. Copy `.env.example` to `.env` for scan settings; `.env` and local `.env.*` files are gitignored, while `.env.example` is committed.

```powershell
Copy-Item .env.example .env
```

The app looks for `folder_rules.json` first and also supports `telegram-folders.config.json` for compatibility.

Create a config file from the example:

```powershell
Copy-Item folder_rules.example.json folder_rules.json
```

Then fill in:

- `api_id`
- `api_hash`
- `phone`
- `session_name`
- `dry_run`（可被命令行 `--dry-run` / `--no-dry-run` 覆盖）
- `openai.base_url`
- `openai.api_key`
- `openai.model`
- `openai.batch_size`
- `openai.api_style`
- `rules`

Supported environment variables:

- `TELEGRAM_FOLDER_RULES`
- `TELEGRAM_DIALOG_SNAPSHOT`
- `TELEGRAM_CLASSIFIED_OUTPUT`
- `TELEGRAM_UNFILED_OUTPUT`
- `TELEGRAM_FOLDER_STATS_OUTPUT`
- `TELEGRAM_FOLDER_OVERLAPS_OUTPUT`
- `OPENAI_BASE_URL`
- `OPENAI_API_KEY`
- `OPENAI_MODEL`
- `OPENAI_API_STYLE`

## Commands

```powershell
npm run snapshot
npm run classify
npm run folders
npm run unfiled
npm run folder-stats
npm run folder-overlaps
npm run file-unfiled -- 目标文件夹名称
npm run archive-folder
npm run sync-private-folder
npm run clear-private-folder
npm run clear-private-folder -- --dry-run
npm run purge-deleted-users
npm run scan -- --dry-run
npm run message-stats
npm run mark-read -- --dry-run
npm run json-to-markdown
npm run json-to-html
npm run run
```

Command summary:

- `snapshot`: export dialogs to `dialogs_snapshot.json`
- `classify`: read the snapshot and write `classified_dialogs.json`
- `folders`: rebuild Telegram folders from the classified output
- `unfiled`: export dialogs that are not included in any current custom Telegram folder
- `folder-stats`: export all current Telegram folder stats to `folder_stats.json`
- `folder-overlaps`: export dialogs that are included in two or more current custom Telegram folders to `folder_overlaps.json`
- `file-unfiled`: add dialogs from `unfiled_dialogs.json` to the specified folder; creates it if missing
- `archive-folder`: prompt for a custom Telegram folder name, then archive all dialogs currently included in that folder
- `sync-private-folder`: add unarchived private user dialogs that are not in any custom folder into the `私聊` folder
- `clear-private-folder`: delete dialogs that belong only to the `私聊` folder. Dialogs that also belong to another custom folder are skipped. Pass `--dry-run` to preview, or `--no-dry-run` to execute even when `dry_run` is true in the config file. The same flags apply to the other mutating commands.
- `purge-deleted-users`: delete dialogs for accounts that are already deleted or deactivated
- `scan`: collect and deduplicate folder content, export JSON, then stop; `scan-folder-weight` is a compatibility alias
- `message-stats`: report the total history message count and individual channel counts for `TELEGRAM_SCAN_FOLDER`
- `mark-read`: mark channels in the selected Telegram folder as read and verify the resulting unread counts
- `json-to-markdown`: convert exported JSON text and images to Markdown locally, rendering extracted image files with publication dates and without source links
- `json-to-html`: convert the same archive to a browser-ready HTML timeline
- `run`: execute the full workflow; skips reclassification if a classified file already exists

`npm run sync-folders` is kept as an alias for `npm run run`.
`npm run stats` and `npm run overlaps` are short aliases for the folder stats and folder overlap exports.

### Just shortcuts

Run `just` to list recipes. On Windows, recipes use PowerShell 7.4 or later. `just scan` runs the configured scan and HTML export. Use `just scan-only --dry-run` to preview the channels or pass other scan flags to the collector.

```powershell
just mark-read --dry-run
just json-to-html
just run test:weight-scan
```

Use `just run <script> [args...]` for any npm script in `package.json`.

## Folder content scan

`scan` is a collection-only stage. It scans all selected channels first, deduplicates by message text across the entire folder, then downloads retained images and writes one formatted JSON file. It stops after export and waits for the user to specify the next step. It does not call a model, OCR images, summarize text or filter by weight. No model API key is required for this stage. `scan-folder-weight` is retained as an alias with the same collection-only behavior.

```powershell
# List channels without collecting content
npm run scan -- --dry-run

# Collect all accessible history using .env
npm run scan

# Optional bounded scan or different date range
npm run scan -- --limit 10
npm run scan -- --since 2026-11-01 --output weight-scan
```

Use `npm run scan-incremental` to collect unread messages from the configured folder. Each channel is read from just after Telegram's last read message up to the latest message seen when the scan starts. New deduplicated records are appended to the JSON archive and HTML is refreshed after a successful scan. Use `npm run scan-incremental -- --dry-run` to preview the ranges. Read status is managed separately with `mark-read`; use a full scan to recover messages that were already marked as read.

Scan settings use **CLI flags > shell environment > .env**, with safe technical defaults for optional settings. `TELEGRAM_SCAN_FOLDER` is required. Existing `TELEGRAM_SCAN_BELOW_JIN` and `TELEGRAM_SCAN_REQUEST_TIMEOUT_MS` values are reserved for a later, explicitly requested analysis stage and are ignored by `scan`; `--below` is rejected.

| Environment variable | Example | Purpose |
| --- | --- | --- |
| `TELEGRAM_SCAN_FOLDER` | `小姐` | Exact folder name (required) |
| `TELEGRAM_SCAN_LIMIT` | `0` | Messages per channel; zero means all accessible history |
| `TELEGRAM_SCAN_SINCE` | empty | Optional ISO date/time cutoff |
| `TELEGRAM_SCAN_OUTPUT` | `weight-scan` | Output directory |
| `TELEGRAM_SCAN_EXPORT_FILE` | `folder-content.json` | JSON filename relative to the output directory, or an absolute JSON path |
| `TELEGRAM_SCAN_DRY_RUN` | `false` | `true` only lists channels |
| `TELEGRAM_SCAN_IMAGE_MAX_MIB` | `15` | Maximum single-image size in MiB |
| `TELEGRAM_SCAN_ALBUM_MAX_MIB` | `40` | Maximum retained image size per post/album in MiB |
| `TELEGRAM_SCAN_DOWNLOAD_TIMEOUT_MS` | `60000` | Timeout for downloading each image, in milliseconds |

The default export is `weight-scan/folder-content.json`, which is gitignored. Custom output paths should also be excluded from version control. Each scan reads the existing archive and appends only new deduplicated posts to `records`. If there are no new posts, the archive's contents and modification time stay the same.

- Deduplication compares the complete merged text of each post/album after NFKC Unicode normalization and collapsing whitespace. It is an exact comparison after normalization, without fuzzy matching, OCR or image comparison. Distinct nonblank text remains distinct even when pictures are identical. Picture-only posts with no text are retained separately.
- For new posts, `sources` keeps all occurrences found in the current scan, with channel IDs/titles, message IDs, dates and links. The first copy supplies the text and images. Previously archived posts are skipped before image download. An album is one logical post.
- Video messages are skipped entirely, including their captions. Round videos, animations, and documents with a `video/*` MIME type are also skipped. A mixed album retains its other text and images. Photo attachments and image documents are exported; other media are not downloaded, but their message text can still be retained.
- Images are written as `base64` with `mimeType`, `byteLength`, `sha256` and `messageId`. Image checksums verify file integrity. The existing archive is read into memory for deduplication, and new records are written one at a time after all channels have been scanned.
- A blank line separates batches in `records`. The matching `batches` entries record each batch's folder, scan range, timestamps, record count and completion status. On the first append to an older export, its existing records become the first batch.
- `--limit` applies per channel; a complete boundary album can exceed the limit/date cutoff. Dates use UTC; timestamps must include a timezone, e.g. `2026-11-01T00:00:00+08:00`. The current scan range is recorded in the export.
- Only channels currently belonging to the folder, including pinned channels, are selected. The script does not join channels, follow channel links, modify folders, send messages or mark them as read. Inaccessible, hidden and deleted history cannot be retrieved.
- The export includes `stage: "collected"` and `nextStep: "awaiting_user"`. Top-level `stats` describe the latest appended batch. `errors` accumulates errors from written batches, and `complete` is false if any written batch is incomplete. A scan with channel or image errors exits with a failure status. A failed scan with no new records reports the failure in the terminal and leaves the archive as it was.
- A temporary file is atomically renamed to the final path after export; older exports remain available until then. A neighboring `.json.lock` file prevents concurrent writes to the same export. After an interrupted process, confirm it has stopped before removing its stale lock. A temporary file left by interruption is not a complete JSON export.

For Chinese instructions, see [README.zh-CN.md](README.zh-CN.md).

Verification:

```powershell
npm run typecheck
npm run test:weight-scan
```

## Folder message counts

```powershell
npm run message-stats
npm run message-stats -- --folder 小姐 --output weight-scan/message-stats.json
```

Defaults to `TELEGRAM_SCAN_FOLDER` and writes formatted JSON to `TELEGRAM_MESSAGE_STATS_OUTPUT`, or `<TELEGRAM_SCAN_OUTPUT>/message-stats.json` when unset. CLI `--folder` / `--output` override these settings. This is separate from `folder-stats`, which counts dialogs rather than messages.

Each channel's count comes from Telegram's history total (`getHistory` with a single-message page); it is not inferred from message IDs or page length. The folder total is the sum of its channel totals, including videos and repeated messages. Album items count as individual messages, and service messages are included as reported by Telegram. The command ignores scan limits, date filters, deduplication and media filters. It only covers accessible history in the folder's channels, including pinned channels, and does not download media or call a model.

Channels are queried separately, so results are not an atomic snapshot; `queriedAt` records each query time. On failure, that channel's `messageCount` and the overall `totalMessages` are `null`; `knownTotalMessages` sums only successful channels. The partial JSON is saved with `complete: false` and the command exits with an error. An empty folder produces a complete report with zero messages.

```powershell
npm run test:message-stats
```

## Mark channels as read

```powershell
npm run mark-read -- --dry-run
npm run mark-read
npm run mark-read -- --folder 小姐 --through -1001234567890:12345
```

The command defaults to `TELEGRAM_SCAN_FOLDER`. It captures the latest message ID in each selected channel and marks history through that point as read. The console shows the unread count before and after verification. Preview the scope with `--dry-run`. Repeat `--through <channel ID>:<message ID>` to select specific channels and preserve unread messages beyond each specified boundary.

## JSON content to Markdown

```powershell
# Convert scan output to a Markdown file in the same directory
npm run json-to-markdown

# Explicit paths
npm run json-to-markdown -- --input weight-scan/folder-content.json --output weight-scan/content.md
```

The default input follows `TELEGRAM_SCAN_OUTPUT` and `TELEGRAM_SCAN_EXPORT_FILE`; the default output replaces the input extension with `.md`. Optional `.env` settings `TELEGRAM_MARKDOWN_INPUT` and `TELEGRAM_MARKDOWN_OUTPUT` override those paths, and CLI `--input` / `--output` take precedence.

The converter reads `records[].text` and `records[].images`, preserving order and line breaks. Source channel names and links are omitted from Markdown and remain in the input JSON; publication dates are shown separately for each retained post. Image-bearing records are retained by default, including image-only records; text-only records are skipped unless explicitly enabled. Base64 images are decoded into a sibling `<Markdown filename>.assets/` directory. Each post's pictures share one HTML paragraph block, wrapping to fit the available width. Thumbnails default to 120px wide and preserve aspect ratio without cropping; click one to open the full image. Set `TELEGRAM_MARKDOWN_IMAGE_WIDTH` or `--image-width` to change the width. The Markdown reader must support HTML image blocks.

Move or share the image directory together with the Markdown file. Configure the directory with `TELEGRAM_MARKDOWN_ASSETS_DIR` or `--assets-dir`; relative values are resolved against the Markdown output directory, and the image directory must be on the same drive as the Markdown file.

For Zed compatibility, every image group is wrapped in a standalone `<p>` HTML block, with opening and closing tags on their own lines and no blank lines inside. Zed 1.28.1 parses HTML blocks separately from inline HTML; bare inline `<a><img></a>` markup can appear as text rather than images ([upstream issue](https://github.com/zed-industries/zed/issues/65751)). Keep the block wrapper when editing the generated file. Thumbnail width and image files are unchanged by this wrapper.

Markdown export defaults to image-bearing records only (`TELEGRAM_MARKDOWN_REQUIRE_IMAGES=true`); text-only records are skipped and section numbers remain consecutive. Use `TELEGRAM_MARKDOWN_REQUIRE_IMAGES=false` or `--include-text-only` to retain text-only records, or `--images-only` to enforce the filter. This filter does not modify the input JSON.

Every exported record includes a publication date from `sources[0].date`, matching the retained post and its images. Dates use `Asia/Shanghai` by default; configure `TELEGRAM_MARKDOWN_TIMEZONE` or `--timezone` to change the display timezone. Duplicate repost dates do not replace the retained source date. Missing or invalid dates are shown as unknown. Source channel names and links remain hidden.

Markdown keeps visible batches in append order, with a divider, collection time and new record count for each batch. Batches with no visible posts are omitted. Posts within each batch default to oldest-first publication order, with unknown dates last. Set `TELEGRAM_MARKDOWN_SORT_ORDER` or `--sort-order` to `asc`, `desc`, or `source` to choose chronological, reverse chronological, or original JSON order. Older exports without batch metadata are sorted as a single group. The header shows the latest saved collection time. An offline archive can contain posts that have since disappeared from Telegram.

Supported image MIME types: JPEG, PNG, WebP, GIF, BMP, AVIF and SVG. Optional source SHA-256 and byte-length fields are checked before writing; invalid images cause conversion to fail. Identical image bytes of the same MIME type share one asset file without changing message deduplication or removing image references. Old image files are retained when rerunning the conversion.

An incomplete source export is labelled as such in the Markdown. Input must contain a `records` array with string `text` fields; output cannot overwrite the input JSON. Conversion is entirely local and does not run Telegram collection, OCR, summaries or weight filtering.

```powershell
npm run test:markdown
```

## JSON content to HTML

```powershell
npm run json-to-html
npm run json-to-html -- --input weight-scan/folder-content.json --output weight-scan/archive.html --include-text-only
```

The default output is `weight-scan/folder-content.html`. Open it in a browser and keep the sibling `folder-content.assets/` directory with the page when moving it. The timeline shows publication dates and collection batch dividers, with compact image thumbnails that link to the originals. When multiple batches are visible, the sidebar highlights the current batch. Use its arrows or date links to jump to a divider. By default, the timeline shows posts with images, sorted oldest first within each batch, using the `Asia/Shanghai` timezone and 96 px thumbnails.

HTML accepts the same conversion flags as Markdown. Use the `TELEGRAM_HTML_*` settings in `.env.example` to configure paths, thumbnail width, filtering, timezone, and sort order.

Run `npm run edit-archive` and open `http://127.0.0.1:3333/` to delete messages from the local archive. You can delete an individual message, select messages across batches and use **Delete selected**, or use the delete button beside a batch to remove all its records, including messages hidden by the image filter. Each deletion requires confirmation, updates the JSON and HTML, and excludes the deleted record IDs from later scans.

## Notes

- Exported dialog records now also include diagnostic fields such as `entityKind`, `peerType`, `chatType`, `inputPeerType`, `hasPublicUsername`, and `normalizedId`
- Dialogs pinned inside a custom Telegram folder are treated as filed, even when Telegram returns them only via that folder's `pinnedPeers`
- Private chats and bots are grouped by type before model classification
- Groups and channels are sent to the configured API for categorization
- Existing custom Telegram folders are cleared before new folders are created
- The classified output is persisted locally so the folder step can be rerun without calling the API again
