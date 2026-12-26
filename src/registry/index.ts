/**
 * `@elnora-ai/cli/registry` — Canonical zero-CLI-dependency Elnora Capability Registry.
 *
 * Exports:
 * - Canonical 28-scope OAuth/API-key catalog (`ALL_SCOPES`, `CORE_SCOPES`, `normalizeScopes`, ...)
 * - Narrow `CapabilityClient` transport interface shared by CLI (`fetch`) and hosted MCP (`axios`)
 * - Complete 131-tool flat `z.object` MCP catalog (`buildMcpToolCatalog`) with strict per-action
 *   `actionSchemas`, `TOOL_SCOPES`, `TOOL_ACTION_SCOPES`, `resolveRequiredScopes`,
 *   `isToolVisibleForScopes`, `resolveMaxOutputChars`, and `sensitiveParams`
 * - ATIF-v1.7 `agent.tool_definitions` JSON Schema exporter (`exportAtifToolDefinitions`)
 */

export {
	buildMcpToolCatalog,
	checkToolScopes,
	exportAtifToolDefinitions,
	getMcpToolDescriptor,
	isToolVisibleForScopes,
	resolveMaxOutputChars,
	resolveRequiredScopes,
	TOOL_ACTION_SCOPES,
	TOOL_SCOPES,
} from "./catalog.js";
export {
	type ApiRouteDescriptor,
	type AtifExportOptions,
	type AtifToolDefinition,
	BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS,
	classifySensitiveParam,
	DEFAULT_MAX_OUTPUT_CHARS,
	extractSensitiveParams,
	type McpToolAnnotations,
	type McpToolCatalogOptions,
	type McpToolDescriptor,
	OUTPUT_OPTIONS_SHAPE,
	SENSITIVE_PARAM_CLASSIFICATION,
	type SensitiveParamKind,
} from "./catalog-types.js";
export type {
	BoundedDownloadOptions,
	BoundedDownloadResult,
	CapabilityClient,
	CapabilityRequestOptions,
	HttpMethod,
} from "./client.js";
export {
	ALL_SCOPES,
	CORE_SCOPES,
	HOSTED_CLIENT_ALLOWED_SCOPES,
	LEGACY_SCOPE_ALIASES,
	normalizeScopes,
	READ_ONLY_SCOPES,
	SCOPE_DESCRIPTIONS,
	SENSITIVE_SCOPES,
	type SupportedScope,
} from "./scopes.js";
