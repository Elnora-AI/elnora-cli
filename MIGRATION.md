# Migrating from Python CLI to TypeScript CLI

## What Changed

The Elnora CLI has been rewritten from Python to TypeScript for faster startup,
standalone binary distribution, and unified MCP server support.

## What Didn't Change

- **Same profile format** — `~/.elnora/profiles.toml` works without changes

## What to Check in Your Scripts

- **Commands** — some are gone, such as `projects`, and some have other flags. `elnora <group> --help` lists what there is.
- **Exit codes** — new ones are `7` (the agent waits for a person) and `124` (`--timeout` was reached). An unknown
  command or flag exits `2`, and a bulk command with a failed item no longer exits `0`.
- **JSON output** — piped output is still JSON, but some answers have other fields. Check the fields that you read.

## New Installation

### Remove Python CLI

```bash
pip uninstall elnora
# or
uv tool uninstall elnora
```

### Install TypeScript CLI (pick one)

```bash
curl -fsSL https://cli.elnora.ai/install.sh | bash          # macOS/Linux
irm https://cli.elnora.ai/install.ps1 | iex                  # Windows
npm install -g @elnora-ai/cli                                    # npm
brew install elnora-ai/cli/elnora                             # Homebrew
```

## New Features

- `elnora tasks send --stream` — real-time agent response streaming
- `elnora tasks send --wait` — wait for agent response (polling)
- `elnora doctor` — unified diagnostic
- `elnora whoami` — show current auth context
- `elnora open` — open platform in browser
- `elnora mcp serve` — built-in MCP server
- `elnora completion bash|zsh|fish` — shell completions

## Verify

```bash
elnora doctor
```
