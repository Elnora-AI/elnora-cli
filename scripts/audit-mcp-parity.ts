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
import { join, sep } from "node:path";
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
	paramMismatches: { tool: string; cli: string[]; mcp: string[]; cliOnly: string[]; mcpOnly: string[] }[];
	descriptionMismatches: { tool: string; cli: string; mcp: string }[];
}

const IGNORED_PARAMS = new Set(["compact", "fields"]);
// Standalone CLI commands exposed as MCP tools (e.g. `elnora whoami` -> `elnora_whoami`)
const STANDALONE_CLI_TO_MCP = new Set(["elnora_whoami"]);
// CLI-only local filesystem bulk commands that have inline MCP equivalents (`filesUploadContent`)
const CLI_LOCAL_FS_ONLY = new Set(["elnora_bulk_filesUpload", "elnora_bulk_filesDownload"]);

/**
 * Parameters that only one side has on purpose, by MCP tool. Only the named ones may differ,
 * and only on the side they are listed for. Each entry says why.
 */
const ALLOWED_PARAM_DIFFERENCES: Record<string, { cli?: string[]; mcp?: string[] }> = {
	// The CLI writes the answer to a local file.
	elnora_files_download: { cli: ["outputFile"] },
	elnora_files_content: { cli: ["outputFile"] },
	elnora_files_versionContent: { cli: ["outputFile"] },
	elnora_tasks_attachmentContent: { cli: ["outputFile"] },
	elnora_orgs_export: { cli: ["outputFile"] },
	// The CLI can wait for the reply; the MCP server returns at once.
	elnora_tasks_create: { cli: ["stream", "timeout", "wait"] },
	elnora_tasks_send: { cli: ["stream", "timeout", "wait"] },
	// The CLI reads local files; an MCP client names the file and sends the bytes itself.
	elnora_files_upload: { cli: ["filePath"], mcp: ["fileSizeBytes"] },
	elnora_files_uploadBatch: { cli: ["concurrency", "filePaths", "folderId", "taskId"], mcp: ["items"] },
	elnora_design: { cli: ["filePath"] },
	// Structured values are JSON text on a command line.
	elnora_skills: { cli: ["checksJson", "paramsJson"], mcp: ["checks", "params"] },
	// The same, and the MCP server filters the provider registry to keep answers short.
	elnora_connections: { cli: ["headersJson"], mcp: ["category", "headers", "q"] },
	// Filters that keep the model list short for an agent.
	elnora_models: { mcp: ["author", "enabledOnly", "q"] },
	// Pairs are text on a command line, `dryRun` is a CLI preview, and `uploads` belongs to the
	// inline `filesUploadContent`, which stands in for the local file commands.
	elnora_bulk: { cli: ["dryRun", "pairs"], mcp: ["unsharePairs", "uploads"] },
	// Legacy no-op flags kept on CLI for older scripts; the platform always returns all versions.
	elnora_files_versions: { cli: ["page", "pageSize"] },
	// CSV to a local file, JSON text, and one `id` in MCP for both kinds of id.
	elnora_credits_usage: { cli: ["outputFile", "queryJson", "rowId", "viewId"], mcp: ["id", "querySpec"] },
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

/** `scopeTable` is the source of the server's `scope-guard.ts`, where `actionsOf("tool")` takes its actions from. */
export function parseMcpServerSource(src: string, scopeTable = ""): ToolInfo[] {
	const tools: ToolInfo[] = [];
	const toolRegex = /server\.registerTool\s*\(\s*"([^"]+)"\s*,\s*(\{[\s\S]*?\})\s*,\s*withGuard/g;

	let match: RegExpExecArray | null = toolRegex.exec(src);
	while (match !== null) {
		const name = match[1];
		const configBlock = match[2];
		const descMatch = configBlock.match(/description:\s*(?:"((?:\\.|[^"\\])*)"|`([^`]*)`)/);
		const description = (descMatch?.[1] ?? descMatch?.[2] ?? "").replace(/\\"/g, '"');
		const params = extractInputSchemaParams(configBlock);
		const actions = extractActionEnum(configBlock, scopeTable);
		tools.push({ name, description, params: params.sort(), ...(actions.length > 0 ? { actions } : {}) });
		match = toolRegex.exec(src);
	}

	return tools;
}

