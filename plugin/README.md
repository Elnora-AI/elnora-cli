# Elnora Plugin

Connect AI agents to the [Elnora AI Platform](https://elnora.ai) for bioprotocol generation, task management, and file workflows.

## What is Elnora?

Elnora is an AI-powered platform that helps researchers generate, optimize, and manage bioprotocols for wet-lab experiments. This plugin bundles an MCP server connection with Agent Skills that teach your AI agent how to use Elnora effectively.

## MCP Server

**Endpoint**: `https://mcp.elnora.ai/mcp`

### Authentication

- **OAuth 2.1** (recommended): Browser popup on first connection, automatic token refresh
- **API Key**: Create at [platform.elnora.ai](https://platform.elnora.ai) > Settings > API Keys, pass as Bearer token

## Capabilities

All tools are discoverable through your MCP client's tool listing or via the `elnora` CLI.

| Category | What you can do |
|----------|-----------------|
| Tasks | Create conversation threads, send messages, stream agent responses |
| Files | Upload, download, version, fork, and manage protocol files |
| Organizations | Org settings, billing, members, shared library |
| Folders | Organize files into nested folder structures |
| Routines, skills, sources, connections | Schedule work and give the agent knowledge and tools |
| Search | Full-text search across tasks, files, and all resources |
| Admin | API key list, audit logs |
| Usage and credits | See what tasks used and what is left |
| Account | Profile, agreements |
| Auth | Authentication, profiles, API key validation |
| Library | Organization library management |
| Feedback | Submit feedback |
| Other | Health, doctor, whoami, open, completion, update, MCP serve |

See the individual [skill files](skills/) for full tool reference with parameters and workflow recipes.

## Skills

| Skill | Description |
|-------|-------------|
| `elnora-platform` | Router — directs queries to the right sub-skill |
| `elnora-tasks` | Task management and protocol generation workflows |
| `elnora-files` | File browsing, versioning, upload, and download |
| `elnora-search` | Search for tasks and files |
| `elnora-orgs` | Organization management, billing, shared library |
| `elnora-folders` | Knowledge Base folder management |
| `elnora-review` | Approve or reject Knowledge Base auto-tidy proposals |
| `elnora-agent` | Scientific tools and literature lookups via the cloud agent |
| `elnora-admin` | Health checks, API keys, audit logs, account settings |

## Commands

| Command | Description |
|---------|-------------|
| `/elnora:protocol` | Quick protocol generation — describe what you need |

## Example Workflows

### Generate a protocol
> "Use Elnora to generate a HEK 293 cell maintenance protocol"

### Search and read files
> "Search my Elnora files for PCR protocols, then show me the latest one"

### Manage tasks
> "Show my active Elnora tasks and get the messages from the latest one"

## Support

- [GitHub Issues](https://github.com/Elnora-AI/elnora-cli/issues)
- [support@elnora.ai](mailto:support@elnora.ai)
- [security@elnora.ai](mailto:security@elnora.ai)
