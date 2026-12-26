/**
 * Built-in MCP server core — registers eligible ElnoraCommands as MCP tools
 * with dynamic per-request scope filtering and fail-closed scope enforcement.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CommandContext } from "../core/command.js";
import type { CommandRegistry } from "../core/registry.js";
import { ElnoraApiClient } from "../lib/client.js";
import { VERSION } from "../lib/config.js";
import { formatErrorPayload } from "../lib/errors.js";
import { normalizeScopes } from "../registry/scopes.js";

export interface McpRequestContext {
	apiKey?: string;
	bearerToken?: string;
	clientId: string;
	scopes: string[];
	signal?: AbortSignal;
}

/**
 * Resolve required OAuth/API-key scopes directly from `command.annotations.mcpScopes`
 * plus canonical conditional scope rules. Fails CLOSED (`null`) for any command missing
 * explicit `annotations.mcpScopes`.
 */
export function resolveCommandScopes(
	command: { name: string; group: string; annotations?: { mcpScopes?: readonly string[] } },
	params?: Record<string, unknown>,
): readonly string[] | null {
	if (command.group === "health") return command.annotations?.mcpScopes ?? [];
	const base = command.annotations?.mcpScopes ?? null;
	if (!base) return null; // fail closed

	// tasks.create with an initial message requires messages:write in addition to tasks:write,
	// plus stream/wait read scopes when awaiting the response.
	if (command.name === "tasks.create" && typeof params?.message === "string" && params.message.trim().length > 0) {
		const extra = ["messages:write"];
		if (params.stream === true) extra.push("tasks:read", "messages:read");
		else if (params.wait === true) extra.push("messages:read");
		return [...base, ...extra];
	}
	if (command.name === "tasks.get" && params?.includeMessages === true) {
		return [...base, "messages:read"];
	}
	if (command.name === "tasks.send") {
		if (params?.stream === true) return [...base, "tasks:read", "messages:read", "tasks:write"];
		if (params?.wait === true) return [...base, "messages:read"];
	}
	if (command.name === "tasks.stopAgents" && params !== undefined && !params.agent && !params.agentId) {
		return [...base, "tasks:read", "messages:read"];
	}
	return base;
}

function hasRequiredScopes(required: readonly string[] | null, granted: readonly string[]): boolean {
	if (required === null) return false; // fail closed for unmapped commands
	if (required.length === 0) return true;
	if (granted.includes("*")) return true;
	const normalized = new Set<string>(normalizeScopes(granted));
	return required.every((r) => normalized.has(r.toLowerCase()));
}

export function createElnoraServer(
	registry: CommandRegistry,
	getContext: () => McpRequestContext,
	transport: "http" | "stdio",
): McpServer {
	const server = new McpServer({ name: "elnora", version: VERSION });

	let grantedScopes: string[] | undefined;
	try {
		const ctx = getContext();
		if (ctx && Array.isArray(ctx.scopes)) {
			grantedScopes = ctx.scopes;
		}
	} catch {
		/* lazy test context */
	}

	for (const command of registry.all()) {
		if (command.annotations?.exposeInMcp === false) continue;
		if (command.annotations?.internal) continue;
		if (transport === "http" && command.annotations?.usesLocalFilesystem) continue;

		// Dynamic scope-filtered tools/list: hide tools the caller lacks scopes for (fail closed).
		const baseScopes = resolveCommandScopes(command);
		if (grantedScopes !== undefined && !hasRequiredScopes(baseScopes, grantedScopes)) {
			continue;
		}

		const toolName = `elnora_${command.name.replace(/\./g, "_")}`;

		server.registerTool(
			toolName,
			{
				title: toolName,
				description: command.description,
				inputSchema: command.inputSchema,
				annotations: {
					readOnlyHint: command.annotations?.readOnlyHint ?? false,
					destructiveHint: command.annotations?.destructiveHint ?? false,
					idempotentHint: command.annotations?.idempotentHint ?? false,
				},
			},
			async (params) => {
				try {
					const ctx = getContext();
					const requiredScopes = resolveCommandScopes(command, params as Record<string, unknown>);
					if (!hasRequiredScopes(requiredScopes, ctx.scopes)) {
						const normalized = new Set<string>(normalizeScopes(ctx.scopes));
						const missing = (requiredScopes ?? ["<unmapped>"]).filter((s) => !normalized.has(s.toLowerCase()));
						return {
							content: [
								{
									type: "text" as const,
									text: JSON.stringify({
										error: `Insufficient scope. Missing: ${missing.join(", ")}`,
										code: "FORBIDDEN",
									}),
								},
							],
							isError: true,
						};
					}

					const client = new ElnoraApiClient(ctx.apiKey ?? ctx.bearerToken ?? "");
					const input = command.inputSchema.parse(params);
					const commandCtx: CommandContext = {
						client,
						mcpApiKey: ctx.apiKey,
						signal: ctx.signal,
						profileName: "mcp",
						mode: "mcp",
						output: { format: "json", compact: true },
					};

					const result = await command.execute(input, commandCtx);
					return {
						content: [{ type: "text" as const, text: JSON.stringify(result) }],
					};
				} catch (error) {
					const payload = formatErrorPayload(error instanceof Error ? error : new Error(String(error)));
					return {
						content: [{ type: "text" as const, text: JSON.stringify(payload) }],
						isError: true,
					};
				}
			},
		);
	}

	return server;
}
