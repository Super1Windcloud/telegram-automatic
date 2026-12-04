set positional-arguments := true
set windows-shell := ["pwsh", "-NoLogo", "-NoProfile", "-CommandWithArgs"]

# The first positional argument is the recipe name under PowerShell.

npm_args := if os_family() == "windows" { '$npmArgs = @($args | Select-Object -Skip 1);' } else { '' }
forward_args := if os_family() == "windows" { '@npmArgs; exit $LASTEXITCODE' } else { '"$@"' }
run_script := if os_family() == "windows" { '$npmArgs = @($args | Select-Object -Skip 2); npm run $args[1] -- @npmArgs; exit $LASTEXITCODE' } else { 'script="$1"; shift; npm run "$script" -- "$@"' }

# Show available recipes.
default:
    @just --list

# Run any script defined in package.json.
run script *args:
    @{{ run_script }}

# Collect Telegram content and generate HTML using the configured paths.
scan:
    @npm run scan-incremental &&  npm run mark-read

# Collect JSON. Accepts scan flags such as --dry-run or --folder.
scan-only *args:
    @{{ npm_args }} npm run scan-folder-weight -- {{ forward_args }}

# Mark Telegram channels as read. Use --dry-run to preview.
mark-read *args:
    @{{ npm_args }} npm run mark-read -- {{ forward_args }}

# Count messages in the configured Telegram folder.
message-stats *args:
    @{{ npm_args }} npm run message-stats -- {{ forward_args }}

# Convert the local JSON archive to HTML.
json-to-html *args:
    @{{ npm_args }} npm run json-to-html -- {{ forward_args }}

# Start the local archive editor at http://127.0.0.1:3333/.
server *args:
    @{{ npm_args }} npm run edit-archive -- {{ forward_args }}

# Convert the local JSON archive to Markdown.
json-to-markdown *args:
    @{{ npm_args }} npm run json-to-markdown -- {{ forward_args }}

# Run the TypeScript type checker.
typecheck:
    @npm run typecheck
