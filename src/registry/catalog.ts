/**
 * Canonical 131-tool Elnora MCP Capability Registry, scope resolution,
 * output-cap lookup, and ATIF-v1.7 tool definition exporter.
 *
 * Zero CLI dependencies — depends strictly on `zod` (peer/external).
 */

import { z } from "zod";
import { CONSOLIDATED_TOOL_SPECS } from "./catalog-consolidated.js";
import { CORE_TOOL_SPECS } from "./catalog-core.js";
import {
	type AtifExportOptions,
	type AtifToolDefinition,
	DEFAULT_MAX_OUTPUT_CHARS,
	type McpToolCatalogOptions,
	type McpToolDescriptor,
	materializeToolDescriptor,
	type RawToolSpec,
} from "./catalog-types.js";
import { normalizeScopes, type SupportedScope } from "./scopes.js";

const ALL_RAW_SPECS: readonly RawToolSpec[] = [...CORE_TOOL_SPECS, ...CONSOLIDATED_TOOL_SPECS];

const RAW_SPECS_BY_NAME: ReadonlyMap<string, RawToolSpec> = new Map(ALL_RAW_SPECS.map((spec) => [spec.name, spec]));

/** Base required scopes for every registered MCP tool (131 entries). */
export const TOOL_SCOPES: Readonly<Record<string, readonly SupportedScope[]>> = Object.freeze(
	Object.fromEntries(ALL_RAW_SPECS.map((spec) => [spec.name, Object.freeze([...spec.scopes])])),
);

/** Per-action required scopes for every consolidated domain action tool (10 entries). */
export const TOOL_ACTION_SCOPES: Readonly<Record<string, Readonly<Record<string, readonly SupportedScope[]>>>> =
	Object.freeze(
		Object.fromEntries(
			CONSOLIDATED_TOOL_SPECS.filter((spec) => spec.actionScopes !== undefined).map((spec) => [
				spec.name,
				Object.freeze(
					Object.fromEntries(
						Object.entries(spec.actionScopes ?? {}).map(([action, scopes]) => [action, Object.freeze([...scopes])]),
					),
				),
			]),
		),
	);

/**
 * Build the complete catalog of 131 flat `z.object` MCP tool descriptors.
 * Consolidated domain tools also carry strict per-action `actionSchemas` for
 * dispatch-time validation.
 */
export function buildMcpToolCatalog(options?: McpToolCatalogOptions): McpToolDescriptor[] {
	return ALL_RAW_SPECS.map((spec) => materializeToolDescriptor(spec, options));
}

/** Look up a single MCP tool descriptor by name, or `undefined` if unregistered. */
export function getMcpToolDescriptor(toolName: string, options?: McpToolCatalogOptions): McpToolDescriptor | undefined {
	const spec = RAW_SPECS_BY_NAME.get(toolName);
	return spec ? materializeToolDescriptor(spec, options) : undefined;
}

function hasWildcard(scopes: readonly string[]): boolean {
	return scopes.some((s) => s.trim() === "*");
}

function satisfiesAll(required: readonly string[], granted: ReadonlySet<string>): boolean {
	return required.every((scope) => granted.has(scope));
}

/**
 * Resolve the exact required scopes for a specific MCP tool invocation, including:
 * - Per-action scopes on all 10 consolidated domain tools (fail-closed on invalid/prototype actions)
 * - Conditional scopes:
 *   - `elnora_tasks_create` with non-empty `message` (+ `messages:write`; + stream/wait reads when requested)
 *   - `elnora_tasks_get` with `includeMessages === true` (+ `messages:read`)
 *   - `elnora_tasks_send` with `stream` / `wait` reads when requested
 *   - `elnora_tasks_stopAgents` without `agentId` (or CLI `agent`) (+ `tasks:read`, `messages:read`)
 *
 * Returns `undefined` when the tool is unregistered or a consolidated action is invalid (fail-closed).
 */
