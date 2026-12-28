---
name: elnora-platform
description: >
  Use when the user asks about "Elnora platform", "elnora CLI", "platform API",
  "platform overview", "what commands are available", "elnora help",
  "how to use Elnora", "Elnora routines", "credits", "credit usage", "spending limits",
  "knowledge sources", "connections", "saved skills", "bulk upload", "bulk archive",
  or any general question about the Elnora AI Platform that doesn't fit a specific domain.
  Routes to domain-specific sub-skills for token-efficient guidance.
---

# Elnora Platform CLI

Route Elnora Platform queries to the correct sub-skill. Load only what is needed.

## Tool Access

Elnora is available via two methods. Use whichever is configured.

**Option A — CLI via Bash (preferred)**

Run commands via your Bash/Shell tool as `elnora <group> <action> ...`. Verify with `elnora --version`. CLI uses ~5× fewer tokens than MCP.

**Option B — MCP tools (when CLI isn't installed)**

Look for tools prefixed `mcp__elnora__` in your available tools. Each domain-specific sub-skill (elnora-files, elnora-tasks, etc.) has an MCP Tool Names table showing the mapping from CLI commands to MCP tool names.

**If neither is available, tell the user to install one:**

- CLI: `curl -fsSL https://cli.elnora.ai/install.sh | bash` (macOS/Linux)
  or `irm https://cli.elnora.ai/install.ps1 | iex` (Windows)
- MCP: `claude mcp add elnora --transport http --scope user https://mcp.elnora.ai/mcp`
  then `/mcp` to authenticate.

**Never fabricate tool names.** This skill routes to sub-skills; each sub-skill lists its valid commands and their MCP equivalents.

## Troubleshooting

If anything looks wrong — auth errors, unexpected hosts, or connectivity failures — run `elnora doctor` first. It reports the actual API / AI-server / MCP hosts, auth state, version, and connectivity. Run `elnora config show` to print the resolved endpoints and active profile. Do not guess hostnames or URLs.

## Invocation

```bash
CLI="elnora"
```

Global flags go BEFORE the subcommand (recommended, always works):

```bash
$CLI --compact tasks list               # recommended
$CLI tasks list --compact               # also works
```

## Global Flags

| Flag | Effect |
|------|--------|
| `--compact` | Minified JSON — use for agent workflows. Leave it out when you want a file's raw content (`files content`, `files download`): it wraps the file in JSON |
| `--output <json\|csv\|table\|markdown>` | Output format (default: table on a terminal, json when piped) |
| `--md` | Markdown output (same as `--output markdown`) |
| `--fields "id,name"` | Return only these fields |
| `--profile <name>` | Named profile (default: `default`). Set with `auth login --profile <name>` |
| `--json` | Force JSON output, also on a terminal |
| `--quiet` | No spinners and no update notices |
| `--no-color` | No colored output |

## Updates

On first use in a session, run `elnora update` to check for updates. If an update is available, inform the user and follow the printed instructions to update.

## Auth

Requires `ELNORA_API_KEY` environment variable (prefix: `elnora_live_`), `ELNORA_MCP_API_KEY`, or a saved profile in `~/.elnora/profiles.toml`.

```bash
$CLI --compact auth status
# -> {"profile":"default","authenticated":true,"organizationCount":N}
```

Get keys: platform.elnora.ai > Settings > API Keys

## Routing Table

| Need | Sub-skill | Trigger keywords |
|------|-----------|------------------|
| Create/manage/message tasks, protocol generation, headless runs, stop a run | `elnora-tasks` | task, protocol, send message, conversation, generate, run, CI |
| Browse/read/upload/version/copy/share/move files | `elnora-files` | file, content, version history, upload, download, fork, working copy, share file, move file |
| Find tasks or files by keyword | `elnora-search` | search, find, query |
| Browse/create/rename/move/copy/archive/share Knowledge Base folders | `elnora-folders` | folder, KB folder, create folder, move folder, share folder |
| Approve/reject Knowledge Base auto-tidy proposals | `elnora-review` | review queue, KB review, approve, reject, auto-tidy |
| Read org details, members, billing, invitations, member directory, SSO status, compliance exports, auto-tidy, shared library | `elnora-orgs` | organization, org, billing, invitations, member directory, auto-tidy, sso, compliance export, library |
| Auth, API keys, account, health, diagnostics | `elnora-admin` | login, logout, profiles, api key, health, account, feedback, audit, completion |
| What can the Elnora Agent do? (tools, search, memory) | `elnora-agent` | agent capabilities, agent tools, what can agent do |
| Routines, usage, credits, knowledge sources, connections, saved skills, bulk work | this skill, see "Commands Without a Sub-skill" | routine, schedule, usage, credits, sync, connection, saved skill, bulk |

## Positional Argument Convention

Required string fields ending in `Id` (e.g. `taskId`, `folderId`, `fileId`) become positional arguments. Everything else becomes a flag.

```bash
elnora tasks get <task-id>              # taskId -> positional
elnora files list --folder-id <UUID>    # folderId -> flag (it is optional here)
elnora files upload --file-path ./a.pdf --folder-id <UUID>  # filePath -> flag (doesn't end in "Id")
elnora files move <file-id> <parent-folder-id>  # fileId and parentFolderId -> positional
```

**Rule:** positional if and only if the field is: required + not boolean + no enum choices + key ends in "Id".

## ID Format

All IDs are UUIDs: `bfdc6fbd-40ed-4042-9ea7-c79a5ec90085`. Invalid format exits 2 with a validation error to stderr.

Exception: `userId` is an integer like `42` (`account get`, `account update`, `skills member-get`, and every `--user-id`).

## Pagination

List endpoints return:

```json
{"items":[...],"page":1,"pageSize":25,"totalCount":N,"totalPages":N,"hasNextPage":true,"hasPreviousPage":false}
```

Use `--page N --page-size N` (max 100). Check `hasNextPage` to paginate.

`files list` has a shape of its own: `{"items":[...],"page":1,"pageSize":50,"totalCount":N,"truncated":false}`. See the `elnora-files` skill.

Message endpoints use cursor-based pagination: check `hasMore` and pass `--cursor <nextCursor>`.

## Error Contract

Errors -> stderr, exit code > 0:

```json
{"error":"message","code":"AUTH_FAILED","suggestion":"how to fix"}
```

| Code | Exit | Action |
|------|------|--------|
| `AUTH_FAILED` | 3 | Check ELNORA_API_KEY env var or profile |
| `NOT_FOUND` | 4 | Verify the UUID |
| `VALIDATION_ERROR` | 2 | Check parameters. Also an unknown command or flag |
| `RATE_LIMITED` | 5 | Wait and retry (see Rate Limits below) |
| `SERVER_ERROR` | 6 | Retry later |
| `FORBIDDEN` | 1 | Your role or the key's scopes do not allow it. `elnora whoami` shows both |
| `NETWORK_ERROR` | 1 | Run `elnora doctor` |
| `RESPONSE_TIMEOUT` | 124 | The agent may still work. Read `tasks messages <TASK_ID>` later |
| `ELNORA_ERROR` | 1 | Unexpected — report bug |

`elnora run`, `--wait` and `--stream` also use the exit code to say how the agent's run ended: 0 completed, 1 failed or cut off, 7 waits for a person. See the `elnora-tasks` skill.

A bulk command or `files upload-batch` with failed items does not exit 0. It still prints one result per item.

## Rate Limits

On HTTP 429 the CLI waits and retries by itself. Exit code 5 means that it gave up after several tries.

**Agent strategy:** On exit code 5, wait a minute before you try again. Do not retry in a tight loop.

## File Upload Limits

| Constraint | Value |
|-----------|-------|
| Max file size | 100 MB |
| Max filename length | 255 characters |
| Max files per batch upload | 50 |
| Accepted file types | Any, except blocked types such as executables, installers and pickle files (`files formats` lists them). Empty files are refused |

## Common Workflow

Tasks are conversations with the agent. Files live in Knowledge Base folders. Typical flow:

1. `--compact tasks create --title "..."` -> create a task and keep its `id`
2. `tasks send <TASK_ID> --message "..." --stream` -> send a message and stream the agent response
3. `tasks send <TASK_ID> --message "..." --stream` -> send a follow-up in the same task
4. `tasks messages <TASK_ID>` -> read conversation history (or use `--wait` instead of `--stream` in steps 2-3)
5. `--compact files list --q "..."` -> find a generated file by name
6. `files content <FILE_ID>` -> read a protocol file

**One shot:** `elnora run "..." --attach ./data.csv --download-outputs ./out` does all of it in one command: upload, ask, wait, download.

See `elnora-tasks` skill for full response retrieval details (`--stream`, `--wait`, MCP behavior).

## Commands Without a Sub-skill

Run `elnora <group> <action> --help` for the flags. A key can do what its person's role and the key's own scopes allow. "Owner or Admin" below names the role an action needs.

### Routines

A routine runs the agent on a schedule or on a command.

```bash
$CLI --compact routines list
$CLI --compact routines create --name "Weekly papers" --instructions "Summarize new BRCA1 papers" --cron-expression "0 8 * * 1" --timezone "Europe/Tallinn"
$CLI --compact routines create --name "QC report" --instructions "..." --trigger-kind command --command-name qc-report
$CLI --compact routines update <ROUTINE_ID> --instructions "..."
$CLI --compact routines update <ROUTINE_ID> --status paused
$CLI --compact routines run-now <ROUTINE_ID>
$CLI --compact routines delete <ROUTINE_ID>
```

**A new routine, or an edit of its name, instructions or schedule, does not apply at once. It waits until its owner clicks Save routine in Elnora under Settings > Routines.** Tell the user this after every create or edit. Pausing and resuming (`--status paused` / `--status active`) work at once. `run-now` works only for a routine that is on, and uses credits.

Also: `get`, `versions`. Owner or Admin: `org-list`, `org-set-enabled` (`--enabled` or `--no-enabled`, for every routine in the organization), `take-over`.

### Usage, Credits and Limits

```bash
$CLI --compact usage me-query --range last_30_days --by model       # your own usage
$CLI --compact usage me-activity-csv --range last_7_days --output-file usage.csv
$CLI --compact limits me                                            # limits that apply to you
$CLI --compact credits notice                                       # the credit warning, if there is one
# Owner or Admin: the same for the whole organization
$CLI --compact credits balance
$CLI --compact usage query --range this_month --by member
$CLI --compact usage money
```

`--by` is `section`, `group`, `item`, `model`, `provider`, `route`, `role`, `member`, `task`, `paid_by`, `paid_from` or `outcome`. Give a window with `--range`, or with `--from` and `--to` (UTC). The credit commands only read: buy credits in the web app (`elnora open billing`).

### Knowledge Sources

A source keeps a SharePoint, OneDrive or Google Drive folder in sync with the Knowledge Base.

```bash
$CLI --compact sources list
$CLI --compact sources create <CONNECTION_ID> --link "<FOLDER_LINK>"    # or --own-drive
$CLI --compact sources sync <SOURCE_ID>
$CLI --compact sources update <SOURCE_ID> --no-enabled                  # stop the scheduled sync
$CLI --compact sources delete <SOURCE_ID>                               # archives the synced copies
```

Also: `items`, `stop`. A source is personal unless you pass `--scope org`. Owner or Admin: `recover`, which brings back files that removing a source archived.

### Connections

MCP servers that the agent may use in your tasks.

```bash
$CLI --compact connections list
$CLI --compact connections create --name "Lab server" --url https://mcp.example.com/mcp --connect
$CLI --compact connections probe <CONNECTION_ID>                        # list its tools
$CLI --compact connections set-enabled <CONNECTION_ID> --no-enabled     # pause it
$CLI --compact connections delete <CONNECTION_ID>
```

Pass headers that hold a key with `--headers-json -` on stdin, so that the key is not in the shell history. The address of a connection cannot change: create a new one. Also: `providers`, `registry`, `slack`, `update`, `set-default`. Owner or Admin: `inventory`.

### Saved Skills and Workflows

```bash
$CLI --compact skills list                                              # yours; --scope org for the organization's
$CLI --compact skills get --scope user --slug <SLUG>
$CLI --compact skills update --scope user --slug <SLUG> --instructions - < new-instructions.md
$CLI --compact skills restore --scope user --slug <SLUG> --version 3
$CLI --compact skills publish --slug <SLUG>                             # share yours with the organization
$CLI --compact skills delete --scope user --slug <SLUG>
```

An organization skill can be changed by its author, an Owner or an Admin. Owner or Admin: `members`, `member-get`, `member-publish`. There is no create command: ask Elnora in a task to save a skill.

### Bulk Work

Up to 50 items per call, or 1,000 files with `--dir`. Try it with `--dry-run` first.

```bash
$CLI --compact bulk files-upload --dir ./results --folder <FOLDER_ID>
$CLI --compact bulk files-download --file-ids "<ID_1>,<ID_2>" --out-dir ./out
$CLI --compact bulk files-move <DESTINATION_FOLDER_ID> --ids "<ID_1>,<ID_2>"
$CLI --compact bulk tasks-archive --ids "<ID_1>,<ID_2>"
```

Also: `files-archive`, `files-restore`, `files-copy`, `files-share`, `files-unshare`, `tasks-unarchive`, `review-approve`, `review-reject`. The answer has `succeededCount`, `failedCount` and one result per item.

### Models, Design and Secrets

- `models catalogue`, `models policy`, `models notice`: which models the organization has, and its rules.
- `design get`, `design update --content -`, `design reset`, `design upload-logo --file-path logo.png`, `design delete-logo`: the look of the documents Elnora makes for the organization. Changes need an Owner or Admin.
- `secrets list`, `secrets mine`: names and status only, never a value.

### MCP Tool Names

On the MCP server these groups are one tool each. Pass the action in camelCase, e.g. `{"action":"runNow","routineId":"..."}`.

| CLI group | MCP tool name |
|-----------|---------------|
| `routines` | `elnora_routines` |
| `usage`, `credits`, `limits` | `elnora_credits_usage` (`usage me-query` is `myQuery`; `limits get` is `limits`; `limits me` is `myLimits`) |
| `sources` | `elnora_sources` |
| `connections` | `elnora_connections` |
| `skills` | `elnora_skills` |
| `bulk` | `elnora_bulk` (no local files: `filesUploadContent` instead of `files-upload`, and no download) |
| `models` | `elnora_models` |
| `design` | `elnora_design` |
| `secrets` | `elnora_secrets` (`listOrg`, `listMine`) |

## All Command Groups

```
elnora account      Read and update your account, agreements
elnora api-keys     List API keys, read the creation policy
elnora audit        View audit logs
elnora auth         Manage authentication
elnora bulk         Upload, download, move, copy, share or archive many items
elnora completion   Generate shell completion script
elnora config       Show the resolved endpoints and active profile
elnora connections  Manage MCP connections
elnora credits      Read credit balance, orders and billing details
elnora design       Manage the organization's document design
elnora doctor       Run diagnostics (API, auth, version, config checks)
elnora feedback     Submit feedback
elnora files        Manage files (share, move, versions, batch upload)
elnora folders      Manage Knowledge Base folders (browse, share)
elnora health       Check platform reachability
elnora library      Manage organization library
elnora limits       Read spending limits
elnora mcp          Run as MCP server (mcp serve --http or --stdio)
elnora models       Read the model catalogue and policy
elnora open         Open platform pages in browser
elnora orgs         Read organizations (members, directory, billing, SSO), rename one, exports, set-autotidy
elnora protocols    Generate a protocol in one call
elnora review       Approve/reject Knowledge Base review-queue items
elnora routines     Manage scheduled and command routines
elnora run          Run one prompt end to end (CI, automation)
elnora search       Search tasks, files, and file content
elnora secrets      List secret metadata, never values
elnora setup        Configure AI coding tools (Claude Code, Cursor, VS Code, Codex)
elnora skills       Manage saved skills and workflows
elnora sources      Manage synced knowledge sources
elnora tasks        Manage tasks
elnora update       Check for updates (use --install to apply)
elnora usage        Read credit usage and export it
elnora whoami       Show your user, organization, role and key scopes
```
