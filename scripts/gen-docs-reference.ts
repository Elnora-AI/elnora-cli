/**
 * CLI & Scopes reference generator for docs.elnora.ai.
 *
 * Introspects the single source of truth — the CommandRegistry + `@elnora-ai/cli/registry` —
 * and emits one Fumadocs MDX page per command group, dedicated pages for standalone
 * `run` and `whoami` commands, a generated 28-scope reference (`scopes.mdx`), an index
 * page, and `meta.json`.
 *
 * Usage:
 *   pnpm run docs:reference -- --out ../elnora-docs/content/docs/cli
 */

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { buildRegistry } from "../src/core/build-registry.js";
import type { ElnoraCommand } from "../src/core/command.js";
import {
	ALL_SCOPES,
	buildMcpToolCatalog,
	CORE_SCOPES,
	HOSTED_CLIENT_ALLOWED_SCOPES,
	LEGACY_SCOPE_ALIASES,
	SCOPE_DESCRIPTIONS,
	SENSITIVE_SCOPES,
	type SupportedScope,
} from "../src/registry/index.js";

// ---------------------------------------------------------------------------
// escaping helpers (Fumadocs MDX + markdown-table safe)
// ---------------------------------------------------------------------------
export function inlineText(s: string | undefined): string {
	// Escape & first so existing entities aren't double-encoded; neutralize
	// MDX/JSX delimiters (<, >, {, }) and table pipes (|).
	return (s ?? "")
		.replace(/\r?\n+/g, " ")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/\{/g, "&#123;")
		.replace(/\}/g, "&#125;")
		.replace(/\|/g, "&#124;")
		.trim();
}

function frontmatterValue(s: string): string {
	return `"${(s ?? "")
		.replace(/\\/g, "\\\\")
		.replace(/"/g, '\\"')
		.replace(/\r?\n+/g, " ")
		.trim()}"`;
}

// ---------------------------------------------------------------------------
// JSON-schema -> readable parameter rows
// ---------------------------------------------------------------------------
interface ParamRow {
	name: string;
	type: string;
	required: boolean;
	description: string;
}

type JsonSchemaNode = {
	type?: string;
	format?: string;
	description?: string;
	enum?: unknown[];
	default?: unknown;
	items?: JsonSchemaNode;
	anyOf?: JsonSchemaNode[];
	oneOf?: JsonSchemaNode[];
	const?: unknown;
	properties?: Record<string, JsonSchemaNode>;
	required?: string[];
};

function renderType(node: JsonSchemaNode | undefined): string {
	if (!node) return "any";
	const union = node.anyOf ?? node.oneOf;
	if (Array.isArray(union)) {
		const nonNull = union.filter((p) => p?.type !== "null");
		const rendered = Array.from(new Set(nonNull.map(renderType)));
		return rendered.join(" | ") || "any";
	}
	if (Array.isArray(node.enum)) return "enum";
	if (node.type === "array") return `${renderType(node.items)}[]`;
	if (node.format) return node.format;
	if (node.type) return node.type;
	if (node.const !== undefined) return typeof node.const;
	return "any";
}

function enumValues(node: JsonSchemaNode | undefined): unknown[] | null {
	if (!node) return null;
	if (Array.isArray(node.enum)) return node.enum;
	const union = node.anyOf ?? node.oneOf;
	if (Array.isArray(union)) {
		const withEnum = union.find((p) => Array.isArray(p.enum));
		if (withEnum?.enum) return withEnum.enum;
	}
	return null;
}

function paramRows(cmd: ElnoraCommand): ParamRow[] {
	let schema: JsonSchemaNode;
	try {
		schema = z.toJSONSchema(cmd.inputSchema as z.ZodType) as JsonSchemaNode;
	} catch {
		return [];
	}
	const props = schema.properties ?? {};
	const required = new Set(schema.required ?? []);
	return Object.entries(props)
		.filter(([name]) => name !== "compact" && name !== "fields")
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([name, node]) => {
			const parts: string[] = [];
			if (node.description) parts.push(node.description);
			const evs = enumValues(node);
			if (evs) parts.push(`One of: ${evs.map((v) => `\`${String(v)}\``).join(", ")}.`);
			if (node.default !== undefined) parts.push(`Default: \`${String(node.default)}\`.`);
			return {
				name,
				type: renderType(node),
				required: required.has(name) && node.default === undefined,
				description: parts.join(" "),
			};
		});
}

