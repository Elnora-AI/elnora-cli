---
name: elnora-admin
description: >
  This skill should be used when the user asks to "log in", "logout", "check auth",
  "create API key", "revoke API key", "list API keys", "check health", "submit feedback",
  "view audit log", "shell completions", "get account", "update account", "account details",
  "view agreements", "accept terms", "validate token", "elnora setup", "api key policy",
  "delete account", "list profiles", "show profiles", "whoami", "run diagnostics",
  "open platform",
  or any task involving Elnora Platform authentication, administration, or diagnostics.
---

# Elnora Admin & Diagnostics

Authentication, API keys, account settings, health checks, audit logs, feedback, and shell completions.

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

## Authentication

### Login

```bash
printf %s "$ELNORA_API_KEY" | $CLI --compact auth login --api-key-stdin
$CLI --compact auth login --api-key <KEY> --profile university
```

Prefer `--api-key-stdin`: a key given with `--api-key` stays in the shell history. Without either flag, `auth login` uses `ELNORA_API_KEY` from the environment, or asks for the key on a terminal. Keys must start with `elnora_live_` and be 20+ characters. Saves to `~/.elnora/profiles.toml`.

Response: `{"profile":"default","verified":true,"configPath":"/Users/<you>/.elnora/profiles.toml"}`

### Check Auth Status

```bash
$CLI --compact auth status
# -> {"profile":"default","authenticated":true,"organizationCount":N}
```

### Logout

```bash
$CLI --compact auth logout
$CLI --compact auth logout --all
```

Without `--all`, removes the current profile. With `--all`, removes all saved profiles from `profiles.toml`.

### List Profiles

```bash
$CLI --compact auth profiles
# -> {"profiles":[{"name":"default","apiKey":"elnora_live_...abcd"}]}
```

Shows all configured profiles with masked API keys.

### Validate Token

```bash
$CLI --compact auth validate
$CLI --compact auth validate --token <TOKEN>
```

Validates the current API key (or a specific token).

### Who Am I

```bash
$CLI whoami
$CLI --json whoami
```

Shows current profile, masked API key, user (with the numeric user ID), organization, your role, and the key's scopes.

## API Key Management

### List API Keys

```bash
$CLI --compact api-keys list
```

### Get API Key Policy

```bash
$CLI --compact api-keys get-policy
# -> {"policy":"all_members"}
```

Values: `all_members` or `admins_only`.

### Create or Revoke a Key, Change the Policy

These need a person who is signed in to the web app. No CLI command or MCP tool does them.

- Create or revoke a key: Settings > API Keys (`elnora open keys`). The key value is only shown once.
- Change who may create keys: Organization settings > API Keys (Owner or Admin).

## Account Management

### Get Account

```bash
$CLI --compact account get <USER_ID>
```

`<USER_ID>` is positional and numeric. `whoami` shows your own.

### Update Account

```bash
$CLI --compact account update <USER_ID> --first-name Jane --last-name Doe
```

Must provide at least one of `--first-name` or `--last-name`. You can only change your own account.

### List Agreements

```bash
$CLI --compact account agreements
```

### Accept Terms

```bash
$CLI --compact account accept-terms <DOCUMENT_VERSION_ID>
```

`<DOCUMENT_VERSION_ID>` is positional.

### Delete Account

Only the person can do this, in the web app under Settings > Profile. It is permanent.

## Health & Diagnostics

### Health Check

```bash
$CLI health check
```

Returns `{"status":"ok","timestamp":"..."}` on success. Exits 1 if unreachable (network error), and 3 if no API key is set up.

### Doctor

```bash
$CLI doctor
```

Runs 11 diagnostic checks across three sections: **CLI** (API reachability, authentication, version currency, config permissions, AI server reachability, PATH configured, other installs), **Claude Code** (plugin enabled, skills installed, plugin version match), and **MCP** (server reachable). Each check reports pass / fail / warn / skip; the summary line shows the tally.

### Open Platform

```bash
elnora open              # Opens platform (default)
elnora open docs         # Opens documentation
elnora open keys         # Opens API keys page
elnora open billing      # Opens billing page
elnora open usage        # Opens usage page
elnora open routines     # Opens routines
elnora open skills       # Opens saved skills and workflows
elnora open connections  # Opens connections
elnora open models       # Opens the organization's model settings
elnora open sources      # Opens knowledge sources
elnora open github       # Opens GitHub repo
```

## Audit Log

```bash
$CLI --compact audit list <ORG_ID>
$CLI --compact audit list <ORG_ID> --action "file.created" --user-id <USER_ID>
$CLI --compact audit list <ORG_ID> --page 2 --page-size 50
```

`<ORG_ID>` is positional. Optional filters: `--action`, `--user-id`.

## Feedback

```bash
$CLI --compact feedback submit --title "Batch export" --description "Add batch export" --type Feature
$CLI --compact feedback submit --title "Upload fails" --description "Steps to reproduce: ..."
```

Both `--title` (max 100 characters) and `--description` are required. `--type` is `Bug` (default) or `Feature`: a feature request needs `--type Feature`.

## Shell Completions

```bash
elnora completion bash >> ~/.bashrc
elnora completion zsh >> ~/.zshrc
elnora completion fish > ~/.config/fish/completions/elnora.fish
```

## MCP Tool Names

All commands in this skill are auto-registered as MCP tools. The mapping is `elnora <group> <action>` → `elnora_<group>_<action>` (camelCase preserved; only dots are replaced with underscores).

| CLI command | MCP tool name |
|-------------|---------------|
| `auth login` | _CLI only — writes to local `~/.elnora/profiles.toml`_ |
| `auth logout` | _CLI only — removes from local profile store_ |
| `auth status` | _CLI only — reports local profile state_ |
| `auth profiles` | _CLI only — reads local profile store_ |
| `auth validate` | _CLI only — uses local profile fallback_ |
| `api-keys list` | `elnora_api-keys_list` |
| `api-keys get-policy` | `elnora_api-keys_getPolicy` |
| `account get` | `elnora_account_get` |
| `account update` | `elnora_account_update` |
| `account agreements` | `elnora_account_agreements` |
| `account accept-terms` | `elnora_account_acceptTerms` |
| `audit list` | `elnora_audit_list` |
| `feedback submit` | `elnora_feedback_submit` |
| `health check` | `elnora_health_check` |

Note: `whoami`, `doctor`, `open`, `completion`, `update`, `setup`, and all `auth` sub-commands are CLI-only — no MCP equivalents. Auth commands manage local profile storage and interactive prompts, which don't translate to a remote MCP server.

## Agent Recipes

**Verify setup:**

```bash
$CLI health check && $CLI --compact auth status
```

**Rotate an API key:**

1. The user creates the new key in the web app (`elnora open keys`).
2. The user saves it where the old one was. If `ELNORA_API_KEY` is set, change it there: it is used instead of a saved profile, and `auth login` would save the old key again. Otherwise run `elnora auth login` in a terminal, which asks for the key.
3. Check the key that is in use now:

```bash
$CLI whoami        # shows the masked key
$CLI --compact auth validate
```

4. Only then, the user revokes the old key on the same page.