function extractActionEnum(configBlock: string, scopeTable: string): string[] {
	const fromTable = /action:\s*z\.enum\(actionsOf\("([^"]+)"\)\)/.exec(configBlock);
	if (fromTable) {
		const actions = new RegExp(`\\n {2}${fromTable[1]}: \\{\\n([\\s\\S]*?)\\n {2}\\},`).exec(scopeTable);
		if (!actions) throw new Error(`No action table for ${fromTable[1]} in the MCP server's scope-guard.ts.`);
		return [...actions[1].matchAll(/^ {4}(\w+):/gm)].map((x) => x[1]);
	}
	const m = /action:\s*z\.enum\(\[([\s\S]*?)\]\)/.exec(configBlock);
	if (!m) return [];
	return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

function extractInputSchemaParams(configBlock: string): string[] {
	const anchor = configBlock.indexOf("inputSchema:");
	if (anchor === -1) return [];
	const openBrace = configBlock.indexOf("{", anchor);
	if (openBrace === -1) return [];

	// Keep the top level only: fields inside a parameter are not parameters of the tool.
	let schemaBody = "";
	let depth = 1;
	for (let i = openBrace + 1; i < configBlock.length && depth > 0; i++) {
		const ch = configBlock[i];
		if (ch === "{") depth++;
		else if (ch === "}") depth--;
		else if (depth === 1) schemaBody += ch;
	}

	const params: string[] = [];
	const paramRegex = /^\s*(\w+)\s*:\s*(?:z\.|[a-zA-Z]+Schema)/gm;
	let pm: RegExpExecArray | null = paramRegex.exec(schemaBody);
	while (pm !== null) {
		if (!IGNORED_PARAMS.has(pm[1])) {
			params.push(pm[1]);
		}
		pm = paramRegex.exec(schemaBody);
	}
	return params;
}

export function parseMcpServerSibling(rootDir: string): ToolInfo[] {
	const tools: ToolInfo[] = [];
	const files = walkTsFiles(rootDir);
	const table = files.find((file) => file.endsWith(`${sep}scope-guard.ts`));
	const scopeTable = table ? readFileSync(table, "utf-8") : "";
	for (const file of files) {
		const src = readFileSync(file, "utf-8");
		tools.push(...parseMcpServerSource(src, scopeTable));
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
	// A combined tool gets the parameters of all its commands together.
	const cliParamsByTool = new Map<string, string[]>();
	const addCliParams = (tool: string, params: string[]) =>
		cliParamsByTool.set(tool, [...new Set([...(cliParamsByTool.get(tool) ?? []), ...params])]);
	const missingInMcp: string[] = [];
	const paramMismatches: Diff["paramMismatches"] = [];
	const descriptionMismatches: Diff["descriptionMismatches"] = [];

	for (const c of cli) {
		if (CLI_LOCAL_FS_ONLY.has(c.name)) continue;
		const exact = mcpByName.get(c.name);
		if (exact) {
			addCliParams(c.name, c.params);
			if (c.description !== exact.description) {
				descriptionMismatches.push({ tool: c.name, cli: c.description, mcp: exact.description });
			}
			continue;
		}
		const consolidated = mapCliToConsolidated(c.name);
		if (consolidated) {
			const target = mcpByName.get(consolidated.tool);
			if (target && (!target.actions || target.actions.includes(consolidated.action))) {
				addCliParams(consolidated.tool, c.params);
				continue;
			}
		}
		missingInMcp.push(c.name);
	}

	for (const t of mcp) {
		const cliParams = cliParamsByTool.get(t.name)?.filter((p) => !IGNORED_PARAMS.has(p));
		if (!cliParams) continue;
		const mcpParams = t.params.filter((p) => !IGNORED_PARAMS.has(p) && !(t.actions && p === "action"));
		const allowed = ALLOWED_PARAM_DIFFERENCES[t.name];
		const cliOnly = cliParams.filter((p) => !mcpParams.includes(p) && !allowed?.cli?.includes(p));
		const mcpOnly = mcpParams.filter((p) => !cliParams.includes(p) && !allowed?.mcp?.includes(p));
		if (cliOnly.length + mcpOnly.length > 0) {
			paramMismatches.push({ tool: t.name, cli: cliParams, mcp: mcpParams, cliOnly, mcpOnly });
		}
	}

	const extraInMcp = mcp
		.filter((t) => !cliParamsByTool.has(t.name) && !STANDALONE_CLI_TO_MCP.has(t.name))
		.map((t) => t.name);

	return { missingInMcp, extraInMcp, paramMismatches, descriptionMismatches };
}

/** Different descriptions do not count: many are worded for their own side. */
export function countDrift(diff: Diff): number {
	return diff.missingInMcp.length + diff.extraInMcp.length + diff.paramMismatches.length;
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

	console.log(`CLI commands (MCP-eligible): ${cli.length}`);
	console.log(`MCP tools registered:        ${mcp.length}`);
	console.log(`Missing in MCP:              ${diff.missingInMcp.length}`);
	for (const n of diff.missingInMcp) console.log(`  - ${n}`);
	console.log(`Extra in MCP (not in CLI):   ${diff.extraInMcp.length}`);
	for (const n of diff.extraInMcp) console.log(`  - ${n}`);
	console.log(`Parameter mismatches:        ${diff.paramMismatches.length}`);
	for (const m of diff.paramMismatches) {
		console.log(`  - ${m.tool}`);
		console.log(`      only in CLI: ${JSON.stringify(m.cliOnly)}`);
		console.log(`      only in MCP: ${JSON.stringify(m.mcpOnly)}`);
	}

	process.exit(countDrift(diff) > 0 ? 1 : 0);
}

const entryPoint = process.argv[1] ? new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href : "";
if (import.meta.url === entryPoint) {
	main().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