// ---------------------------------------------------------------------------
// rendering
// ---------------------------------------------------------------------------
function badges(cmd: ElnoraCommand): string {
	const a = cmd.annotations;
	if (!a) return "";
	const tags: string[] = [];
	if (a.readOnlyHint) tags.push("Read-only");
	if (a.destructiveHint) tags.push("Destructive");
	if (a.idempotentHint) tags.push("Idempotent");
	if (a.exposeInMcp === false) tags.push("CLI-only");
	else if (a.hostedMcpExcluded) tags.push("CLI-only (local filesystem)");
	else if (a.usesLocalFilesystem) tags.push("Local filesystem");

	if (a.mcpScopes !== undefined) {
		tags.push(a.mcpScopes.length === 0 ? "Scope: none" : `Scope: ${a.mcpScopes.map((s) => `\`${s}\``).join(", ")}`);
	}
	if (a.exposeInMcp !== false && !a.hostedMcpExcluded) {
		if (a.mcpGroup) {
			tags.push(`MCP: \`${a.mcpGroup.tool}\` (action \`${a.mcpGroup.action}\`)`);
		} else {
			tags.push(`MCP: \`elnora_${cmd.name.replace(/\./g, "_")}\``);
		}
	}
	return tags.length ? `*${tags.join(" · ")}*\n\n` : "";
}

function camelToKebab(str: string): string {
	return str.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
}

function renderCommand(cmd: ElnoraCommand): string {
	const parts = cmd.name.split(".");
	const group = parts[0];
	const sub = camelToKebab(parts.slice(1).join("-"));
	const invocation = `elnora ${group} ${sub}`;
	const rows = paramRows(cmd);

	let out = `## ${invocation}\n\n`;
	if (cmd.description) out += `${inlineText(cmd.description)}\n\n`;
	out += badges(cmd);
	out += "```bash\n";
	out += `${invocation}${rows.some((r) => r.required) ? " [required options]" : ""}${
		rows.length ? " [options]" : ""
	}\n`;
	out += "```\n\n";

	if (rows.length) {
		out += "| Parameter | Type | Required | Description |\n";
		out += "| --- | --- | --- | --- |\n";
		for (const r of rows) {
			out += `| \`${r.name}\` | ${inlineText(r.type)} | ${r.required ? "yes" : "no"} | ${inlineText(r.description)} |\n`;
		}
		out += "\n";
	}
	return out;
}

function renderRunPage(): string {
	const blurb = "Run the Elnora agent headlessly end-to-end for CI, automation, and benchmarks.";
	return `---
title: ${frontmatterValue("Run")}
description: ${frontmatterValue(blurb)}
---

${blurb}

## elnora run

Uploads local attachments, creates or continues a task, streams or polls for the full assistant reply, optionally downloads generated outputs binary-safely, and writes a structured provenance trace.

*CLI-only · Local filesystem · Scope: \`tasks:write\`, \`messages:write\`, \`tasks:read\`, \`messages:read\` (plus \`files:write\`/\`files:read\` when attaching or downloading)*

\`\`\`bash
elnora run [prompt] [options]
\`\`\`

| Option | Type | Required | Description |
| --- | --- | --- | --- |
| \`prompt\` | string | no | Prompt text, or \`-\` to read from stdin (alternative to \`--prompt-file\`). |
| \`--prompt-file\` | string | no | Read prompt text from a local file (up to 100K chars). |
| \`--title\` | string | no | Task title (defaults to first 80 chars of prompt). |
| \`--task\` | uuid | no | Continue an existing task UUID instead of creating a new one. |
| \`--folder\` | uuid | no | Destination KB folder UUID for attached files. |
| \`--attach\` | string | no | Attach a local file (repeatable). |
| \`--workdir\` | string | no | Attach all regular files recursively from a local directory. |
| \`--timeout\` | integer | no | Maximum wait time in seconds (10 to 86400). Default: \`1800\`. |
| \`--no-stream\` | boolean | no | Use polling instead of SSE streaming. |
| \`--download-outputs\` | string | no | Download all task outputs and attachments binary-safely into a local directory. |
| \`--trace-out\` | string | no | Write structured JSON execution trace with served-model provenance. |
`;
}

