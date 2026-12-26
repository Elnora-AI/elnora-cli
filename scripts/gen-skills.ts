/**
 * Deterministic Agent Skill generator for `elnora-plugins` (and any Agent Skills consumer).
 *
 * Introspects the ONE canonical Elnora Capability Registry (`buildRegistry()` +
 * `@elnora-ai/cli/registry`) and emits 18 crisp, < 500-line `elnora-<domain>/SKILL.md`
 * files covering every public CLI command and all 131 MCP tools (retiring `elnora-projects`).
 *
 * Usage:
 *   pnpm run skills:generate -- --out ../elnora-plugins/elnora/skills
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { buildRegistry } from "../src/core/build-registry.js";
import type { ElnoraCommand } from "../src/core/command.js";
import { buildMcpToolCatalog, type McpToolDescriptor } from "../src/registry/index.js";

const RETIRED_SKILLS = ["elnora-projects"] as const;
const DEPRECATED_PROJECT_PARAMS = new Set(["project", "projectId", "targetProject"]);
const MAX_SKILL_LINES = 500;
const MAX_NAME_LEN = 64;
const MAX_DESCRIPTION_LEN = 1024;
const NAME_RE = /^[a-z0-9-]+$/;
const STALE_PROJECT_FLAG_RE = /--(?:target-project|project-id|project)\b/;

interface DomainSkillConfig {
	name: string;
	title: string;
	description: string;
	summary: string;
	groups: readonly string[];
	triggers: string;
	extraNotes?: readonly string[];
	examples: readonly string[];
	includeWhoami?: boolean;
	includeRun?: boolean;
	includeBulkInlineUpload?: boolean;
}

const DOMAIN_SKILLS: readonly DomainSkillConfig[] = [
	{
		name: "elnora-tasks",
		title: "Elnora Tasks",
		description:
			'Use when creating or messaging Elnora agent tasks, generating protocols, streaming/polling agent responses, inspecting served-model provenance or work records, managing task attachments, or cancelling live runs and subagents ("create a task", "send a message", "generate a protocol", "task messages", "cancel task", "work record", "model calls", "elnora run").',
		summary:
			"Tasks are conversations with the Elnora AI Agent. Use `--stream` (SSE, recommended) or `--wait` (polling) on CLI, or poll `elnora_tasks_get` (`isRunning`) + `elnora_tasks_messages` over MCP.",
		groups: ["tasks", "protocols"],
		triggers: "task, protocol, send message, stream, provenance, work record, cancel, subagents, jobs, elnora run",
		includeRun: true,
		extraNotes: [
			"**Always show the full assistant response** back to the user without truncating or summarizing generated protocols or analyses.",
			'**Headless CI/benchmark runner:** `elnora run "<prompt>" --attach ./input.csv --download-outputs ./out --trace-out ./trace.json` runs upload -> create/send -> stream/poll -> download -> provenance trace in one command.',
			"**Conditional scopes:** `tasks create --message` also requires `messages:write`; `tasks get --include-messages` also requires `messages:read`; `tasks stop-agents` without `--agent` also requires `tasks:read` + `messages:read`.",
		],
		examples: [
			'elnora --compact tasks list --status active --fields "id,title,status"',
			'elnora --compact tasks create --title "PCR BRCA1" --message "Design a PCR protocol for BRCA1 exon 11" --stream',
			'elnora --compact tasks send <TASK_ID> --message "Use Q5 polymerase at 62C" --file-refs "<FILE_ID>" --stream',
			"elnora --compact tasks work-record <TASK_ID>",
			'elnora run "Analyze assay.csv and summarize QC" --attach ./assay.csv --download-outputs ./out --trace-out ./trace.json',
		],
	},
	{
		name: "elnora-files",
		title: "Elnora Files",
		description:
			'Use when listing, reading, uploading, downloading, editing, versioning, forking, copying, moving, sharing, searching, extracting, or executing workspace files across all 449 supported formats ("list files", "upload file", "download file", "file content", "file versions", "edit file", "office text", "share file", "file formats", "run script").',
		summary:
			"Manage workspace files across all 449 catalogued scientific, office, text, and binary formats (plus default-accept opaque binaries). Uploads enforce the hazard extension denylist and three-stage presigned confirmation.",
		groups: ["files"],
		triggers:
			"file, upload, download, content, version, edit, office-text, extraction, share, move, copy, formats, run",
		extraNotes: [
			"**Binary-safe transfers:** Use `elnora files download <FILE_ID> --output-file ./out.pdf` on CLI, or `elnora_files_download` (UTF-8 for text, base64 + SHA-256 for binary up to 5 MB inline) over MCP.",
			"**Single-step inline upload:** Use `files upload-content` / `elnora_files_uploadContent` for UTF-8 or base64 content without local filesystem access; use `files upload` on CLI for local files up to 100 MB.",
			"**Sandbox execution:** `files run` / `elnora_files_run` executes Python, R, or Shell files in a task sandbox and requires both `files:write` and `messages:write`.",
		],
		examples: [
			'elnora --compact --fields "id,name,contentType" files list --q "protocol"',
			"elnora --compact files formats",
			"elnora --compact files upload ./results.xlsx --folder <FOLDER_ID>",
			"elnora --compact files download <FILE_ID> --output-file ./results.xlsx",
			"elnora --compact files run <FILE_ID> --task <TASK_ID> --language Python",
		],
	},
	{
		name: "elnora-folders",
		title: "Elnora Folders",
		description:
			'Use when browsing, creating, renaming, moving, copying, archiving, restoring, sharing, auditing ACL inheritance/drift, or uploading into Knowledge Base folders ("list folders", "folder tree", "create folder", "share folder", "break inheritance", "sharing drift", "ensure KB folder").',
		summary:
			"Browse and manage Knowledge Base folders, folder trees, ACL sharing, inheritance narrowing, sharing-drift checks, and folder-targeted presigned uploads.",
		groups: ["folders"],
		triggers: "folder, KB folder, folder tree, roots, children, share folder, ACL, inheritance, sharing drift",
		extraNotes: [
			"**Tree walk:** `folders tree` / `elnora_folders_tree` walks the folder hierarchy up to `--max-depth` (1-6, default 3) in one bounded call.",
			"**ACL hygiene:** Inspect overrides with `folders contained-overrides`, cascade narrowing with `folders narrow-cascade`, and audit org-wide drift with `folders sharing-drift`.",
		],
		examples: [
			"elnora --compact folders roots",
			"elnora --compact folders tree --max-depth 3",
			'elnora --compact folders create --name "Assay Data" --parent-id <PARENT_UUID>',
			"elnora --compact folders share <FOLDER_ID> --org-wide --role viewer",
			"elnora --compact folders sharing-drift",
		],
	},
	{
		name: "elnora-search",
		title: "Elnora Search",
		description:
			'Use when searching across Elnora tasks, files, or full-text file content by keyword ("search tasks", "search files", "search everything", "full-text search", "find protocol").',
		summary:
			"Search across tasks (including task messages), filenames, and full-text file contents. For fast filename-only lookup across KB and task files, see also `files search`.",
		groups: ["search"],
		triggers: "search, find, query, full-text search, search tasks, search files",
		extraNotes: [
			"**Scope requirements:** `search tasks` requires `tasks:read` + `messages:read`; `search all` requires `tasks:read` + `files:read` + `messages:read`; `search files` and `search file-content` require `files:read`.",
		],
		examples: [
			'elnora --compact search all --query "CRISPR" --page-size 10',
			'elnora --compact search tasks --query "BRCA1"',
			'elnora --compact search file-content --query "annealing temperature"',
		],
	},
	{
		name: "elnora-orgs",
		title: "Elnora Organizations, Library & Audit",
		description:
			'Use when inspecting or updating organizations, members, directory, billing status, invitations, SSO status, compliance data exports, shared organization library folders/files, or the organization audit log ("organization", "org members", "org export", "SSO status", "shared library", "audit log", "auto-tidy").',
		summary:
			"Manage active organization settings, compliance exports (`elnora_orgs_export`), organization shared library, and read-only audit log inspection. Membership and invitation mutations remain browser-only.",
		groups: ["orgs", "library", "audit"],
		triggers: "organization, org, members, directory, billing, invitations, SSO, org export, library, audit log",
		extraNotes: [
			"**Compliance exports:** `orgs export-request`, `orgs export-status`, and `orgs export-download` consolidate into `elnora_orgs_export(action=...)` on MCP and require `orgs:export`.",
			"**Security boundary:** Membership/invitation writes, SSO configuration changes, and audit CSV exports require an interactive browser session.",
		],
		examples: [
			'elnora --compact --fields "id,name" orgs list',
			'elnora --compact orgs directory <ORG_ID> --query "alex"',
			'elnora --compact orgs export-request <ORG_ID> --reason "Quarterly compliance archive"',
			"elnora --compact library files <ORG_ID>",
			"elnora --compact audit list <ORG_ID> --page-size 25",
		],
	},
	{
		name: "elnora-review",
		title: "Elnora Knowledge Base Review Queue",
		description:
			'Use when listing, approving, or rejecting Knowledge Base auto-tidy review queue proposals ("review queue", "KB review", "approve review item", "reject review item", "auto-tidy proposals").',
		summary:
			"Inspect and resolve Knowledge Base auto-tidy proposals in the review queue. For batch approvals or rejections, see `elnora-bulk`.",
		groups: ["review"],
		triggers: "review queue, KB review, approve, reject, auto-tidy proposals",
		examples: [
			"elnora --compact review list --status pending",
			"elnora --compact review approve <ITEM_ID>",
			"elnora --compact review reject <ITEM_ID>",
		],
	},
	{
		name: "elnora-routines",
		title: "Elnora Routines",
		description:
			'Use when listing, inspecting, creating, updating, deleting, triggering, or taking over scheduled or command-triggered Elnora routines ("routines", "scheduled task", "cron routine", "run routine now", "routine versions", "org routines").',
		summary:
			"Manage unattended scheduled (`time`) and slash-command (`command`) routines. All 10 operations consolidate into `elnora_routines(action=...)` over MCP.",
		groups: ["routines"],
		triggers: "routine, scheduled run, cron, run now, routine versions, take over routine",
		extraNotes: [
			"**Browser-only guardrails:** Human-in-the-loop routine approvals and webhook secrets remain strictly interactive browser-only.",
		],
		examples: [
			"elnora --compact routines list",
			'elnora --compact routines create --name "Weekly literature digest" --trigger-kind time --cron-expression "0 9 * * 1" --timezone "UTC" --instructions "Summarize new CRISPR papers"',
			"elnora --compact routines run-now <ROUTINE_ID>",
			"elnora --compact routines versions <ROUTINE_ID>",
		],
	},
	{
		name: "elnora-skills",
		title: "Elnora Skills & Workflows",
		description:
			'Use when listing, reading, editing, restoring versions of, publishing, or deleting personal and organization Elnora skills and workflows ("list skills", "get skill", "update skill", "publish skill", "restore skill version", "member skills").',
		summary:
			"Manage versioned personal (`user`) and organization (`org`) skills and workflows. All 9 operations consolidate into `elnora_skills(action=...)` over MCP.",
		groups: ["skills"],
		triggers: "skill, workflow, publish skill, restore skill, member skills",
		examples: [
			"elnora --compact skills list --scope user",
			"elnora --compact skills get --scope org --slug pcr-qc",
			'elnora --compact skills update --scope user --slug pcr-qc --instructions "..." --note "Tighten primer checks"',
			"elnora --compact skills publish --slug pcr-qc",
		],
	},
	{
		name: "elnora-credits-usage",
		title: "Elnora Credits, Usage & Spend Limits",
		description:
			'Use when checking prepaid credit balance, purchase orders, billing details, auto-top-up settings, organization or personal usage ledgers, activity CSV exports, saved usage views, or spend limits ("credits", "credit balance", "usage summary", "usage query", "activity CSV", "saved views", "spend limits").',
		summary:
			"Inspect prepaid credits, organization/personal usage ledgers, CSV exports, and spend limits (`usage:read`), and manage saved usage views (`usage:write`). All 26 operations consolidate into `elnora_credits_usage(action=...)` over MCP.",
		groups: ["credits", "usage", "limits"],
		triggers: "credits, balance, billing, usage, activity, CSV export, saved views, spend limits",
		extraNotes: [
			"**Large CSV exports:** MCP caps inline CSV responses at 2 MB (8 MB char ceiling). For larger windows, use CLI `--output-file ./usage.csv`.",
			"**Browser-only guardrails:** Credit purchases, payment methods, auto-top-up edits, and spend-limit mutations stay browser-only.",
		],
		examples: [
			"elnora --compact credits balance",
			"elnora --compact limits get",
			"elnora --compact usage query --range last_30_days --by model --metric credits_used",
			"elnora --compact usage activity-csv --range last_7_days --output-file ./activity.csv",
			'elnora --compact usage create-view --name "Model spend 30d" --query-json \'{"range":"last_30_days","by":"model"}\'',
		],
	},
	{
		name: "elnora-sources",
		title: "Elnora Knowledge Sources",
		description:
			'Use when connecting, listing, inspecting imported items for, syncing, pausing, stopping, recovering, or removing external Knowledge Sources such as SharePoint, OneDrive, or Google Drive ("knowledge source", "SharePoint sync", "Google Drive sync", "sync source", "source items").',
		summary:
			"Manage external Knowledge Source sync pipelines (SharePoint, OneDrive, Google Drive). All 8 operations consolidate into `elnora_sources(action=...)` over MCP.",
		groups: ["sources"],
		triggers: "knowledge source, SharePoint, OneDrive, Google Drive, sync, recover source",
		examples: [
			"elnora --compact sources list",
			"elnora --compact sources items <SOURCE_ID> --limit 50",
			"elnora --compact sources sync <SOURCE_ID>",
			"elnora --compact sources update <SOURCE_ID> --enabled",
		],
	},
	{
		name: "elnora-connections",
		title: "Elnora Connections & Providers",
		description:
			'Use when browsing the provider catalog, checking integration inventory or Slack status, or creating, updating, enabling, probing, and archiving personal MCP/REST connections ("connections", "providers", "integration registry", "MCP connection", "probe connection", "Slack integration").',
		summary:
			"Inspect integration providers, org catalog policy, and Slack status (`connections:read`), and manage personal (`scope=user`) MCP/REST connections (`connections:write`). All 11 operations consolidate into `elnora_connections(action=...)` over MCP.",
		groups: ["connections"],
		triggers: "connection, provider, integration registry, MCP server connection, Slack status, probe",
		extraNotes: [
			"**Scope boundary:** Machine credentials can only mutate personal (`user`-scoped) connections for org-approved providers; org-wide connector policy and OAuth browser flows remain interactive-only.",
		],
		examples: [
			"elnora --compact connections registry",
			"elnora --compact connections list --scope all",
			"elnora --compact connections slack",
			'elnora --compact connections create --name "Lab LIMS" --url "https://lims.example.org/mcp" --connect',
			"elnora --compact connections probe <CONNECTION_ID>",
		],
	},
	{
		name: "elnora-models",
		title: "Elnora Models & Budget Requests",
		description:
			'Use when inspecting the organization model catalogue, active model policy, ZDR preview, own-key coverage gaps, notices, policy changes, model access requests, or requesting a task big-job budget increase ("model catalogue", "model policy", "ZDR preview", "own-key gaps", "budget request").',
		summary:
			"Inspect model availability, pricing, active policy, and ZDR impact (`models:read`), or submit a task budget approval request (`usage:write`). All 10 operations consolidate into `elnora_models(action=...)` over MCP.",
		groups: ["models"],
		triggers: "model catalogue, model policy, ZDR, own-key gaps, model changes, budget request",
		extraNotes: [
			'**Compact responses:** On MCP, `elnora_models(action="catalogue")` and `action="logos"` return compact summaries by default; pass `compact=false` for full metadata or raw data URIs.',
		],
		examples: [
			"elnora --compact models catalogue",
			"elnora --compact models policy",
			"elnora --compact models zdr-preview",
			"elnora --compact models create-budget-request <TASK_ID> <PLAN_ID>",
		],
	},
	{
		name: "elnora-design",
		title: "Elnora Organization Design Profile",
		description:
			'Use when reading, updating, or resetting the organization DESIGN.md brand profile or uploading/removing the deliverable logo ("design profile", "DESIGN.md", "brand logo", "upload logo", "reset design").',
		summary:
			"Manage the organization's brand design profile (`DESIGN.md`) and deliverable PNG/JPEG/WebP logo (max 1 MB). All 5 operations consolidate into `elnora_design(action=...)` over MCP.",
		groups: ["design"],
		triggers: "design profile, DESIGN.md, brand profile, logo, upload logo",
		extraNotes: [
			'**Hosted MCP vs CLI logo upload:** CLI accepts `--file-path ./logo.png` or `--mime` + `--data`; hosted MCP `elnora_design(action="uploadLogo")` accepts inline base64 `mime` + `data` only.',
		],
		examples: [
			"elnora --compact design get",
			"cat DESIGN.md | elnora --compact design update --content -",
			"elnora --compact design upload-logo --file-path ./brand-logo.png",
			"elnora --compact design delete-logo",
		],
	},
	{
		name: "elnora-secrets",
		title: "Elnora Secrets Metadata",
		description:
			'Use when inspecting organization or personal saved secret metadata — IDs, providers, labels, and status ("list secrets", "my secrets", "secret metadata", "saved keys"). Never returns secret values.',
		summary:
			"Read-only inventory of saved organization and personal secret metadata (`secrets:read`). Creating, rotating, checking, or deleting secrets stays browser-only. Consolidates into `elnora_secrets(action=...)` over MCP.",
		groups: ["secrets"],
		triggers: "secret, secrets metadata, saved keys, org secrets, personal secrets",
		examples: ["elnora --compact secrets list", "elnora --compact secrets mine"],
	},
	{
		name: "elnora-account",
		title: "Elnora Account, Identity, API Keys & Feedback",
		description:
			'Use when checking the active credential identity (`whoami`), reading or updating account profile details, viewing or accepting legal agreements, inspecting API key metadata/policy, or submitting product feedback ("whoami", "my account", "agreements", "accept terms", "list API keys", "API key policy", "submit feedback").',
		summary:
			"Inspect your active identity (`elnora whoami` / `elnora_whoami`), profile, legal agreements, read-only API key inventory, and feedback submission. Account deletion and API key creation/revocation remain browser-only.",
		groups: ["account", "api-keys", "feedback"],
		triggers: "whoami, account, profile, agreements, terms, API keys, key policy, feedback",
		includeWhoami: true,
		examples: [
			"elnora --compact whoami",
			"elnora --compact account get <USER_ID>",
			"elnora --compact account agreements",
			"elnora --compact api-keys list",
			'elnora --compact feedback submit --title "CSV export request" --description "..."',
		],
	},
	{
		name: "elnora-bulk",
		title: "Elnora Bulk Operations",
		description:
			'Use when running bounded-concurrency batch operations across up to 50 files, tasks, or KB review items in one command or MCP call ("bulk upload", "bulk download", "bulk move", "bulk archive", "bulk share", "bulk unshare", "bulk approve", "bulk reject").',
		summary:
			"Execute up to 50 operations with bounded concurrency (1-10) and per-item partial-failure reporting. Supports `--dry-run` on CLI and consolidates into `elnora_bulk(action=...)` over MCP.",
		groups: ["bulk"],
		triggers: "bulk, batch upload, batch download, bulk move, bulk archive, bulk share, bulk approve",
		includeBulkInlineUpload: true,
		extraNotes: [
			'**CLI vs hosted MCP uploads:** `bulk files-upload` and `bulk files-download` access the local filesystem (CLI-only). Over hosted MCP, use `elnora_bulk(action="filesUploadContent")` for inline UTF-8/base64 batches (up to 20 files).',
		],
		examples: [
			"elnora --compact bulk files-upload --dir ./plates --folder <FOLDER_ID> --concurrency 5",
			"elnora --compact bulk files-download --file-ids <ID1>,<ID2> --out-dir ./downloads",
			"elnora --compact bulk files-move --ids <ID1>,<ID2> --destination-folder-id <FOLDER_ID> --dry-run",
			"elnora --compact bulk review-approve --ids <ITEM1>,<ITEM2>",
		],
	},
];

function camelToKebab(str: string): string {
	return str.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
}

function cleanText(raw: string): string {
	return raw
		.replace(/\r?\n+/g, " ")
		.replace(/\|/g, "/")
		.replace(/\s+/g, " ")
		.trim();
}

function formatScopes(scopes: readonly string[] | undefined): string {
	if (!scopes || scopes.length === 0) return "_public/any_";
	return scopes.map((s) => `\`${s}\``).join(", ");
}

function formatCliFlags(cmd: ElnoraCommand): string {
	let schema: { properties?: Record<string, { default?: unknown }>; required?: string[] };
	try {
		schema = z.toJSONSchema(cmd.inputSchema as z.ZodType) as {
			properties?: Record<string, { default?: unknown }>;
			required?: string[];
		};
	} catch {
		return "—";
	}
	const props = Object.keys(schema.properties ?? {}).filter(
		(k) => k !== "compact" && k !== "fields" && !DEPRECATED_PROJECT_PARAMS.has(k),
	);
	if (props.length === 0) return "—";
	const req = new Set(schema.required ?? []);
	const formatted = props.map((k) => {
		const isReq = req.has(k) && schema.properties?.[k]?.default === undefined;
		const kebab = camelToKebab(k);
		const token = isReq && k.endsWith("Id") ? `<${kebab}>` : `--${kebab}`;
		return isReq ? `**\`${token}\`**` : `\`${token}\``;
	});
	return formatted.slice(0, 5).join(", ") + (formatted.length > 5 ? `, +${formatted.length - 5}` : "");
}

function formatMcpCell(cmd: ElnoraCommand): string {
	if (cmd.annotations?.exposeInMcp === false) return "_CLI-only_";
	if (cmd.annotations?.hostedMcpExcluded) return "_CLI-only (local fs)_";
	if (cmd.annotations?.mcpGroup) {
		return `\`${cmd.annotations.mcpGroup.tool}\` (\`${cmd.annotations.mcpGroup.action}\`)`;
	}
	return `\`elnora_${cmd.name.replace(/\./g, "_")}\``;
}

function yamlQuoted(value: string): string {
	return `"${value
		.replace(/\\/g, "\\\\")
		.replace(/"/g, '\\"')
		.replace(/\r?\n+/g, " ")
		.trim()}"`;
}

function renderDomainSkill(config: DomainSkillConfig, commandsByGroup: Map<string, ElnoraCommand[]>): string {
	const cmds: ElnoraCommand[] = [];
	for (const group of config.groups) {
		const list = commandsByGroup.get(group) ?? [];
		cmds.push(...list);
	}
	cmds.sort((a, b) => a.name.localeCompare(b.name));

	const lines: string[] = [
		"---",
		`name: ${config.name}`,
		`description: ${yamlQuoted(config.description)}`,
		"---",
		"",
		`# ${config.title}`,
		"",
		config.summary,
		"",
		"## Access & Token Efficiency",
		"",
		'- **CLI (preferred):** `elnora --compact <group> <command> ...` (add `--fields "id,name"` to project columns).',
		"- **MCP:** Use the exact `elnora_*` tool names below (or `mcp__elnora__<tool>` in Claude Code); `compact` defaults to `true`.",
		"- **Never fabricate tool or command names.** Use only the verified table below.",
		"",
		"## Commands & MCP Mapping",
		"",
		"| CLI Command | MCP Tool | Required Scopes | Key Inputs | Description |",
		"| --- | --- | --- | --- | --- |",
	];

	if (config.includeWhoami) {
		lines.push(
			"| `elnora whoami` | `elnora_whoami` | _public/any_ | — | Show active user, bound org, role, auth type, and granted scopes |",
		);
	}
	if (config.includeRun) {
		lines.push(
			"| `elnora run` | _CLI-only (local fs)_ | `tasks:write`, `messages:write`, `tasks:read`, `messages:read` | **`<prompt>`**, `--attach`, `--workdir`, `--download-outputs`, `--trace-out` | Headless end-to-end runner for CI, automation, and benchmarks |",
		);
	}

	for (const cmd of cmds) {
		const parts = cmd.name.split(".");
		const cliCmd = `elnora ${parts[0]} ${camelToKebab(parts.slice(1).join("-"))}`;
		const desc = cleanText(cmd.description).replace(/\s*\(requires [^)]+\)/i, "");
		lines.push(
			`| \`${cliCmd}\` | ${formatMcpCell(cmd)} | ${formatScopes(cmd.annotations?.mcpScopes)} | ${formatCliFlags(cmd)} | ${desc} |`,
		);
	}

	if (config.includeBulkInlineUpload) {
		lines.push(
			"| _MCP inline batch_ | `elnora_bulk` (`filesUploadContent`) | `files:write` | **`uploads`**, `destinationFolderId`, `concurrency` | Upload up to 20 inline UTF-8/base64 files end-to-end over hosted MCP |",
		);
	}

	if (config.extraNotes && config.extraNotes.length > 0) {
		lines.push("", "## Notes", "");
		for (const note of config.extraNotes) {
			lines.push(`- ${note}`);
		}
	}

	lines.push("", "## Examples", "", "```bash");
	for (const ex of config.examples) {
		lines.push(ex);
	}
	lines.push("```", "");

	return lines.join("\n");
}

function renderPlatformRouterSkill(totalCommands: number, totalMcpTools: number): string {
	const description =
		'Use when asked about "Elnora platform", "elnora CLI", "platform API", "platform overview", "what commands are available", "elnora help", or any general Elnora Platform question that does not match a single domain. Routes to domain sub-skills for token-efficient guidance.';

	const routingRows = DOMAIN_SKILLS.map((s) => `| \`${s.name}\` | ${s.triggers} |`).join("\n");

	return [
		"---",
		"name: elnora-platform",
		`description: ${yamlQuoted(description)}`,
		"---",
		"",
		"# Elnora Platform Router",
		"",
		`Route Elnora Platform requests to the single matching domain sub-skill. The platform exposes **${totalCommands} public CLI commands** and **${totalMcpTools} scoped MCP tools** across **28 canonical scopes**.`,
		"",
		"## Tool Access",
		"",
		"- **CLI via Shell (preferred, ~5x fewer tokens):** `elnora --compact <group> <action> ...`. Verify with `elnora --version` and `elnora whoami`.",
		"- **Hosted or local MCP:** Call `elnora_*` tools (`mcp__elnora__elnora_*` in Claude Code) with camelCase arguments. `compact` defaults to `true`; pass `fields` to project columns.",
		"- **Install if missing:**",
		"  - CLI: `npm install -g @elnora-ai/cli` (or `curl -fsSL https://cli.elnora.ai/install.sh | bash`)",
		"  - MCP: `https://mcp.elnora.ai/mcp` (OAuth 2.1 or `X-API-Key`)",
		"",
		"## Routing Table",
		"",
		"| Sub-skill | Trigger Keywords |",
		"| --- | --- |",
		routingRows,
		"| `elnora-agent` | agent capabilities, what can Elnora do, PubMed, scientific tools, bioinformatics tools, Python sandbox, memory |",
		"",
		"## Global Flags (CLI)",
		"",
		"| Flag | Effect |",
		"| --- | --- |",
		"| `--compact` | Minified JSON output — always use for agent workflows |",
		'| `--fields "id,name"` | Return only specified fields |',
		"| `--output <json/csv/table/markdown>` | Output format (non-TTY defaults to `json`) |",
		"| `--profile <name>` | Select named auth profile from `~/.elnora/profiles.toml` |",
		"| `--json` / `--md` / `--quiet` | Force JSON, Markdown, or suppress stderr chrome |",
		"",
		"## Auth, Diagnostics & Utilities",
		"",
		"| Command | MCP Tool | Purpose |",
		"| --- | --- | --- |",
		"| `elnora auth login` / `status` / `logout` / `profiles` / `validate` | _CLI-only_ | Manage `ELNORA_API_KEY` (`elnora_live_...`) and named profiles |",
		"| `elnora whoami` | `elnora_whoami` | Inspect active user, bound organization, role, and granted scopes |",
		"| `elnora health check` | `elnora_health_check` | Check platform API reachability |",
		"| `elnora run <prompt>` | _CLI-only_ | Headless upload -> agent run -> download outputs -> provenance trace |",
		"| `elnora doctor` / `config` / `setup` / `open` / `update` / `mcp` / `completion` | _CLI-only_ | Environment diagnostics, tool setup, and local MCP server |",
		"",
		"## Error & Exit Code Contract",
		"",
		"| Code | Exit | Action |",
		"| --- | --- | --- |",
		"| `VALIDATION_ERROR` | 2 | Check flags/UUIDs with `--help` |",
		"| `AUTH_FAILED` | 3 | Check `ELNORA_API_KEY` or run `elnora auth login` |",
		"| `NOT_FOUND` | 4 | Verify resource UUID |",
		"| `RATE_LIMITED` | 5 | Respect `Retry-After` and back off |",
		"| `SERVER_ERROR` | 6 | Retry later |",
		"| `FORBIDDEN` | 1 | Run `elnora whoami` to inspect granted scopes |",
		"",
		"## Positional Argument & Pagination Conventions",
		"",
		"- Required string parameters ending in `Id` (`taskId`, `fileId`, `folderId`, `orgId`) are positional on CLI; all other inputs are `--kebab-case` flags (camelCase on MCP).",
		"- List commands accept `--page` (default 1) and `--page-size` (default 25, max 100); message streams use cursor pagination (`--cursor`, `--limit`).",
		"",
	].join("\n");
}

function renderAgentSkill(): string {
	const description =
		'Use when asked about "Elnora agent capabilities", "what can the agent do", "what tools does Elnora have", "PubMed", "ArXiv", "bioinformatics tools", "scientific tools", "Python sandbox", "agent memory", or how to prompt the Elnora AI Agent inside a task.';

	return [
		"---",
		"name: elnora-agent",
		`description: ${yamlQuoted(description)}`,
		"---",
		"",
		"# Elnora Agent Capabilities",
		"",
		"The Elnora Agent runs in a sandboxed Python environment with core research tools, file operations, cross-task memory, and 2,100+ scientific tools. Interact with it through `elnora-tasks` (`elnora tasks create` / `elnora tasks send` / `elnora run` or MCP `elnora_tasks_create` / `elnora_tasks_send` / `elnora_protocols_generate`).",
		"",
		"## Access",
		"",
		'- **CLI (preferred):** `elnora --compact tasks create --message "..." --stream` or `elnora run "..." --attach ./data.csv --download-outputs ./out`.',
		"- **MCP:** Call `elnora_tasks_create` / `elnora_tasks_send` (`tasks:write` + `messages:write`), then poll `elnora_tasks_get` (`isRunning`) and `elnora_tasks_messages` (`messages:read`).",
		"- **Never fabricate tool names** such as `elnora_run_agent`. Use the task tools documented in `elnora-tasks`.",
		"",
		"## Capabilities Inside a Task",
		"",
		"| Capability | Highlights |",
		"| --- | --- |",
		"| **Web & Deep Research** | Real-time web search, semantic retrieval, URL extraction, and synthesis |",
		"| **Academic Literature** | PubMed, ArXiv, Semantic Scholar, bioRxiv, Europe PMC, OpenAlex, UniProt, ClinicalTrials.gov, ChEMBL |",
		"| **Scientific Tools (2,100+)** | Protein structure (AlphaFold, PDB), genomics (Ensembl, ClinVar), chemistry (PubChem, DrugBank), pathways (KEGG, Reactome), drug safety (OpenFDA) |",
		"| **Workspace Files** | Create, read, search, edit, and version files across all 449 supported formats |",
		"| **Cross-Task Memory** | Persist lab preferences, protocols, and findings across tasks |",
		"| **Sandboxed Code Execution** | Python, R, and Shell analysis (pandas, numpy, biopython, plotting, and deliverable generation) |",
		"",
		"## Prompt Recipes",
		"",
		"```bash",
		"# Create a task and stream a protocol",
		'elnora --compact tasks create --title "BRCA1 PCR" --message "Design a high-fidelity PCR protocol for BRCA1 exon 11" --stream',
		"",
		"# Follow up with attached workspace files",
		'elnora --compact tasks send <TASK_ID> --message "Adapt the protocol to match this template" --file-refs "<FILE_ID>" --stream',
		"",
		"# Headless end-to-end analysis with local inputs and downloaded outputs",
		'elnora run "Run QC and differential expression on counts.csv" --attach ./counts.csv --download-outputs ./results --trace-out ./trace.json',
		"```",
		"",
	].join("\n");
}

export function validateSkillMarkdown(dirName: string, content: string): void {
	if (!NAME_RE.test(dirName) || dirName.length > MAX_NAME_LEN) {
		throw new Error(`Invalid skill directory name '${dirName}': must match ${NAME_RE} and be <= ${MAX_NAME_LEN} chars`);
	}
	if (!content.startsWith("---\n")) {
		throw new Error(`Skill '${dirName}' missing YAML frontmatter opening '---'`);
	}
	const endIdx = content.indexOf("\n---\n", 4);
	if (endIdx === -1) {
		throw new Error(`Skill '${dirName}' missing YAML frontmatter closing '---'`);
	}
	const frontmatter = content.slice(4, endIdx);
	const nameMatch = /^name:\s*(.+)$/m.exec(frontmatter);
	const parsedName = nameMatch?.[1]?.trim();
	if (parsedName !== dirName) {
		throw new Error(`Skill '${dirName}' frontmatter name '${parsedName}' does not match directory`);
	}
	const descMatch = /^description:\s*"((?:\\.|[^"\\])*)"$/m.exec(frontmatter);
	const description = descMatch?.[1] ?? "";
	if (!description || description.length > MAX_DESCRIPTION_LEN) {
		throw new Error(`Skill '${dirName}' description length ${description.length} must be in 1..${MAX_DESCRIPTION_LEN}`);
	}
	const lineCount = content.split("\n").length;
	if (lineCount >= MAX_SKILL_LINES) {
		throw new Error(`Skill '${dirName}' has ${lineCount} lines (must be < ${MAX_SKILL_LINES})`);
	}
	if (STALE_PROJECT_FLAG_RE.test(content)) {
		throw new Error(`Skill '${dirName}' contains stale --project flag reference`);
	}
}

export interface GenerateSkillsResult {
	outDir: string;
	generated: { name: string; path: string; lines: number }[];
	retiredRemoved: string[];
}

export function generateSkills(outDir: string): GenerateSkillsResult {
	const registry = buildRegistry();
	const publicCommands = registry.all().filter((c) => !c.annotations?.internal);
	const commandsByGroup = new Map<string, ElnoraCommand[]>();
	for (const cmd of publicCommands) {
		const list = commandsByGroup.get(cmd.group) ?? [];
		list.push(cmd);
		commandsByGroup.set(cmd.group, list);
	}

	const catalog: McpToolDescriptor[] = buildMcpToolCatalog();
	mkdirSync(outDir, { recursive: true });

	const retiredRemoved: string[] = [];
	for (const retired of RETIRED_SKILLS) {
		const retiredPath = join(outDir, retired);
		if (existsSync(retiredPath)) {
			rmSync(retiredPath, { recursive: true, force: true });
			retiredRemoved.push(retired);
		}
	}

	const files = new Map<string, string>();
	files.set("elnora-platform", renderPlatformRouterSkill(publicCommands.length, catalog.length));
	files.set("elnora-agent", renderAgentSkill());
	for (const cfg of DOMAIN_SKILLS) {
		files.set(cfg.name, renderDomainSkill(cfg, commandsByGroup));
	}

	const generated: GenerateSkillsResult["generated"] = [];
	for (const [dirName, content] of files.entries()) {
		validateSkillMarkdown(dirName, content);
		const skillDir = join(outDir, dirName);
		mkdirSync(skillDir, { recursive: true });
		const skillFile = join(skillDir, "SKILL.md");
		writeFileSync(skillFile, content, "utf-8");
		generated.push({ name: dirName, path: skillFile, lines: content.split("\n").length });
	}

	return { outDir, generated, retiredRemoved };
}

function parseArgs(argv: string[]): { outDir: string } {
	let outArg = "../elnora-plugins/elnora/skills";
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--out" && argv[i + 1]) {
			outArg = argv[i + 1];
			i++;
		}
	}
	return { outDir: resolve(process.cwd(), outArg) };
}

function main() {
	const { outDir } = parseArgs(process.argv.slice(2));
	const result = generateSkills(outDir);
	console.log(`Generated ${result.generated.length} Agent Skills -> ${result.outDir}`);
	for (const s of result.generated) {
		console.log(`  - ${s.name}/SKILL.md (${s.lines} lines)`);
	}
	if (result.retiredRemoved.length > 0) {
		console.log(`Removed retired skill(s): ${result.retiredRemoved.join(", ")}`);
	}
}

const entryPoint = process.argv[1] ? new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href : "";
if (import.meta.url === entryPoint) {
	main();
}
