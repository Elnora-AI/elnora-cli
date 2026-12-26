/**
 * MCP parity audit — compares CLI command registry against elnora-mcp-server tools,
 * supporting both 1:1 tools AND token-efficient consolidated domain action tools
 * (e.g. `elnora_routines(action=...)` <-> `routines.*` CLI commands).
 *
 * Usage:
 *   tsx scripts/audit-mcp-parity.ts --sibling-path ../elnora-mcp-server
 *   tsx scripts/audit-mcp-parity.ts --live http://localhost:3160/mcp --header "X-API-Key: $KEY"
 *
 * Exit 0 if parity is clean (zero missing tools, zero extra tools, zero unexpected
 * parameter mismatches), exit 1 on any drift.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { buildRegistry } from "../src/core/build-registry.js";

export interface ToolInfo {
	name: string;
	description: string;
	params: string[];
	actions?: string[];
}

export interface Diff {
	missingInMcp: string[];
	extraInMcp: string[];
	paramMismatches: { tool: string; cli: string[]; mcp: string[] }[];
	descriptionMismatches: { tool: string; cli: string; mcp: string }[];
}

const IGNORED_PARAMS = new Set(["compact", "fields"]);
// Standalone CLI commands exposed as MCP tools (e.g. `elnora whoami` -> `elnora_whoami`)
const STANDALONE_CLI_TO_MCP = new Set(["elnora_whoami"]);
// CLI-only local filesystem bulk commands that have inline MCP equivalents (`filesUploadContent`)
const CLI_LOCAL_FS_ONLY = new Set(["elnora_bulk_filesUpload", "elnora_bulk_filesDownload"]);

/**
 * Documented per-tool parameter differences that are genuinely transport-specific
 * (e.g. local filesystem paths or live SSE streaming/polling flags in CLI vs
 * remote stateless presigned-upload metadata in hosted MCP).
 *
 * Any parameter mismatch NOT explicitly declared here fails the parity audit gate.
 */
export const INTENTIONAL_PARAM_DIFFS: Record<
	string,
	{ cliOnly?: readonly string[]; mcpOnly?: readonly string[]; reason: string }
> = {
	elnora_tasks_create: {
		cliOnly: ["stream", "timeout", "wait"],
		reason: "CLI supports live SSE streaming and synchronous wait polling; hosted MCP returns asynchronously.",
	},
	elnora_tasks_send: {
		cliOnly: ["stream", "timeout", "wait"],
		reason: "CLI supports live SSE streaming and synchronous wait polling; hosted MCP returns asynchronously.",
	},
	elnora_files_download: {
		cliOnly: ["outputFile"],
		reason: "CLI can write downloaded bytes directly to a local file path; remote MCP returns inline UTF-8/base64.",
	},
	elnora_files_upload: {
		cliOnly: ["filePath"],
		mcpOnly: ["fileSizeBytes"],
		reason: "CLI uploads a local file path end-to-end; remote MCP initiates a presigned upload from fileSizeBytes.",
	},
	elnora_files_uploadBatch: {
		cliOnly: ["concurrency", "filePaths", "folderId", "taskId"],
		mcpOnly: ["items"],
		reason: "CLI uploads local file paths with bounded concurrency; remote MCP batch-initiates from an items array.",
	},
};

/**
 * Map CLI command names (`elnora_<group>_<subName>`) to consolidated MCP tool + action pairs
 * so the parity auditor verifies 100% action-level coverage without forcing token-bloated 1:1 MCP tools.
 */
