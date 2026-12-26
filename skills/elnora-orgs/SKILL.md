---
name: elnora-orgs
description: >
  This skill should be used when the user asks to "list organizations",
  "org members", "billing", "list invitations", "get invitation info",
  "organization library", "shared library", "library files", "library folders",
  "set default org", "search members", "member directory", "find a member",
  "look up a user id to share with", "auto-tidy", "set auto-tidy",
  "SSO status", "org export", "compliance export",
  or any task involving Elnora Platform organization inspection, settings, compliance exports, and shared library resources.
---

# Elnora Organizations & Library

Inspect organizations, members, billing status, pending invitations, SSO status, compliance exports, org settings, and the shared organization library.

> **Interactive-only mutations:** Creating or deleting organizations, inviting/removing members, changing member roles, and cancelling/resending/accepting invitations require an interactive browser session at `platform.elnora.ai` and are not exposed via CLI or MCP.

## Tool Access

Elnora is available via two methods. Use whichever is configured.

**Option A — CLI via Bash (preferred)**

Run commands via your Bash/Shell tool as `elnora <group> <action> ...`. Verify with `elnora --version`. CLI uses ~5× fewer tokens than MCP.

**Option B — MCP tools (when CLI isn't installed)**

Look for tools prefixed `mcp__elnora__` in your available tools. Call them with structured parameters (camelCase — e.g. `orgId`, not `org-id`). See the "MCP Tool Names" table below for the mapping.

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

## Organization Commands

### List Organizations

```bash
$CLI --compact orgs list
```

### Get Organization

```bash
$CLI --compact orgs get <ORG_ID>
```

### Update Organization Settings

```bash
$CLI --compact orgs update <ORG_ID> --name "New Name"
$CLI --compact orgs update <ORG_ID> --description "Updated description"
```

Updates the organization's display name or description. Must provide at least one of `--name` or `--description`.

### List Members (Read-Only)

```bash
$CLI --compact orgs members <ORG_ID>
```

### Get Billing Status (Read-Only)

```bash
$CLI --compact orgs billing <ORG_ID>
```

### List Org Files (Admin Compliance View)

```bash
$CLI --compact orgs files <ORG_ID>
$CLI --compact orgs files <ORG_ID> --page 2 --page-size 50
```

`<ORG_ID>` is positional (`orgId`). Lists all files across the organization.

### Search Member Directory

```bash
$CLI --compact orgs directory <ORG_ID> --query "ada"
```

Look up fellow organization members by name or email substring — this is how you find the numeric `userId` needed by `files share` / `folders share`. `<ORG_ID>` is positional; `--query` (or alias `--q`) needs at least 2 characters. Any member can use it.

### Set Default Organization

```bash
$CLI --compact orgs set-default <ORG_ID>
```

### Set Knowledge Base Auto-Tidy

```bash
$CLI --compact orgs set-autotidy <ORG_ID> --enabled   # turn on
$CLI --compact orgs set-autotidy <ORG_ID>             # turn off (omit --enabled)
```

Toggles KB auto-tidy for the org. When on, the agent proposes folder/file tidy-ups that land in the review queue (see the `elnora-review` skill).

### Inspect SSO Configuration Status (Read-Only)

```bash
$CLI --compact orgs sso <ORG_ID>
```

Reads SSO configuration status for the organization. SSO mutations require an interactive browser session.

## Compliance Data Export Commands

Requires the `orgs:export` scope.

### Request Compliance Export

```bash
$CLI --compact orgs export-request <ORG_ID> --reason "Annual compliance archive"
```

### Check Export Job Status

```bash
$CLI --compact orgs export-status <ORG_ID> <JOB_ID>
```

### Download Completed Export Archive

```bash
$CLI --compact orgs export-download <ORG_ID> <JOB_ID> --output-file ./org-export.zip
```

## Invitation Read Commands

Inviting members and resending, cancelling, or accepting invitations are browser-only actions at `platform.elnora.ai`. The CLI and MCP expose read-only inspection:

### List Invitations

```bash
$CLI --compact orgs invitations <ORG_ID>
```

Returns all unaccepted invitations, both **pending** and **expired**. Use the `isExpired` field on each item to distinguish them. Accepted invitations are excluded (they're members now).

### Get Invitation Info (by token)

```bash
$CLI --compact orgs invitation-info --token <TOKEN>
```

`--token` is a flag (not positional — `token` doesn't end in "Id").

## Organization Library Commands

The organization library holds shared files and folders accessible to all org members.

### List Library Files

```bash
$CLI --compact library files --org <ORG_ID>
$CLI --compact library files --org <ORG_ID> --page 2 --page-size 50
```

`--org` is a flag (`org` doesn't end in "Id").

### List Library Folders

```bash
$CLI --compact library folders --org <ORG_ID>
```

### Create Library Folder

```bash
$CLI --compact library create-folder --org <ORG_ID> --name "Shared Protocols"
$CLI --compact library create-folder --org <ORG_ID> --name "Sub Folder" --parent <PARENT_FOLDER_ID>
```

### Rename Library Folder

```bash
$CLI --compact library rename-folder --org <ORG_ID> <FOLDER_ID> --name "New Name"
```

`<FOLDER_ID>` is positional (`folderId`). `--org` and `--name` are flags.

### Delete Library Folder

```bash
$CLI --compact library delete-folder --org <ORG_ID> <FOLDER_ID>
# -> {"deleted":true,"folderId":"..."}
```

Destructive — confirm with user first.

## MCP Tool Names

| CLI command | MCP tool name |
|-------------|---------------|
| `orgs list` | `elnora_orgs_list` |
| `orgs get` | `elnora_orgs_get` |
| `orgs update` | `elnora_orgs_update` |
| `orgs members` | `elnora_orgs_members` |
| `orgs billing` | `elnora_orgs_billing` |
| `orgs files` | `elnora_orgs_files` |
| `orgs directory` | `elnora_orgs_directory` |
| `orgs set-autotidy` | `elnora_orgs_setAutotidy` |
| `orgs set-default` | `elnora_orgs_setDefault` |
| `orgs invitations` | `elnora_orgs_invitations` |
| `orgs invitation-info` | `elnora_orgs_invitationInfo` |
| `orgs sso` | `elnora_orgs_sso` |
| `orgs export-request` | `elnora_orgs_export` (`action: "request"`) |
| `orgs export-status` | `elnora_orgs_export` (`action: "status"`) |
| `orgs export-download` | `elnora_orgs_export` (`action: "download"`) |
| `library files` | `elnora_library_files` |
| `library folders` | `elnora_library_folders` |
| `library create-folder` | `elnora_library_createFolder` |
| `library rename-folder` | `elnora_library_renameFolder` |
| `library delete-folder` | `elnora_library_deleteFolder` |

## Agent Recipes

**Get org ID, then check billing status:**

```bash
ORG=$($CLI --compact orgs list | jq -r 'if type == "array" then .[0].id else .items[0].id end')
$CLI --compact orgs billing "$ORG"
```

**Find a colleague's numeric user ID before sharing a file:**

```bash
$CLI --compact orgs directory <ORG_ID> --query "ada"
```

**Request and poll a compliance export:**

```bash
JOB=$($CLI --compact orgs export-request <ORG_ID> --reason "Quarterly audit" | jq -r '.id // .jobId')
$CLI --compact orgs export-status <ORG_ID> "$JOB"
```

**Browse shared library:**

```bash
$CLI --compact library folders --org <ORG_ID>
$CLI --compact library files --org <ORG_ID>
```
