/**
 * MCP parity audit — compares CLI command registry against elnora-mcp-server tools,
 * reading consolidated `mcpGroup` and `hostedMcpExcluded` metadata directly from the
 * canonical CommandRegistry (single source of truth, zero hardcoded command maps).
 *
 * Usage:
 *   tsx scripts/audit-mcp-parity.ts --sibling-path ../elnora-mcp-server
 *   tsx scripts/audit-mcp-parity.ts --live http://localhost:3160/mcp --header "X-API-Key: $KEY"
 *
 * Exit 0 if parity is clean, exit 1 on drift.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { buildRegistry } from "../src/core/build-registry.js";
import { getMcpToolDescriptor } from "../src/registry/index.js";

export interface ToolInfo {
	name: string;
	description: string;
	params: string[];
	actions?: string[];
	mcpGroup?: { tool: string; action: string };
	hostedMcpExcluded?: boolean;
}

export interface Diff {
	missingInMcp: string[];
	extraInMcp: string[];
	paramMismatches: { tool: string; cli: string[]; mcp: string[] }[];
	descriptionMismatches: { tool: string; cli: string; mcp: string }[];
}

const IGNORED_PARAMS = new Set(["compact", "fields"]);
// Standalone CLI commands (wired directly to Commander, not CommandRegistry) that also expose MCP tools.
const STANDALONE_CLI_TO_MCP = new Set(["elnora_whoami"]);

let cachedGroupMap: Map<string, { tool: string; action: string }> | undefined;

function getRegistryGroupMap(): Map<string, { tool: string; action: string }> {
	if (!cachedGroupMap) {
		cachedGroupMap = new Map();
		for (const cmd of buildRegistry().all()) {
			if (cmd.annotations?.mcpGroup) {
				const cliName = `elnora_${cmd.name.replace(/\./g, "_")}`;
				cachedGroupMap.set(cliName, {
					tool: cmd.annotations.mcpGroup.tool,
					action: cmd.annotations.mcpGroup.action,
				});
			}
		}
	}
	return cachedGroupMap;
}

export function mapCliToConsolidated(cliName: string): { tool: string; action: string } | null {
	return getRegistryGroupMap().get(cliName) ?? null;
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
			return {
				name,
				description: cmd.description,
				params,
				...(cmd.annotations?.mcpGroup
					? {
							mcpGroup: {
								tool: cmd.annotations.mcpGroup.tool,
								action: cmd.annotations.mcpGroup.action,
							},
						}
					: {}),
				...(cmd.annotations?.hostedMcpExcluded ? { hostedMcpExcluded: true } : {}),
			};
		});
}

export function parseMcpServerSource(src: string): ToolInfo[] {
	const tools: ToolInfo[] = [];
	const seen = new Set<string>();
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
		seen.add(name);
		match = toolRegex.exec(src);
	}

	const catalogRegex = /registerFromCatalog\s*\(\s*server\s*,\s*"([^"]+)"/g;
	let cMatch: RegExpExecArray | null = catalogRegex.exec(src);
	while (cMatch !== null) {
		const name = cMatch[1];
		if (!seen.has(name)) {
			const descriptor = getMcpToolDescriptor(name);
			if (descriptor) {
				const jsonSchema = z.toJSONSchema(descriptor.inputSchema) as {
					properties?: Record<string, { enum?: string[] }>;
				};
				const params = Object.keys(jsonSchema.properties ?? {})
					.filter((p) => !IGNORED_PARAMS.has(p))
					.sort();
				const actions = descriptor.actions
					? [...descriptor.actions]
					: jsonSchema.properties?.action?.enum;
				tools.push({
					name,
					description: descriptor.description,
					params,
					...(actions && actions.length > 0 ? { actions } : {}),
				});
			} else {
				tools.push({ name, description: "", params: [] });
			}
			seen.add(name);
		}
		cMatch = catalogRegex.exec(src);
	}

	return tools;
}

function extractActionEnum(configBlock: string): string[] {
	const m = /action:\s*z\.enum\(\[([\s\S]*?)\]\)/.exec(configBlock);
	if (!m) return [];
	return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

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
		if (c.hostedMcpExcluded) continue;
		const exact = mcpByName.get(c.name);
		if (exact) {
			matchedMcp.add(c.name);
			const cParams = c.params.filter((p) => !IGNORED_PARAMS.has(p));
			const mParams = exact.params.filter((p) => !IGNORED_PARAMS.has(p));
			if (JSON.stringify([...cParams].sort()) !== JSON.stringify([...mParams].sort())) {
				paramMismatches.push({ tool: c.name, cli: cParams, mcp: mParams });
			}
			if (c.description !== exact.description) {
				descriptionMismatches.push({ tool: c.name, cli: c.description, mcp: exact.description });
			}
			continue;
		}
		const consolidated = c.mcpGroup ?? mapCliToConsolidated(c.name);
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
		if (argv[i] === "--sibling-path" && argv[i + 1]) {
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
	const drift = diff.missingInMcp.length + diff.extraInMcp.length;

	console.log(`CLI commands (MCP-eligible): ${cli.length}`);
	console.log(`MCP tools registered:        ${mcp.length}`);
	console.log(`Missing in MCP:              ${diff.missingInMcp.length}`);
	for (const n of diff.missingInMcp) console.log(`  - ${n}`);
	console.log(`Extra in MCP (not in CLI):   ${diff.extraInMcp.length}`);
	for (const n of diff.extraInMcp) console.log(`  - ${n}`);

	process.exit(drift > 0 ? 1 : 0);
}

const entryPoint = process.argv[1] ? new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href : "";
if (import.meta.url === entryPoint) {
	main().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