const CONSOLIDATED_CLI_TO_MCP: Record<string, { tool: string; action: string }> = {
	// Orgs export
	elnora_orgs_exportRequest: { tool: "elnora_orgs_export", action: "request" },
	elnora_orgs_exportStatus: { tool: "elnora_orgs_export", action: "status" },
	elnora_orgs_exportDownload: { tool: "elnora_orgs_export", action: "download" },
	// Credits + Usage + Limits -> elnora_credits_usage
	elnora_credits_balance: { tool: "elnora_credits_usage", action: "balance" },
	elnora_credits_notice: { tool: "elnora_credits_usage", action: "notice" },
	elnora_credits_orders: { tool: "elnora_credits_usage", action: "orders" },
	elnora_credits_topUpOptions: { tool: "elnora_credits_usage", action: "topUpOptions" },
	elnora_credits_billingDetails: { tool: "elnora_credits_usage", action: "billingDetails" },
	elnora_credits_autoTopUp: { tool: "elnora_credits_usage", action: "autoTopUp" },
	elnora_usage_summary: { tool: "elnora_credits_usage", action: "summary" },
	elnora_usage_events: { tool: "elnora_credits_usage", action: "events" },
	elnora_usage_eventsCsv: { tool: "elnora_credits_usage", action: "eventsCsv" },
	elnora_usage_query: { tool: "elnora_credits_usage", action: "query" },
	elnora_usage_queryCsv: { tool: "elnora_credits_usage", action: "queryCsv" },
	elnora_usage_activity: { tool: "elnora_credits_usage", action: "activity" },
	elnora_usage_activityCsv: { tool: "elnora_credits_usage", action: "activityCsv" },
	elnora_usage_activityRow: { tool: "elnora_credits_usage", action: "activityRow" },
	elnora_usage_meQuery: { tool: "elnora_credits_usage", action: "myQuery" },
	elnora_usage_meQueryCsv: { tool: "elnora_credits_usage", action: "myQueryCsv" },
	elnora_usage_meActivity: { tool: "elnora_credits_usage", action: "myActivity" },
	elnora_usage_meActivityCsv: { tool: "elnora_credits_usage", action: "myActivityCsv" },
	elnora_usage_meActivityRow: { tool: "elnora_credits_usage", action: "myActivityRow" },
	elnora_usage_money: { tool: "elnora_credits_usage", action: "money" },
	elnora_usage_views: { tool: "elnora_credits_usage", action: "views" },
	elnora_usage_createView: { tool: "elnora_credits_usage", action: "createView" },
	elnora_usage_updateView: { tool: "elnora_credits_usage", action: "updateView" },
	elnora_usage_deleteView: { tool: "elnora_credits_usage", action: "deleteView" },
	elnora_limits_get: { tool: "elnora_credits_usage", action: "limits" },
	elnora_limits_me: { tool: "elnora_credits_usage", action: "myLimits" },
	// Secrets -> elnora_secrets
	elnora_secrets_list: { tool: "elnora_secrets", action: "listOrg" },
	elnora_secrets_mine: { tool: "elnora_secrets", action: "listMine" },
};

const CONSOLIDATED_GROUPS = new Set(["routines", "skills", "sources", "connections", "models", "design", "bulk"]);

export function mapCliToConsolidated(cliName: string): { tool: string; action: string } | null {
	if (CONSOLIDATED_CLI_TO_MCP[cliName]) return CONSOLIDATED_CLI_TO_MCP[cliName];
	const m = /^elnora_([a-z]+)_(.+)$/.exec(cliName);
	if (m && CONSOLIDATED_GROUPS.has(m[1])) {
		return { tool: `elnora_${m[1]}`, action: m[2] };
	}
	return null;
}

export function buildCliToolList(): ToolInfo[] {
	const registry = buildRegistry();
	return registry
		.all()
		.filter((cmd) => cmd.annotations?.exposeInMcp !== false && !cmd.annotations?.internal)
		.map((cmd) => {
			const name = `elnora_${cmd.name.replace(/\./g, "_")}`;
			const jsonSchema = z.toJSONSchema(cmd.inputSchema as z.ZodType) as { properties?: Record<string, unknown> };
			const params = Object.keys(jsonSchema.properties ?? {})
				.filter((p) => !IGNORED_PARAMS.has(p))
				.sort();
			return { name, description: cmd.description, params };
		});
}

export function parseMcpServerSource(src: string): ToolInfo[] {
	const tools: ToolInfo[] = [];
	const toolRegex = /server\.registerTool\s*\(\s*"([^"]+)"\s*,\s*(\{[\s\S]*?\})\s*,\s*withGuard/g;

	let match: RegExpExecArray | null = toolRegex.exec(src);
	while (match !== null) {
		const name = match[1];
		const configBlock = match[2];
		const descMatch = configBlock.match(/description:\s*(?:"((?:\\.|[^"\\])*)"|`([^`]*)`)/);
		const description = (descMatch?.[1] ?? descMatch?.[2] ?? "").replace(/\\"/g, '"');
		const params = extractInputSchemaParams(configBlock);
		const actions = extractActionEnum(configBlock);
		tools.push({ name, description, params: params.sort(), ...(actions.length > 0 ? { actions } : {}) });
		match = toolRegex.exec(src);
	}

	return tools;
}

