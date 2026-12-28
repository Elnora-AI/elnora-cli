---
name: elnora-orgs
description: >
  This skill should be used when the user asks to "list organizations", "rename org",
  "org members", "billing", "invite member", "list invitations",
  "get invitation info", "organization library",
  "shared library", "library files", "library folders", "set default org",
  "search members", "member directory",
  "find a member", "look up a user id to share with", "auto-tidy", "set auto-tidy",
  "single sign-on", "SSO status", "export organization data", "org export", "compliance export",
  or any task involving Elnora Platform organization management, compliance exports and shared library resources.
---

# Elnora Organizations & Library

Read organizations, members, billing, invitations and single sign-on status, export an organization's data, and manage the shared organization library.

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

### Update Organization

```bash
$CLI --compact orgs update <ORG_ID> --name "New Name"
```

`--name` is required. It is the only thing this command changes.

### List Members (Read-Only)

```bash
$CLI --compact orgs members <ORG_ID>
```

### Invite, Remove or Change Members

These need a person who is signed in to the web app. No CLI command or MCP tool does them. Send the user (Owner or Admin) to Organization settings > Members. There is also no command that creates or deletes an organization.

### Get Billing

```bash
$CLI --compact orgs billing <ORG_ID>
```

### List Org Files (Admin Compliance View)

```bash
$CLI --compact orgs files <ORG_ID>
$CLI --compact orgs files <ORG_ID> --page 2 --page-size 50
```

`<ORG_ID>` is positional (`orgId`). Lists all files in the organization. Owner or Admin.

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

### Single Sign-On Status (Read-Only)

```bash
$CLI --compact orgs sso <ORG_ID>
```

### Export Organization Data

```bash
$CLI --compact orgs export-request <ORG_ID> --reason "Yearly audit"
$CLI --compact orgs export-status <ORG_ID> <JOB_ID>
$CLI --compact orgs export-download <ORG_ID> <JOB_ID> --output-file ./export.zip
```

The key needs the `orgs:export` scope. Request the export, check its status until it is ready, then download it. The archive holds the organization's data — confirm with user first.

## Invitation Commands

These only read. Inviting people and resending, cancelling or accepting an invitation needs a person who is signed in to the web app.

### List Invitations

```bash
$CLI --compact orgs invitations <ORG_ID>
```

Returns all unaccepted invitations, both **pending** and **expired**. Use the
`isExpired` field on each item to distinguish them. Accepted invitations are
excluded (they're members now).

### Get Invitation Info (by token)

```bash
$CLI --compact orgs invitation-info --token <TOKEN>
```

`--token` is a flag (not positional — `token` doesn't end in "Id"). The token is in the invitation link; `--compact` output of `orgs invitations` hides it like any other credential.

## Organization Library Commands

The organization library holds shared files and folders accessible to all org members. `<ORG_ID>` is positional in every library command. Creating, renaming and deleting folders needs an Owner or Admin.

### List Library Files

```bash
$CLI --compact library files <ORG_ID>
$CLI --compact library files <ORG_ID> --page 2 --page-size 50
```

### List Library Folders

```bash
$CLI --compact library folders <ORG_ID>
```

### Create Library Folder

```bash
$CLI --compact library create-folder <ORG_ID> --name "Shared Protocols"
$CLI --compact library create-folder <ORG_ID> --name "Sub Folder" --parent <PARENT_FOLDER_ID>
```

### Rename Library Folder

```bash
$CLI --compact library rename-folder <ORG_ID> <FOLDER_ID> --name "New Name"
```

`<ORG_ID>` and `<FOLDER_ID>` are positional. `--name` is a flag.

### Delete Library Folder

```bash
$CLI --compact library delete-folder <ORG_ID> <FOLDER_ID>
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
| `orgs sso` | `elnora_orgs_sso` |
| `orgs export-request` | `elnora_orgs_export` with `action: "request"` |
| `orgs export-status` | `elnora_orgs_export` with `action: "status"` |
| `orgs export-download` | `elnora_orgs_export` with `action: "download"` |
| `orgs invitations` | `elnora_orgs_invitations` |
| `orgs invitation-info` | `elnora_orgs_invitationInfo` |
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

**Find a member to share a file with:**

```bash
$CLI --compact orgs directory "$ORG" --query "ada"
# Several people can match: check the name and email with the user, then:
$CLI --compact files share <FILE_ID> --user-id <USER_ID> --role viewer
```

**Request an export and check whether it is ready:**

```bash
JOB=$($CLI --compact orgs export-request "$ORG" --reason "Quarterly audit" | jq -r '.id // .jobId')
$CLI --compact orgs export-status "$ORG" "$JOB"
```

**Browse shared library:**

```bash
$CLI --compact library folders <ORG_ID>
$CLI --compact library files <ORG_ID>
```