export function resolveRequiredScopes(
	toolName: string,
	params?: Record<string, unknown>,
): SupportedScope[] | undefined {
	if (!Object.hasOwn(TOOL_SCOPES, toolName)) return undefined;
	const base = TOOL_SCOPES[toolName];

	if (Object.hasOwn(TOOL_ACTION_SCOPES, toolName)) {
		const actionMap = TOOL_ACTION_SCOPES[toolName];
		const action = typeof params?.action === "string" ? params.action : "";
		if (!Object.hasOwn(actionMap, action)) {
			return undefined;
		}
		return [...actionMap[action]];
	}

	if (toolName === "elnora_tasks_get" && params?.includeMessages === true) {
		return [...base, "messages:read"];
	}

	if (toolName === "elnora_tasks_create" && typeof params?.message === "string" && params.message.trim().length > 0) {
		const extra: SupportedScope[] = ["messages:write"];
		if (params.stream === true) extra.push("tasks:read", "messages:read");
		else if (params.wait === true) extra.push("messages:read");
		return [...base, ...extra];
	}

	if (toolName === "elnora_tasks_send") {
		if (params?.stream === true) return [...base, "tasks:read", "messages:read", "tasks:write"];
		if (params?.wait === true) return [...base, "messages:read"];
	}

	if (toolName === "elnora_tasks_stopAgents") {
		const hasAgent =
			(typeof params?.agentId === "string" && params.agentId.trim().length > 0) ||
			(typeof params?.agent === "string" && params.agent.trim().length > 0);
		if (!hasAgent) {
			return [...base, "tasks:read", "messages:read"];
		}
	}

	return [...base];
}

/**
 * Determine whether a tool should appear in `tools/list` for a caller's granted scopes.
 * - Single-purpose tools: visible iff all scopes in `TOOL_SCOPES[toolName]` are granted.
 * - Consolidated action tools: visible iff the caller satisfies AT LEAST ONE action's scopes.
 * - Unregistered tools: never visible (fail-closed).
 */
export function isToolVisibleForScopes(toolName: string, grantedScopes: readonly string[]): boolean {
	if (!Object.hasOwn(TOOL_SCOPES, toolName)) return false;
	const baseRequired = TOOL_SCOPES[toolName];
	if (baseRequired.length === 0) return true;
	if (hasWildcard(grantedScopes)) return true;

	const granted = new Set<string>(normalizeScopes(grantedScopes));
	if (Object.hasOwn(TOOL_ACTION_SCOPES, toolName)) {
		const actionMap = TOOL_ACTION_SCOPES[toolName];
		return Object.values(actionMap).some((req) => satisfiesAll(req, granted));
	}
	return satisfiesAll(baseRequired, granted);
}

/**
 * Check whether `grantedScopes` satisfy the exact required scopes for a tool invocation.
 * Returns missing scopes (`[]` when authorized; fail-closed sentinel for unregistered tool/action).
 */
export function checkToolScopes(
	toolName: string,
	grantedScopes: readonly string[],
	params?: Record<string, unknown>,
): string[] {
	const required = resolveRequiredScopes(toolName, params);
	if (!required) {
		return [`tool_not_registered:${toolName}`];
	}
	if (required.length === 0) return [];
	if (hasWildcard(grantedScopes)) return [];
	const granted = new Set<string>(normalizeScopes(grantedScopes));
	return required.filter((s) => !granted.has(s));
}

/**
 * Resolve the maximum serialized output character budget for a tool invocation.
 * Preserves the 8 MB cap for `elnora_files_download`, `elnora_orgs_export(action="download")`,
 * and `elnora_credits_usage` CSV export actions; returns `100_000` for all other calls.
 */
export function resolveMaxOutputChars(toolName: string, params?: Record<string, unknown>): number {
	const spec = RAW_SPECS_BY_NAME.get(toolName);
	if (!spec || spec.maxOutputChars === undefined) {
		return DEFAULT_MAX_OUTPUT_CHARS;
	}
	if (spec.maxOutputCharsActions && spec.maxOutputCharsActions.length > 0) {
		const action = typeof params?.action === "string" ? params.action : "";
		return spec.maxOutputCharsActions.includes(action) ? spec.maxOutputChars : DEFAULT_MAX_OUTPUT_CHARS;
	}
	return spec.maxOutputChars;
}

/**
 * Export clean ATIF-v1.7 `agent.tool_definitions` JSON Schema definitions
 * (`{ name, description, parameters }`) for evaluation and trajectory harnesses.
 *
 * Every exported tool has a flat `type: "object"` JSON Schema with `$schema` stripped
 * and zero top-level `oneOf` / `anyOf` unions.
 */
export function exportAtifToolDefinitions(options?: AtifExportOptions): AtifToolDefinition[] {
	const catalog = buildMcpToolCatalog({ includeOutputOptions: options?.includeOutputOptions });
	const filtered = options?.scopes
		? catalog.filter((tool) => isToolVisibleForScopes(tool.name, options.scopes ?? []))
		: catalog;

	return filtered.map((tool) => {
		const jsonSchema = z.toJSONSchema(tool.inputSchema) as Record<string, unknown>;
		delete jsonSchema.$schema;
		return {
			name: tool.name,
			description: tool.description,
			parameters: jsonSchema,
		};
	});
}