function extractActionEnum(configBlock: string): string[] {
	const m = /action:\s*z\.enum\(\[([\s\S]*?)\]\)/.exec(configBlock);
	if (!m) return [];
	return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

/**
 * Extract ONLY top-level parameter names from an `inputSchema: { ... }` object literal.
 * Tracks nesting depth across `{}`, `()`, `[]` and string/comment contexts so nested
 * `z.object({ ... })` fields inside array/object params are not falsely reported as
 * top-level tool parameters.
 */
function extractInputSchemaParams(configBlock: string): string[] {
	const anchor = configBlock.indexOf("inputSchema:");
	if (anchor === -1) return [];
	const openBrace = configBlock.indexOf("{", anchor);
	if (openBrace === -1) return [];

	let depth = 1;
	let i = openBrace + 1;
	while (i < configBlock.length && depth > 0) {
		const ch = configBlock[i];
		if (ch === "{") depth++;
		else if (ch === "}") depth--;
		i++;
	}
	const schemaBody = configBlock.slice(openBrace + 1, i - 1);

	const params: string[] = [];
	let nest = 0;
	let inQuote: string | null = null;
	let inLineComment = false;
	let inBlockComment = false;

	for (let pos = 0; pos < schemaBody.length; pos++) {
		const ch = schemaBody[pos];
		const next = schemaBody[pos + 1];

		if (inLineComment) {
			if (ch === "\n") inLineComment = false;
			continue;
		}
		if (inBlockComment) {
			if (ch === "*" && next === "/") {
				inBlockComment = false;
				pos++;
			}
			continue;
		}
		if (inQuote) {
			if (ch === "\\") {
				pos++;
			} else if (ch === inQuote) {
				inQuote = null;
			}
			continue;
		}
		if (ch === "/" && next === "/") {
			inLineComment = true;
			pos++;
			continue;
		}
		if (ch === "/" && next === "*") {
			inBlockComment = true;
			pos++;
			continue;
		}
		if (ch === '"' || ch === "'" || ch === "`") {
			inQuote = ch;
			continue;
		}

		if (nest === 0 && (pos === 0 || schemaBody[pos - 1] === "\n" || schemaBody[pos - 1] === ",")) {
			const slice = schemaBody.slice(pos);
			const km = /^[ \t]*(\w+)[ \t]*:[ \t]*(?:z\.|[a-zA-Z]+Schema)/.exec(slice);
			if (km) {
				if (!IGNORED_PARAMS.has(km[1]) && !params.includes(km[1])) {
					params.push(km[1]);
				}
				pos += km[0].length - 1;
				continue;
			}
		}

		if (ch === "{" || ch === "(" || ch === "[") nest++;
		else if (ch === "}" || ch === ")" || ch === "]") nest = Math.max(0, nest - 1);
	}

	return params;
}

export function parseMcpServerSibling(rootDir: string): ToolInfo[] {
	const tools: ToolInfo[] = [];
	for (const file of walkTsFiles(rootDir)) {
		const src = readFileSync(file, "utf-8");
		tools.push(...parseMcpServerSource(src));
	}
	return tools;
}

function walkTsFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) {
			out.push(...walkTsFiles(full));
		} else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) {
			out.push(full);
		}
	}
	return out;
}

export async function fetchLiveMcpTools(url: string, headers: Record<string, string> = {}): Promise<ToolInfo[]> {
	const response = await fetch(url, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			...headers,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
	});
	if (!response.ok) {
		throw new Error(`MCP server returned ${response.status} ${response.statusText}`);
	}
	const data = (await response.json()) as {
		result?: {
			tools: {
				name: string;
				description?: string;
				inputSchema?: { properties?: Record<string, { enum?: string[] }> };
			}[];
		};
	};
	const list = data.result?.tools ?? [];
	return list.map((t) => ({
		name: t.name,
		description: t.description ?? "",
		params: Object.keys(t.inputSchema?.properties ?? {})
			.filter((p) => !IGNORED_PARAMS.has(p))
			.sort(),
		actions: t.inputSchema?.properties?.action?.enum,
	}));
}

