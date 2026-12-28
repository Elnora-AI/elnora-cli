---
name: elnora-folders
description: >
  This skill should be used when the user asks to "browse the knowledge base",
  "list KB folders", "show my folders", "open a folder", "create folder",
  "list folders", "rename folder", "move folder", "delete folder", "share a folder",
  "unshare a folder", "folder permissions", "who can access a folder", "organize files
  into folders", "folder tree", "copy a folder", "archive a folder", "restore a folder", or any task involving Elnora Platform folder management.
---

# Elnora Folders

Browse and manage folders in Elnora. The **Knowledge Base** is a workspace-wide tree of
folders with per-folder sharing.

## Browse the Knowledge Base

Start at the roots and walk the tree — you need a folder ID from here before you can
list its children or files.

```bash
$CLI --compact folders roots                 # top-level KB folders (Knowledge Base, memory, tasks, uploads, …)
$CLI --compact folders children <FOLDER_ID>  # child folders of a folder
$CLI --compact folders get <FOLDER_ID>       # folder details + breadcrumb path to root
$CLI --compact folders files <FOLDER_ID>     # files placed directly in a folder (paged: --page / --page-size)
$CLI --compact folders tree --root-folder-id <FOLDER_ID> --max-depth 3  # several levels at once
$CLI --compact folders file-count <FOLDER_ID>  # files in a folder and its sub-folders
```

`folders roots` takes no arguments (the org comes from your token). The others take a
positional `<FOLDER_ID>` (`folderId`). `folders tree` takes flags instead, starts at the roots
without `--root-folder-id`, and shows up to 200 folders and 6 levels. `"truncated":true` means
that there are more: start it from a deeper folder.

## Tool Access

Elnora is available via two methods. Use whichever is configured.

**Option A — CLI via Bash (preferred)**

Run commands via your Bash/Shell tool as `elnora <group> <action> ...`. Verify with `elnora --version`. CLI uses ~5× fewer tokens than MCP.

**Option B — MCP tools (when CLI isn't installed)**

Look for tools prefixed `mcp__elnora__` in your available tools. Call them with structured parameters (camelCase — e.g. `folderId`, not `folder-id`). See the "MCP Tool Names" table below for the mapping.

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

### Create Folder

```bash
$CLI --compact folders create --name "Experiments" --parent-id <PARENT_FOLDER_ID>
```

| Flag/Arg | Required | Notes |
|----------|----------|-------|
| `--name` | Yes | Folder name (max 100 characters) |
| `--parent-id` | Yes | Parent folder UUID. Get it from `folders roots`: you cannot create a folder at the top level |

### Rename Folder

```bash
$CLI --compact folders rename <FOLDER_ID> --name "New Name"
```

### Move Folder

```bash
$CLI --compact folders move <FOLDER_ID> <NEW_PARENT_ID>
$CLI --compact folders move <FOLDER_ID> root
```

Both `<FOLDER_ID>` and `<NEW_PARENT_ID>` are positional (`folderId` and `parentId`). Use `root` to move to the top level.

### Copy Folder

```bash
$CLI --compact folders copy <FOLDER_ID> <DESTINATION_FOLDER_ID>
```

### Archive / Restore Folder

```bash
$CLI --compact folders archive <FOLDER_ID>   # `folders delete` does the same
$CLI --compact folders archived              # list archived folders
$CLI --compact folders restore <FOLDER_ID>   # bring one back
```

Archive is destructive — confirm with user before running.

### Share a Folder

```bash
$CLI --compact folders share <FOLDER_ID> --user-id <USER_ID>
$CLI --compact folders share <FOLDER_ID> --org-wide --role viewer
```

Grant access to a folder (sub-folders and files inherit it). Provide **exactly one** recipient: `--user-id` (a specific member — find the id with `orgs directory`) or `--org-wide`. `--role` is `viewer`, `editor` (default), or `admin`.

### List / Revoke Folder Shares

```bash
$CLI --compact folders shares <FOLDER_ID>            # list current shares (each has an "id" = ACE id)
$CLI --compact folders unshare <FOLDER_ID> <ACE_ID>  # revoke one share
$CLI --compact folders access <FOLDER_ID>            # who has access, inherited access included
$CLI --compact folders break-inheritance <FOLDER_ID> # stop inheriting access from the parent folder
```

`break-inheritance` changes who can open the folder — confirm with user before running.

### Upload into a Folder

Use `files upload --file-path <PATH> --folder-id <FOLDER_ID>` (see the `elnora-files` skill). `folders upload` only starts an upload and returns an upload address.

## MCP Tool Names

| CLI command | MCP tool name |
|-------------|---------------|
| `folders roots` | `elnora_folders_roots` |
| `folders children` | `elnora_folders_children` |
| `folders get` | `elnora_folders_get` |
| `folders files` | `elnora_folders_files` |
| `folders tree` | `elnora_folders_tree` |
| `folders file-count` | `elnora_folders_fileCount` |
| `folders create` | `elnora_folders_create` |
| `folders rename` | `elnora_folders_rename` |
| `folders move` | `elnora_folders_move` |
| `folders copy` | `elnora_folders_copy` |
| `folders delete` | `elnora_folders_delete` |
| `folders archive` | `elnora_folders_archive` |
| `folders archived` | `elnora_folders_archived` |
| `folders restore` | `elnora_folders_restore` |
| `folders share` | `elnora_folders_share` |
| `folders unshare` | `elnora_folders_unshare` |
| `folders shares` | `elnora_folders_shares` |
| `folders access` | `elnora_folders_access` |
| `folders break-inheritance` | `elnora_folders_breakInheritance` |
| `folders upload` | `elnora_folders_upload` |

## Agent Recipes

**Set up a Knowledge Base folder structure:**

```bash
$CLI --compact folders roots                 # find the folder to create them in
$CLI --compact folders create --name "Protocols" --parent-id <FOLDER_ID>
$CLI --compact folders create --name "Data" --parent-id <FOLDER_ID>
$CLI --compact folders create --name "Reports" --parent-id <FOLDER_ID>
```

**Move a file into a folder:**

```bash
$CLI --compact folders roots                 # find the folder to move into
$CLI --compact folders children <FOLDER_ID>
$CLI --compact files move <FILE_ID> <FOLDER_ID>
```
