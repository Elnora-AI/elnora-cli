---
name: elnora-tasks
description: >
  This skill should be used when the user asks to "create a task", "send a message",
  "generate a protocol", "list tasks", "get task", "view task details",
  "read task messages", "update task status", "archive a task", "unarchive a task",
  "restore a task", "list archived tasks", "task attachments", "read an attachment",
  "talk to Elnora", "ask Elnora to generate", "protocol conversation",
  "elnora run", "run Elnora in CI", "stop a run", "cancel a task run", "task usage",
  or any task involving Elnora Platform task management and protocol generation.
---

# Elnora Tasks

Tasks are conversations with the Elnora AI Agent. Send messages to generate protocols, iterate on outputs, and reference uploaded files.

## Tool Access

Elnora is available via two methods. Use whichever is configured.

**Option A — CLI via Bash (preferred)**

Run commands via your Bash/Shell tool as `elnora <group> <action> ...`. Verify with `elnora --version`. CLI uses ~5× fewer tokens than MCP.

**Option B — MCP tools (when CLI isn't installed)**

Look for tools prefixed `mcp__elnora__` in your available tools. Call them with structured parameters (camelCase — e.g. `taskId`, not `task-id`). See the "MCP Tool Names" table below for the mapping.

**If neither is available, tell the user to install one:**

- CLI: `curl -fsSL https://cli.elnora.ai/install.sh | bash` (macOS/Linux)
  or `irm https://cli.elnora.ai/install.ps1 | iex` (Windows)
- MCP: `claude mcp add elnora --transport http --scope user https://mcp.elnora.ai/mcp`
  then `/mcp` to authenticate.

**Never fabricate tool names.** Valid commands are in the Commands section; their MCP equivalents are in the MCP Tool Names table.

## Invocation

```bash
CLI="elnora"
```

## Response Retrieval

The Elnora backend processes agent responses asynchronously. When you send a message, the POST returns immediately with the user message echo — the AI response arrives separately. Use `--stream` or `--wait` to collect it.

| Mode | Flag | Behavior | Use when |
|------|------|----------|----------|
| **Streaming** | `--stream` | Real-time output over SSE | **Default choice.** Best UX, pipeable |
| Polling | `--wait` | Polls every 2s until the reply is finished, then prints the message object | You need the JSON message object, not real-time output |
| Fire-and-forget | _(no flag)_ | Returns immediately, no response | You'll check `tasks messages` manually later |

Both `--stream` and `--wait` wait up to 30 minutes. Change it with `--timeout <seconds>` (10 to 3600).

**Recommended:** Always use `--stream` unless you have a specific reason not to. The reply goes to stdout, status events (`think`, `tool_start`, `tool_end`, `progress`) go to stderr — so output is pipeable: `elnora tasks send ... --stream > response.txt`. A terminal shows the reply line by line while it is written; a pipe or a file gets the final text once, at the end.

**MCP mode:** `elnora_tasks_send` and `elnora_tasks_create` start the run and return at once, without the response. Poll `elnora_tasks_get` until `isRunning` is false, then read the reply with `elnora_tasks_messages`.

### How the Run Ended

With `--stream`, `--wait` and `elnora run`, the exit code says how the run ended. Check it before you use the reply.

| Exit | Meaning | What to do |
|------|---------|------------|
| 0 | The reply is complete | Show it |
| 1 | The run failed, was cancelled, or the reply was cut off | Show what came and say that it is not complete. Ask again in the same task |
| 7 | The run waits for a person | See below |
| 124 | `--timeout` was reached (code `RESPONSE_TIMEOUT`) | The agent may still work. Read `tasks messages` later, do not send the message again |

Errors before the run use the codes of the error contract (see `elnora-platform`).

`elnora run` also gives a code on stderr:

| Code | Exit | Meaning |
|------|------|---------|
| `TASK_FAILED` | 1 | The run failed or was cancelled |
| `TASK_INCOMPLETE` | 1 | The run ended without a finished reply, or it still runs. Read `tasks messages` before you ask again |
| `PERSISTED_STATE_UNAVAILABLE` | 1 | The saved reply could not be read. The live text can miss notices. Read `tasks messages` |
| `TASK_AWAITING_INPUT` | 7 | The agent asks a question |
| `TASK_AWAITING_APPROVAL` | 7 | The agent waits for an approval |

With exit 7, stderr says what the run waits for:

- **A question.** Show it to the user and send their answer with `tasks send <TASK_ID> --message "..."`. Do not answer for them.
- **An approval, or a plan for a large job.** Only a person can approve or refuse it, in the Elnora web app. Tell the user, and do not try to work around it.
- **A pause.** The user continues the run in the web app.

**Background helpers:** the agent can start helpers and reply before they are done. The CLI then waits for the final reply, up to `--timeout`. If the helpers end and no final reply comes, it prints the last reply and exits 1.

SSE event types:

| Event | Payload | Direction | Description |
|-------|---------|-----------|-------------|
| `think` | `content`, `turn` | stderr | Agent reasoning/planning status |
| `tool_start` | `tool` | stderr | Tool execution begins |
| `tool_end` | `tool`, `duration_ms`, `success` | stderr | Tool execution completed |
| `progress` | `content` | stderr | Intermediate status message |
| `token` | `content`, `agent`, `replace` | stdout | Response content. With `replace`, the text so far was a draft and `content` takes its place |
| `completed` | `content` (optional) | stdout | Stream finished |
| `awaiting_input`, `ask_user` | `content` (optional) | stdout | The agent asks the user a question |
| `approval_required` | `content` (optional) | stdout | The agent waits for an approval |
| `error` | `content` | stderr | Pipeline error |
| `timeout` | — | stderr | `--timeout` was reached |

The CLI reads the saved reply after the stream ends. The saved reply decides the final text and the exit code.

**IMPORTANT — Always show the full response:** When Elnora returns a response (protocol, literature review, analysis, etc.), print the **entire** assistant content back to the user. No truncation, no summarization, no "here are the key points." The user asked Elnora to generate something — show them everything Elnora said, including comments, suggestions, warnings, and explanations. Strip JSON wrapper/metadata but preserve all human-readable content.

## Commands

### List Tasks

```bash
$CLI --compact tasks list
$CLI --compact tasks list --status archived     # only archived tasks
$CLI --compact tasks list --status all
$CLI --compact tasks list --ids "<TASK_ID_1>,<TASK_ID_2>"
$CLI --compact tasks list --page 2 --page-size 50
```

`--status` is `active` (default — hides archived), `archived`, or `all`. Pagination: `--page` (default 1), `--page-size` (default 25, max 100).

Response:

```json
{"items":[{"id":"<UUID>","title":"...","status":"active","messageCount":4,"lastMessageAt":"...","createdAt":"...","isRunning":false}],"page":1,"pageSize":25,"totalCount":N,"totalPages":N,"hasNextPage":false,"hasPreviousPage":false}
```

### Get Task

```bash
$CLI --compact tasks get <TASK_ID>
$CLI --compact tasks get <TASK_ID> --include-messages
```

Returns full task detail with its files (`fileReferences`). Use this to inspect a task before interacting. `isRunning` is true while the agent or its helpers work, and false while the run waits for a person.

### Create Task

```bash
$CLI --compact tasks create --title "PCR protocol for BRCA1" --message "Generate a simple PCR protocol for BRCA1 exon 11"
```

| Flag | Required | Notes |
|------|----------|-------|
| `--title` | No | Task title, at most 100 characters (auto-generated if omitted) |
| `--message` | No | Initial message to start the conversation (`-` reads it from stdin) |
| `--file-refs` | No | Comma-separated file UUIDs to attach to the initial message |
| `--stream` | No | Stream agent response in real-time via SSE. Requires `--message` |
| `--wait` | No | Poll for agent response. Requires `--message` |
| `--timeout` | No | Seconds to wait with `--stream` or `--wait` (10-3600, default 1800) |
| `--client-time-zone` | No | IANA timezone of the user, e.g. `Europe/Tallinn` |

Returns the created task with its `id`. If `--message` is provided without `--stream` or `--wait`, the response is fire-and-forget — use `tasks messages` to check later.

With `--stream` it prints only the reply, and with `--wait` the reply message (its `taskId` is the task). To keep the task ID with `--stream`, create the task without `--message` first, then use `tasks send`.

### Send Message

```bash
# Stream response in real-time (recommended)
$CLI --compact tasks send <TASK_ID> --message "Use Taq polymerase" --stream

# Wait for response (returns message object)
$CLI --compact tasks send <TASK_ID> --message "Use Taq polymerase" --wait

# Fire-and-forget (returns immediately, check messages later)
$CLI --compact tasks send <TASK_ID> --message "Use Taq polymerase and set annealing to 58C"

# Reference uploaded files
$CLI --compact tasks send <TASK_ID> --message "Optimize based on this template" --file-refs "<FILE_ID_1>,<FILE_ID_2>" --stream
```

| Flag | Required | Notes |
|------|----------|-------|
| `--message` | Yes | Message content (`-` reads it from stdin) |
| `--file-refs` | No | Comma-separated file UUIDs to attach as context |
| `--stream` | No | Stream agent response in real-time via SSE |
| `--wait` | No | Poll for agent response |
| `--timeout` | No | Seconds to wait with `--stream` or `--wait` (10-3600, default 1800) |

### Run One Prompt End to End

`elnora run` is for CI, automation and one-shot work: it creates a task, uploads the files, sends the prompt, waits for the reply and downloads the results.

```bash
elnora run "Analyze data.csv and write a summary as PDF" --attach ./data.csv --download-outputs ./out
cat prompt.md | elnora run - --workdir ./inputs --json
elnora run "Now add a volcano plot" --task <TASK_ID> --download-outputs ./out
```

| Flag | Notes |
|------|-------|
| `--prompt-file <path>` | Read the prompt from a file instead of the argument or stdin |
| `--title <title>` | Task title, at most 100 characters |
| `--task <taskId>` | Continue this task instead of creating a new one |
| `--attach <path>` | Attach a local file. Repeat it for more files |
| `--workdir <dir>` | Attach the files in a directory and its subdirectories. Hidden files, links, empty files, blocked types such as `.exe` and names that look like a secret stay out. stderr lists them, except hidden files and symbolic links. Files with the same name get their folder in the name: `plate1_data.csv` |
| `--folder <folderId>` | Knowledge Base folder for the attached files |
| `--timeout <seconds>` | 10 to 86400, default 1800 |
| `--no-stream` | Poll instead of streaming |
| `--download-outputs <dir>` | Save the files the agent made or changed. The key needs `files:read`. A file with an unsafe name or over 100 MB is not saved and counts as a failed download |
| `--trace-out <path>` | Write a JSON record of the run (models, usage, files, exit code). The exit code is not 0 when the record cannot be written or the models are unknown |

With `--json` it prints one object at the end: `taskId`, `status`, `partial`, `stopReason`, `content`, `uploadedFiles`, `downloadedOutputs`, `failedDownloads`, `usage`. A download that failed is in `failedDownloads`, and the exit code is then not 0. The exit codes are under "How the Run Ended".

### Generate a Protocol in One Call

```bash
$CLI --compact protocols generate --description "PCR protocol for BRCA1 exon 11 with Q5 polymerase"
```

Creates a task and sends the description as its first message. Returns `taskId` at once, not the protocol: read it later with `tasks messages`. To wait for it, use `tasks create --stream` instead.

### Get Messages

```bash
$CLI --compact tasks messages <TASK_ID>
$CLI --compact tasks messages <TASK_ID> --limit 10
$CLI --compact tasks messages <TASK_ID> --cursor <CURSOR>
```

Response — messages ordered by `sequence`, with `role` (user/assistant):

```json
{"items":[{"id":"<UUID>","role":"user","content":"...","sequence":1,"createdAt":"..."},{"id":"<UUID>","role":"assistant","content":"...","metadata":{"status":"completed"},"sequence":2,"createdAt":"..."}],"nextCursor":null,"hasMore":false}
```

Cursor-based pagination: if `hasMore` is true, pass `nextCursor` as `--cursor`. Default limit is 50 (max 100).

### Update Task

```bash
$CLI --compact tasks update <TASK_ID> --title "Updated title"
$CLI --compact tasks update <TASK_ID> --status completed
```

Must provide at least one of `--title` or `--status`. `--status` is `active`, `completed` or `archived`. `archived` stops the run.

### Archive / Unarchive Task

```bash
$CLI --compact tasks archive <TASK_ID>
# -> {"archived":true,"taskId":"<UUID>"}
$CLI --compact tasks unarchive <TASK_ID>
# -> {"unarchived":true,"taskId":"<UUID>"}
```

Archive is destructive-ish (hides the task and stops its run) — confirm with user. Archived tasks are found with `tasks list --status archived` and restored with `tasks unarchive`.

### Task Attachments

These are a task's older attachments. Its current input and output files are in `tasks get`, field `fileReferences`.

```bash
$CLI --compact tasks attachments <TASK_ID>                        # list older attachments
$CLI tasks attachment-content <TASK_ID> <ATTACHMENT_ID>            # print one attachment
$CLI --compact tasks attachment-content <TASK_ID> <ATTACHMENT_ID> --output-file ./data.xlsx  # save it
$CLI --compact tasks delete-attachment <TASK_ID> <ATTACHMENT_ID>   # remove it (confirm with user)
```

`attachment-content` writes the file itself to stdout. Leave out `--compact` for that: `--compact` and `--json` give a JSON object with the content and its `sha256`. A binary file is not printed on a terminal; save it with `--output-file`.

### Inspect or Stop a Run

```bash
$CLI --compact tasks cancel <TASK_ID>              # stop the agent's run
$CLI --compact tasks agents <TASK_ID>              # helpers inside the task
$CLI --compact tasks stop-agents <TASK_ID>         # stop all helpers, or one with --agent-id
$CLI --compact tasks jobs <TASK_ID>                # background compute and GPU jobs
$CLI --compact tasks cancel-jobs <TASK_ID>         # cancel all jobs, or one with --job-id
$CLI --compact tasks run-limits <TASK_ID>          # limits, budget left, plans for large jobs
$CLI --compact tasks usage <TASK_ID>               # tokens, models and credits
$CLI --compact tasks model-calls <TASK_ID> --used  # which models answered
$CLI --compact tasks work-record <TASK_ID>         # tool calls, steps, files and helpers
```

Without `--agent-id` or `--job-id`, `stop-agents` and `cancel-jobs` stop everything in the task — confirm with user.

## MCP Tool Names

All commands are auto-registered as MCP tools with the `elnora_` prefix:

| CLI command | MCP tool name |
|-------------|---------------|
| `tasks list` | `elnora_tasks_list` |
| `tasks get` | `elnora_tasks_get` |
| `tasks create` | `elnora_tasks_create` |
| `tasks send` | `elnora_tasks_send` |
| `tasks messages` | `elnora_tasks_messages` |
| `tasks update` | `elnora_tasks_update` |
| `tasks archive` | `elnora_tasks_archive` |
| `tasks unarchive` | `elnora_tasks_unarchive` |
| `tasks attachments` | `elnora_tasks_attachments` |
| `tasks attachment-content` | `elnora_tasks_attachmentContent` |
| `tasks delete-attachment` | `elnora_tasks_deleteAttachment` |
| `tasks cancel` | `elnora_tasks_cancel` |
| `tasks agents` | `elnora_tasks_agents` |
| `tasks stop-agents` | `elnora_tasks_stopAgents` |
| `tasks jobs` | `elnora_tasks_jobs` |
| `tasks cancel-jobs` | `elnora_tasks_cancelJobs` |
| `tasks run-limits` | `elnora_tasks_runLimits` |
| `tasks usage` | `elnora_tasks_usage` |
| `tasks model-calls` | `elnora_tasks_modelCalls` |
| `tasks work-record` | `elnora_tasks_workRecord` |
| `protocols generate` | `elnora_protocols_generate` |
| `run` | _CLI only — works with local files_ |

MCP tools accept the same parameters as CLI flags (camelCase). The hosted server has no `wait` or `stream`: poll as described under "MCP mode". Only the CLI's own server (`elnora mcp serve`) takes `wait: true` or `stream: true`.

## Agent Recipes

**Typical workflow (create task → stream response):**

```bash
TASK=$($CLI --compact tasks create --title "PCR BRCA1" | jq -r '.id')
$CLI tasks send "$TASK" --message "Generate PCR protocol for BRCA1 exon 11" --stream
```

**Continue a conversation (reuse task ID):**

```bash
$CLI --compact tasks send "$TASK" --message "Add gel electrophoresis step" --stream
$CLI --compact tasks send "$TASK" --message "Reduce annealing temperature to 55C" --stream
```

**Read conversation history:**

```bash
$CLI --compact tasks messages <TASK_ID> | jq '.items[-1] | select(.role == "assistant") | .content'
```