export function diffToolSets(cli: ToolInfo[], mcp: ToolInfo[]): Diff {
	const mcpByName = new Map(mcp.map((t) => [t.name, t]));
	const matchedMcp = new Set<string>();
	const missingInMcp: string[] = [];
	const paramMismatches: Diff["paramMismatches"] = [];
	const descriptionMismatches: Diff["descriptionMismatches"] = [];

	for (const c of cli) {
		if (CLI_LOCAL_FS_ONLY.has(c.name)) continue;
		const exact = mcpByName.get(c.name);
		if (exact) {
			matchedMcp.add(c.name);
			const allow = INTENTIONAL_PARAM_DIFFS[c.name];
			const allowCli = new Set(allow?.cliOnly ?? []);
			const allowMcp = new Set(allow?.mcpOnly ?? []);
			const cParams = c.params.filter((p) => !IGNORED_PARAMS.has(p) && !allowCli.has(p));
			const mParams = exact.params.filter((p) => !IGNORED_PARAMS.has(p) && !allowMcp.has(p));
			if (JSON.stringify([...cParams].sort()) !== JSON.stringify([...mParams].sort())) {
				paramMismatches.push({ tool: c.name, cli: cParams, mcp: mParams });
			}
			if (c.description !== exact.description) {
				descriptionMismatches.push({ tool: c.name, cli: c.description, mcp: exact.description });
			}
			continue;
		}
		const consolidated = mapCliToConsolidated(c.name);
		if (consolidated) {
			const target = mcpByName.get(consolidated.tool);
			if (target && (!target.actions || target.actions.includes(consolidated.action))) {
				matchedMcp.add(consolidated.tool);
				continue;
			}
		}
		missingInMcp.push(c.name);
	}

	const extraInMcp = mcp
		.filter((t) => !matchedMcp.has(t.name) && !STANDALONE_CLI_TO_MCP.has(t.name))
		.map((t) => t.name);

	return { missingInMcp, extraInMcp, paramMismatches, descriptionMismatches };
}

function parseArgs(argv: string[]): { siblingPath: string; liveUrl?: string; headers: Record<string, string> } {
	const args = {
		siblingPath: "../elnora-mcp-server",
		liveUrl: undefined as string | undefined,
		headers: {} as Record<string, string>,
	};
	for (let i = 0; i < argv.length; i++) {
		if ((argv[i] === "--sibling-path" || argv[i] === "--mcp-repo") && argv[i + 1]) {
			args.siblingPath = argv[i + 1];
			i++;
		} else if (argv[i] === "--live" && argv[i + 1]) {
			args.liveUrl = argv[i + 1];
			i++;
		} else if (argv[i] === "--header" && argv[i + 1]) {
			const [k, ...rest] = argv[i + 1].split(":");
			args.headers[k.trim()] = rest.join(":").trim();
			i++;
		}
	}
	return args;
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const cli = buildCliToolList();
	let mcp: ToolInfo[];
	if (args.liveUrl) {
		mcp = await fetchLiveMcpTools(args.liveUrl, args.headers);
	} else {
		const toolsDir = join(args.siblingPath, "src", "tools");
		mcp = parseMcpServerSibling(toolsDir);
	}

	const diff = diffToolSets(cli, mcp);
	const drift = diff.missingInMcp.length + diff.extraInMcp.length + diff.paramMismatches.length;

	console.log(`CLI commands (MCP-eligible): ${cli.length}`);
	console.log(`MCP tools registered:        ${mcp.length}`);
	console.log(`Missing in MCP:              ${diff.missingInMcp.length}`);
	for (const n of diff.missingInMcp) console.log(`  - ${n}`);
	console.log(`Extra in MCP (not in CLI):   ${diff.extraInMcp.length}`);
	for (const n of diff.extraInMcp) console.log(`  - ${n}`);
	console.log(`Parameter mismatches:        ${diff.paramMismatches.length}`);
	for (const m of diff.paramMismatches) {
		console.log(`  - ${m.tool}`);
		console.log(`      CLI: ${JSON.stringify(m.cli)}`);
		console.log(`      MCP: ${JSON.stringify(m.mcp)}`);
	}

	process.exit(drift > 0 ? 1 : 0);
}

const entryPoint = process.argv[1] ? new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href : "";
if (import.meta.url === entryPoint) {
	main().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
