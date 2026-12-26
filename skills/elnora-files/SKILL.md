---
name: elnora-files
description: >
  This skill should be used when the user asks to "list files", "read a file",
  "get file content", "view protocol output", "file versions", "version history",
  "download protocol", "upload file", "upload batch", "bulk upload", "create file",
  "archive file", "fork file", "promote file", "working copy", "commit working copy",
  "update file", "restore version", "share a file", "unshare a file", "file shares",
  "who can access a file", "move a file to a folder", "copy a file", "find a file by name",
  "restore an archived file", "edit a file", "supported file formats", "extraction status",
  or any task involving Elnora Platform file management.
  NOT for searching file contents across files — use elnora-search for that.
---

# Elnora Files

Browse, read, create, upload, version, and manage files on the Elnora AI Platform.

## Tool Access

Elnora is available via two methods. Use whichever is configured.

**Option A — CLI via Bash (preferred)**

Run commands via your Bash/Shell tool as `elnora <group> <action> ...`. Verify with `elnora --version`. CLI uses ~5× fewer tokens than MCP.

**Option B — MCP tools (when CLI isn't installed)**

Look for tools prefixed `mcp__elnora__` in your available tools. Call them with structured parameters (camelCase — e.g. `fileId`, not `file-id`). See the "MCP Tool Names" table below for the mapping.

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

## Commands

### List Files

```bash
$CLI --compact files list
$CLI --compact --fields "id,name" files list
```

| Flag | Default | Notes |
|------|---------|-------|
| `--q` | — | Only files whose name contains this text |
| `--folder-id` | — | Only files placed directly in this folder |
| `--page` | 1 | Page number |
| `--page-size` | 50 | Results per page (max 200) |

Response: `{"items":[...],"page":1,"pageSize":50,"totalCount":N,"truncated":false}`. The last page of a longer list has a `hint` instead of `totalCount`.

`files list` reaches at most 200 files. With `"truncated":true` more files match than it can show: narrow it with `--q` or `--folder-id`, or use `folders files <FOLDER_ID>`, which pages through all files of one folder.

### Find a File by Name

```bash
$CLI --compact files search --q "gel" --limit 30
$CLI --compact files search-attachments --q "gel"      # older task attachments
```

### Supported Formats

```bash
$CLI --compact files formats
```

Lists the file formats that Elnora accepts, their MIME types and the blocked file types.

### Get File Metadata

```bash
$CLI --compact files get <FILE_ID>
```

Returns metadata (name, type, size, timestamps) without actual content.

### Get File Content

```bash
$CLI files content <FILE_ID>
```

Returns raw file content to stdout. Pipe to save:

```bash
$CLI files content <FILE_ID> > protocol.md
$CLI files content <FILE_ID> --output-file protocol.md    # also prints the size and sha256
```

Note: `--compact`, `--json`, `--output` or `--fields` wraps output in JSON, with `contentType`, `sizeBytes`, `sha256`, `encoding` and `content`. Omit them for the raw file.

A binary file (PDF, DOCX, XLSX, image) is not printed on a terminal. Save it with `--output-file` or a pipe.

### Download File

```bash
$CLI files download <FILE_ID> --output-file ./report.pdf
$CLI files download <FILE_ID> > report.pdf
```

Writes the file byte for byte, for any format. The output rules are the same as for `files content`. With JSON output, `--encoding utf8` or `--encoding base64` sets how `content` is encoded.

### Get Version History

```bash
$CLI --compact files versions <FILE_ID>
```

### Get Version Content

```bash
$CLI files version-content <FILE_ID> <VERSION_ID>
```

Both `<FILE_ID>` and `<VERSION_ID>` are positional. Returns raw content, with the same output rules as `files content`.

### Create Version

```bash
$CLI --compact files create-version <FILE_ID>
$CLI --compact files create-version <FILE_ID> --content "Updated protocol text"
$CLI --compact files create-version <FILE_ID> --content - < protocol.md
```

### Edit Part of a File

```bash
$CLI --compact files edit <FILE_ID> <BASE_VERSION_ID> --ops '[{"kind":"text.replace","from":0,"to":3,"expect":"abc","insert":"xyz"}]'
$CLI --compact files office-text <FILE_ID>              # editable text of a DOCX or PPTX
```

`<BASE_VERSION_ID>` is the version your positions refer to (from `files versions`). `expect` is the text that is there now.

### Restore Version

```bash
$CLI --compact files restore-version <FILE_ID> <VERSION_ID>
```

Both positional. Destructive — confirm with user first.

### Create File

```bash
$CLI --compact files create --name "protocol.md" --type Document
$CLI --compact files create --name "pcr.md" --type Protocol --folder <FOLDER_ID>
```

| Flag | Required | Notes |
|------|----------|-------|
| `--name` | Yes | File name |
| `--type` | No | `Document` (default), `Protocol` or `Upload` |
| `--folder` | No | Folder UUID |
| `--content` | No | Text of the file. `-` reads it from stdin. Without it the file is empty |
| `--content-type` | No | MIME type (detected from the filename if omitted) |
| `--description` | No | Description |
| `--tags` | No | Comma-separated tags |

### Upload File

```bash
$CLI --compact files upload --file-path /path/to/file.md --folder-id <FOLDER_ID>
$CLI --compact files upload --file-path /path/to/data.csv --file-name "renamed.csv" --content-type "text/csv"
```

Three-step process (handled automatically): presigned URL, upload, confirm. Returns `fileId`, `versionId` and `sha256`.

| Flag | Required | Notes |
|------|----------|-------|
| `--file-path` | Yes | Local file path (max 100 MB) |
| `--file-name` | No | Override filename |
| `--content-type` | No | MIME type (detected from the filename if omitted) |
| `--folder-id` | No | Folder UUID |
| `--task-id` | No | Task UUID to attach the file to |

### Upload Text Without a Local File

```bash
$CLI --compact files upload-content --file-name "notes.md" --content "# Notes" --folder-id <FOLDER_ID>
some-command | $CLI --compact files upload-content --file-name "log.txt" --content -
```

`--encoding base64` takes binary content and refuses anything that is not base64. This is the upload to use over MCP (`elnora_files_uploadContent`).

### Upload Batch

```bash
$CLI --compact files upload-batch --file-paths "a.pdf,b.docx,c.txt"
$CLI --compact files upload-batch --file-paths "file1.md,file2.md" --folder-id <FOLDER_ID>
```

Uploads up to 50 files. Returns per-file success/failure results. If a file failed, the exit code is not 0: read the results and upload only the failed files again.

| Flag | Required | Notes |
|------|----------|-------|
| `--file-paths` | Yes | Comma-separated local file paths |
| `--folder-id` | No | Folder UUID (applies to all files) |
| `--task-id` | No | Task UUID to attach all files to |
| `--concurrency` | No | Uploads at the same time (1-10, default 5) |

To upload a whole directory, use `bulk files-upload --dir` (see the `elnora-platform` skill).

### Confirm Upload

```bash
$CLI --compact files confirm-upload <FILE_ID> <VERSION_ID>
```

Only needed if `upload` was interrupted after the PUT step. Both positional.

### Text Extraction

```bash
$CLI --compact files extraction <FILE_ID>          # can the agent read the text of this file yet?
$CLI --compact files retry-extraction <FILE_ID>    # try again after a failure
```

### Update File

```bash
$CLI --compact files update <FILE_ID> --name "new-name.md"
$CLI --compact files update <FILE_ID> --folder <FOLDER_ID>
```

Must provide at least one of `--name`, `--description`, `--folder` or `--tags`. `--tags` replaces all tags.

### Archive / Restore File

```bash
$CLI --compact files archive <FILE_ID>
# -> {"archived":true,"fileId":"<UUID>"}
$CLI --compact files archived              # list archived files
$CLI --compact files restore <FILE_ID>     # bring one back
```

Archive is destructive — confirm with user before running.

### Promote File

```bash
$CLI --compact files promote <FILE_ID> --visibility organization
```

Makes the file visible to the whole organization. `--visibility` is required and `organization` is its only value.

### Fork File

```bash
$CLI --compact files fork <FILE_ID>
```

Makes your own copy of the file, next to the original if you may write there, else in your personal folder. To choose the folder, use `files copy`.

### Working Copy

```bash
$CLI --compact files working-copy <FILE_ID> <TASK_ID>
```

Makes a copy of the file for one task. Both positional. The response has `workingCopyFileId`.

### Commit Working Copy

```bash
$CLI --compact files commit <WORKING_COPY_FILE_ID>
```

Writes the working copy back to the original file as a new version.

### Search File Content

```bash
$CLI --compact files search-content --query "annealing temperature"
$CLI --compact files search-content --query "gel electrophoresis" --page-size 10
```

Full-text search inside file contents. Also available as `search file-content`.

| Flag | Required | Notes |
|------|----------|-------|
| `--query` | Yes | Search query string (no `-q` shorthand) |
| `--page` | No | Page number (default 1) |
| `--page-size` | No | Results per page (default 25, max 100) |

### Move / Copy File

```bash
$CLI --compact files move <FILE_ID> <PARENT_FOLDER_ID>
$CLI --compact files copy <FILE_ID> <DESTINATION_FOLDER_ID>
```

Move a file into a different Knowledge Base folder. Both `<FILE_ID>` and `<PARENT_FOLDER_ID>` are positional. You need write access on both the file's current folder and the destination.

### Share File

```bash
$CLI --compact files share <FILE_ID> --user-id <USER_ID>
$CLI --compact files share <FILE_ID> --user-id <USER_ID> --role viewer
$CLI --compact files share <FILE_ID> --org-wide
```

Grant access to a file. Provide **exactly one** recipient: `--user-id` (a specific member) or `--org-wide` (everyone in the organization).

| Flag/Arg | Required | Notes |
|----------|----------|-------|
| `<FILE_ID>` | Yes | Positional — file UUID |
| `--user-id` | * | Member's numeric user id. Find it with `orgs directory`. |
| `--org-wide` | * | Share with the whole organization |
| `--role` | No | `viewer`, `editor` (default), or `admin` |

\* Exactly one of `--user-id` / `--org-wide` is required.

### List / Revoke File Shares

```bash
$CLI --compact files shares <FILE_ID>              # list current shares (each has an "id" = ACE id)
$CLI --compact files unshare <FILE_ID> <ACE_ID>    # revoke one share
$CLI --compact files access <FILE_ID>              # who has access, inherited access included
```

### Run a Code File

```bash
$CLI --compact files run <FILE_ID> <TASK_ID> --language Python
```

Runs a Python, R or Shell file in the task's sandbox. Uses credits. `--language` is `Python`, `R` or `Shell`.

## MCP Tool Names

| CLI command | MCP tool name |
|-------------|---------------|
| `files list` | `elnora_files_list` |
| `files get` | `elnora_files_get` |
| `files content` | `elnora_files_content` |
| `files download` | `elnora_files_download` |
| `files versions` | `elnora_files_versions` |
| `files version-content` | `elnora_files_versionContent` |
| `files create-version` | `elnora_files_createVersion` |
| `files edit` | `elnora_files_edit` |
| `files office-text` | `elnora_files_officeText` |
| `files restore` | `elnora_files_restore` |
| `files restore-version` | `elnora_files_restoreVersion` |
| `files archived` | `elnora_files_archived` |
| `files create` | `elnora_files_create` |
| `files upload` | `elnora_files_upload` (only starts the upload and returns `uploadUrl`; use `elnora_files_uploadContent` for a one-step upload) |
| `files upload-content` | `elnora_files_uploadContent` |
| `files upload-batch` | `elnora_files_uploadBatch` (only starts the uploads) |
| `files confirm-upload` | `elnora_files_confirmUpload` |
| `files update` | `elnora_files_update` |
| `files archive` | `elnora_files_archive` |
| `files promote` | `elnora_files_promote` |
| `files fork` | `elnora_files_fork` |
| `files working-copy` | `elnora_files_workingCopy` |
| `files commit` | `elnora_files_commit` |
| `files search-content` | `elnora_files_searchContent` |
| `files search` | `elnora_files_search` |
| `files search-attachments` | `elnora_files_searchAttachments` |
| `files formats` | `elnora_files_formats` |
| `files extraction` | `elnora_files_extraction` |
| `files retry-extraction` | `elnora_files_retryExtraction` |
| `files run` | `elnora_files_run` |
| `files move` | `elnora_files_move` |
| `files copy` | `elnora_files_copy` |
| `files share` | `elnora_files_share` |
| `files unshare` | `elnora_files_unshare` |
| `files shares` | `elnora_files_shares` |
| `files access` | `elnora_files_access` |

## Agent Recipes

**Find a protocol and read it:**

```bash
$CLI --compact --fields "id,name" files list --q "PCR"
$CLI files content <FILE_ID>
```

**Upload a file and reference it in a task:**

```bash
$CLI --compact files upload --file-path /path/to/protocol.md
# Use the returned fileId:
$CLI --compact tasks send <TASK_ID> --message "Optimize this protocol" --file-refs "<FILE_ID>" --wait
```

**Edit-in-place (working copy):**

```bash
WC=$($CLI --compact files working-copy <FILE_ID> <TASK_ID> | jq -r '.workingCopyFileId')
$CLI --compact files create-version "$WC" --content - < edited.md
$CLI --compact files commit "$WC"
```