function renderWhoamiPage(): string {
	const blurb = "Inspect the active credential identity, bound organization, role, and granted scopes.";
	return `---
title: ${frontmatterValue("Whoami")}
description: ${frontmatterValue(blurb)}
---

${blurb}

## elnora whoami

Show the active CLI profile, credential hint, authenticated user, bound organization, role, auth type, and granted OAuth/API-key scopes.

*Read-only · Idempotent · Scope: none · MCP: \`elnora_whoami\`*

\`\`\`bash
elnora whoami [global options]
\`\`\`

Returns structured JSON when \`--json\` is passed or stdout is piped, or a human-readable summary on an interactive terminal.
`;
}

function renderScopesPage(publicCommands: ElnoraCommand[]): string {
	const blurb = "Canonical 28-scope OAuth and API-key permission reference across the Elnora CLI and MCP server.";
	const coreSet = new Set<SupportedScope>(CORE_SCOPES);
	const catalog = buildMcpToolCatalog();

	const cliByScope = new Map<SupportedScope, string[]>();
	const mcpByScope = new Map<SupportedScope, string[]>();
	for (const s of ALL_SCOPES) {
		cliByScope.set(s, []);
		mcpByScope.set(s, []);
	}

	for (const cmd of publicCommands) {
		const parts = cmd.name.split(".");
		const cliName = `elnora ${parts[0]} ${camelToKebab(parts.slice(1).join("-"))}`;
		for (const scope of cmd.annotations?.mcpScopes ?? []) {
			const bucket = cliByScope.get(scope as SupportedScope);
			if (bucket && !bucket.includes(cliName)) bucket.push(cliName);
		}
	}

	for (const tool of catalog) {
		if (tool.actionScopes) {
			for (const [action, scopes] of Object.entries(tool.actionScopes)) {
				const label = `${tool.name} (${action})`;
				for (const scope of scopes) {
					const bucket = mcpByScope.get(scope);
					if (bucket && !bucket.includes(label)) bucket.push(label);
				}
			}
		} else {
			for (const scope of tool.scopes) {
				const bucket = mcpByScope.get(scope);
				if (bucket && !bucket.includes(tool.name)) bucket.push(tool.name);
			}
		}
	}

	let body = `---
title: ${frontmatterValue("Scopes reference")}
description: ${frontmatterValue(blurb)}
---

${blurb}

Every machine credential (API key or OAuth 2.1 access token) is evaluated fail-closed against **${ALL_SCOPES.length} canonical scopes**. Unclassified endpoints and interactive-only administrative actions are always refused for machine credentials.

## Canonical Scopes (${ALL_SCOPES.length})

| Scope | Category | Description | CLI Commands | MCP Tools |
| --- | --- | --- | --- | --- |
`;

	for (const scope of ALL_SCOPES) {
		const flags: string[] = [];
		if (coreSet.has(scope)) flags.push("Core");
		if (SENSITIVE_SCOPES.has(scope)) flags.push("Sensitive");
		if (HOSTED_CLIENT_ALLOWED_SCOPES.has(scope)) flags.push("Hosted read-only");
		const cliCount = cliByScope.get(scope)?.length ?? 0;
		const mcpCount = mcpByScope.get(scope)?.length ?? 0;
		body += `| \`${scope}\` | ${inlineText(flags.join(", ") || "Standard")} | ${inlineText(SCOPE_DESCRIPTIONS[scope])} | ${cliCount} | ${mcpCount} |\n`;
	}

	body += `
## Legacy Scope Aliases

Older OAuth client configurations using legacy scope names are normalized automatically:

| Legacy Alias | Canonical Scope(s) |
| --- | --- |
`;
	for (const [alias, mapped] of Object.entries(LEGACY_SCOPE_ALIASES)) {
		body += `| \`${alias}\` | ${mapped.map((m) => `\`${m}\``).join(", ")} |\n`;
	}

	body += "\n## Scope-to-Capability Matrix\n\n";
	for (const scope of ALL_SCOPES) {
		const cliList = (cliByScope.get(scope) ?? []).sort();
		const mcpList = (mcpByScope.get(scope) ?? []).sort();
		body += `### \`${scope}\`\n\n`;
		body += `${inlineText(SCOPE_DESCRIPTIONS[scope])}\n\n`;
		if (cliList.length > 0) {
			body += `- **CLI:** ${cliList.map((c) => `\`${c}\``).join(", ")}\n`;
		}
		if (mcpList.length > 0) {
			body += `- **MCP:** ${mcpList.map((m) => `\`${m}\``).join(", ")}\n`;
		}
		body += "\n";
	}

	return body;
}

const GROUP_BLURB: Record<string, string> = {
	account: "Manage your account profile and legal agreements.",
	"api-keys": "Inspect API key metadata and organization key policy (read-only).",
	audit: "Read your organization's audit log.",
	auth: "Authenticate the CLI and manage profiles (CLI-only).",
	bulk: "Run bounded-concurrency bulk operations across files, tasks, and reviews.",
	connections: "Inspect provider registry, Slack status, and manage personal MCP connections.",
	credits: "Inspect prepaid credit balance, billing status, orders, and auto-top-up settings.",
	design: "Manage your organization's brand design profile and deliverable logo.",
	feedback: "Submit product feedback.",
	files: "Upload, download, edit, share, and run workspace files across all 449 supported formats.",
	folders: "Browse, manage, share, and audit Knowledge Base folders and ACL inheritance.",
	health: "Check platform and service health.",
	library: "Manage your organization's shared library.",
	limits: "Inspect organization and personal spend limits.",
	models: "Inspect the model catalogue, org policy, changes, and request task budget increases.",
	orgs: "Manage organizations, members, invitations, SSO status, and compliance exports.",
	protocols: "Generate and optimize bioprotocols.",
	review: "Approve or reject Knowledge Base auto-tidy proposals.",
	routines: "Manage scheduled and command-triggered routines.",
	search: "Search across tasks, files, and full-text file content.",
	secrets: "Inspect saved organization and personal secret metadata (never returns secret values).",
	skills: "Manage personal and organization skills/workflows.",
	sources: "Manage external Knowledge Sources (SharePoint, OneDrive, Google Drive sync).",
	tasks: "Drive the Elnora agent — create tasks, exchange messages, inspect provenance, and control live runs.",
	usage: "Query organization and personal usage ledgers, activity CSV exports, and saved views.",
};

export interface GenerateDocsResult {
	outDir: string;
	commandCount: number;
	groupPages: string[];
	standalonePages: string[];
}

export function generateDocsReference(outDir: string): GenerateDocsResult {
	const registry = buildRegistry();
	// Public developer surface only. Commands flagged `annotations.internal` are
	// staff/SystemAdmin-only and MUST NOT appear on the public portal (docs.elnora.ai).
	const isPublic = (c: ElnoraCommand) => !c.annotations?.internal;
	const allGroups = registry.groups();
	const allCommands = registry.all().filter(isPublic);
	const renderedGroups: string[] = [];

	mkdirSync(outDir, { recursive: true });
	// Clean previously-generated pages so removed commands don't linger.
	for (const f of readdirSync(outDir)) {
		if (f.endsWith(".mdx") || f === "meta.json") rmSync(join(outDir, f));
	}

	const groupTitle = (g: string) => g.replace(/(^|-)([a-z])/g, (_, p, c) => (p ? " " : "") + c.toUpperCase());

	for (const group of allGroups) {
		const cmds = registry
			.byGroup(group)
			.filter(isPublic)
			.sort((a, b) => a.name.localeCompare(b.name));
		if (cmds.length === 0) continue;
		renderedGroups.push(group);
		const blurb = GROUP_BLURB[group] ?? `${cmds.length} \`${group}\` commands.`;
		let body = `---\ntitle: ${frontmatterValue(groupTitle(group))}\ndescription: ${frontmatterValue(blurb)}\n---\n\n`;
		body += `${inlineText(blurb)}\n\n`;
		for (const cmd of cmds) body += renderCommand(cmd);
		writeFileSync(join(outDir, `${group}.mdx`), body, "utf-8");
	}

	// Standalone pages (`run`, `whoami`) and canonical 28-scope reference (`scopes`)
	writeFileSync(join(outDir, "run.mdx"), renderRunPage(), "utf-8");
	writeFileSync(join(outDir, "whoami.mdx"), renderWhoamiPage(), "utf-8");
	writeFileSync(join(outDir, "scopes.mdx"), renderScopesPage(allCommands), "utf-8");

	const standalonePages = ["run", "whoami"];
	const commandPages = [...renderedGroups, ...standalonePages].sort((a, b) => a.localeCompare(b));

	// index page
	const indexBody = `---
title: "CLI reference"
description: "Install the elnora CLI, authenticate, and explore every command and scope — generated from the CLI's own capability registry."
---

The \`elnora\` CLI gives you scriptable access to the Elnora platform. It ships
**${allCommands.length} commands** across **${renderedGroups.length} groups** (plus standalone
utilities below) governed by **${ALL_SCOPES.length} canonical scopes**. Every page here is generated directly from the CLI's
capability registry, so it always matches the installed version.

## Install

\`\`\`bash
npm install -g @elnora-ai/cli
# or: brew install elnora-ai/tap/elnora
\`\`\`

## Authenticate

\`\`\`bash
elnora auth login
elnora whoami
\`\`\`

See the [Scopes reference](/docs/cli/scopes) for all ${ALL_SCOPES.length} canonical OAuth and API-key scopes.

## Global flags

These apply to every command:

| Flag | Description |
| --- | --- |
| \`--output <format>\` | Output format (\`json\`, \`csv\`, \`table\`, \`markdown\`). |
| \`--json\` | Shorthand for \`--output json\`. |
| \`--md\` | Shorthand for \`--output markdown\`. |
| \`--compact\` | Compact output. |
| \`--fields <list>\` | Limit output to specific fields. |
| \`--profile <name>\` | Use a named auth profile. |
| \`--quiet\` | Suppress non-essential stderr chrome. |

## Standalone commands

| Command | Description |
| --- | --- |
| [\`elnora run\`](/docs/cli/run) | Headless end-to-end agent execution for CI, automation, and benchmarks. |
| [\`elnora whoami\`](/docs/cli/whoami) | Show the active authenticated identity, bound org, role, and scopes. |
| \`elnora setup\` | Interactive first-time setup for AI coding tools. |
| \`elnora doctor\` | Diagnose your environment, endpoints, and auth. |
| \`elnora config\` | Inspect resolved CLI configuration and active profile. |
| \`elnora open\` | Open Elnora resources in the browser. |
| \`elnora mcp\` | Run the local MCP server (\`--stdio\` or \`--http\`). |
| \`elnora update\` | Update the CLI to the latest version. |
| \`elnora completion\` | Generate shell completions. |

## Command groups

${renderedGroups
	.map(
		(g) =>
			`- [\`${g}\`](/docs/cli/${g}) — ${inlineText(GROUP_BLURB[g] ?? `${registry.byGroup(g).filter(isPublic).length} commands`)}`,
	)
	.join("\n")}

> Most of these operations are also available over the hosted MCP server. See **MCP & integrations** for the tool catalog and connection steps.
`;
	writeFileSync(join(outDir, "index.mdx"), indexBody, "utf-8");

	// meta.json controls sidebar order
	const meta = {
		title: "CLI",
		pages: ["index", "scopes", ...commandPages],
	};
	writeFileSync(join(outDir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, "utf-8");

	return {
		outDir,
		commandCount: allCommands.length,
		groupPages: renderedGroups,
		standalonePages,
	};
}

function parseArgs(argv: string[]): { outDir: string } {
	let outArg = "../elnora-docs/content/docs/cli";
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
	const result = generateDocsReference(outDir);
	console.log(
		`Generated CLI reference: ${result.commandCount} public commands / ${result.groupPages.length} groups + run, whoami, scopes -> ${result.outDir}`,
	);
}

const entryPoint = process.argv[1] ? new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href : "";
if (import.meta.url === entryPoint) {
	main();
}
