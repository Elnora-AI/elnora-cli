/**
 * Shared types, output-option fragments, and sensitive-parameter classification
 * for the canonical Elnora Capability Registry.
 */

import { z } from "zod";
import type { HttpMethod } from "./client.js";
import type { SupportedScope } from "./scopes.js";

/** Standard MCP response size ceiling (100K chars). */
export const DEFAULT_MAX_OUTPUT_CHARS = 100_000;

/** Expanded ceiling (8 MB) for bounded binary/archive/CSV download tools. */
export const BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS = 8 * 1024 * 1024;

export interface ApiRouteDescriptor {
	method: HttpMethod;
	/** Canonical `/api/v1`-relative route template (or `/health`). */
	path: string;
}

export interface McpToolAnnotations {
	readOnlyHint: boolean;
	destructiveHint: boolean;
	idempotentHint: boolean;
	openWorldHint: boolean;
}

export type SensitiveParamKind = "content" | "pii" | "array";

export interface McpToolDescriptor {
	name: string;
	title: string;
	group: string;
	description: string;
	/** Always a flat `z.object(...)` schema (never a top-level union / `oneOf`). */
	inputSchema: z.ZodObject<z.ZodRawShape>;
	/** Per-action strict Zod validators for consolidated domain action tools. */
	actionSchemas?: Readonly<Record<string, z.ZodObject<z.ZodRawShape>>>;
	/** Base required scopes (for consolidated tools, the primary read/default scope; exact scopes live in `actionScopes`). */
	scopes: readonly SupportedScope[];
	/** Per-action required scopes for consolidated domain action tools. */
	actionScopes?: Readonly<Record<string, readonly SupportedScope[]>>;
	annotations: McpToolAnnotations;
	/** Platform API route(s) exercised by this tool (for manifest sync verification). */
	apiRoutes: readonly ApiRouteDescriptor[];
	/** Per-action Platform API route(s) for consolidated domain action tools. */
	actionApiRoutes?: Readonly<Record<string, readonly ApiRouteDescriptor[]>>;
	/** Corresponding CLI command name(s) in dot notation (e.g. `tasks.create`, `routines.list`). */
	cliCommands: readonly string[];
	/** Optional output character ceiling override (e.g. 8 MB for binary/CSV downloads). */
	maxOutputChars?: number;
	/** When set on a consolidated tool, `maxOutputChars` applies specifically to these actions. */
	maxOutputCharsActions?: readonly string[];
	/** Input field names containing free-text, PII, secrets, or bulk user payloads for audit-log redaction. */
	sensitiveParams: readonly string[];
}

export interface AtifToolDefinition {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
}

export interface McpToolCatalogOptions {
	/** Include standard `compact` and `fields` output options in `inputSchema` (default: true). */
	includeOutputOptions?: boolean;
}

export interface AtifExportOptions {
	/** Optional granted scopes to filter exported tool definitions (defaults to all 131 tools). */
	scopes?: readonly string[];
	/** Include `compact` and `fields` output options in JSON Schema parameters (default: true). */
	includeOutputOptions?: boolean;
}

/** Shared output option schema fragment attached to every MCP tool. */
export const OUTPUT_OPTIONS_SHAPE = {
	compact: z.boolean().optional().describe("Strip null/empty values (default true). Pass false for full raw JSON."),
	fields: z.string().optional().describe("Comma-separated fields to keep (e.g. 'id,name,status')."),
} as const;

/** Normalized (lowercase, underscore-stripped) sensitive parameter sets for audit-log redaction. */
export const SENSITIVE_PARAM_CLASSIFICATION: Readonly<{
	content: ReadonlySet<string>;
	pii: ReadonlySet<string>;
	array: ReadonlySet<string>;
}> = {
	content: new Set([
		"content",
		"message",
		"description",
		"initialmessage",
		"query",
		"q",
		"data",
		"instructions",
		"queryspec",
		"queryjson",
		"params",
		"paramsjson",
		"checksjson",
		"note",
		"commandhint",
		"code",
		"opsjson",
		"reason",
		"title",
	]),
	pii: new Set([
		"email",
		"firstname",
		"lastname",
		"token",
		"platformtoken",
		"platformrefreshtoken",
		"refreshtoken",
		"clientsecret",
		"apikey",
		"headers",
		"headersjson",
		"secret",
		"secretid",
		"password",
		"authorization",
		"xservicekey",
		"servicekey",
		"link",
		"url",
		"displayname",
	]),
	array: new Set([
		"fileids",
		"filerefs",
		"contextfileids",
		"scopes",
		"edits",
		"items",
		"itemsjson",
		"ids",
		"files",
		"filepaths",
		"allowedtools",
		"uploads",
		"ops",
		"checks",
		"unsharepairs",
		"pairs",
		"tags",
	]),
};

/** Classify an input parameter name for structured audit-log redaction, or return `null` if safe to log verbatim. */
export function classifySensitiveParam(paramName: string): SensitiveParamKind | null {
	const normalized = paramName.toLowerCase().replaceAll("_", "");
	if (SENSITIVE_PARAM_CLASSIFICATION.pii.has(normalized)) return "pii";
	if (SENSITIVE_PARAM_CLASSIFICATION.content.has(normalized)) return "content";
	if (SENSITIVE_PARAM_CLASSIFICATION.array.has(normalized)) return "array";
	return null;
}

/** Derive the sorted list of sensitive parameter names for a Zod object schema plus any explicit overrides. */
export function extractSensitiveParams(shape: z.ZodRawShape, explicit?: readonly string[]): readonly string[] {
	const out = new Set<string>(explicit ?? []);
	for (const key of Object.keys(shape)) {
		if (classifySensitiveParam(key) !== null) {
			out.add(key);
		}
	}
	return [...out].sort();
}

export interface RawToolSpec {
	name: string;
	group: string;
	description: string;
	shape: z.ZodRawShape;
	actionShapes?: Record<string, z.ZodRawShape>;
	scopes: readonly SupportedScope[];
	actionScopes?: Readonly<Record<string, readonly SupportedScope[]>>;
	annotations?: Partial<McpToolAnnotations>;
	apiRoutes: readonly ApiRouteDescriptor[];
	actionApiRoutes?: Readonly<Record<string, readonly ApiRouteDescriptor[]>>;
	cliCommands: readonly string[];
	maxOutputChars?: number;
	maxOutputCharsActions?: readonly string[];
	sensitiveParams?: readonly string[];
}

export function materializeToolDescriptor(spec: RawToolSpec, options?: McpToolCatalogOptions): McpToolDescriptor {
	const includeOutput = options?.includeOutputOptions !== false;
	const fullShape: z.ZodRawShape = includeOutput ? { ...spec.shape, ...OUTPUT_OPTIONS_SHAPE } : { ...spec.shape };
	const inputSchema = z.object(fullShape);

	let actionSchemas: Record<string, z.ZodObject<z.ZodRawShape>> | undefined;
	if (spec.actionShapes) {
		actionSchemas = {};
		for (const [action, aShape] of Object.entries(spec.actionShapes)) {
			const merged: z.ZodRawShape = includeOutput
				? { action: z.literal(action), ...aShape, ...OUTPUT_OPTIONS_SHAPE }
				: { action: z.literal(action), ...aShape };
			actionSchemas[action] = z.object(merged);
		}
	}

	return {
		name: spec.name,
		title: spec.name,
		group: spec.group,
		description: spec.description,
		inputSchema,
		...(actionSchemas ? { actionSchemas } : {}),
		scopes: [...spec.scopes],
		...(spec.actionScopes ? { actionScopes: spec.actionScopes } : {}),
		annotations: {
			readOnlyHint: spec.annotations?.readOnlyHint ?? false,
			destructiveHint: spec.annotations?.destructiveHint ?? false,
			idempotentHint: spec.annotations?.idempotentHint ?? false,
			openWorldHint: spec.annotations?.openWorldHint ?? true,
		},
		apiRoutes: spec.apiRoutes,
		...(spec.actionApiRoutes ? { actionApiRoutes: spec.actionApiRoutes } : {}),
		cliCommands: spec.cliCommands,
		...(spec.maxOutputChars !== undefined ? { maxOutputChars: spec.maxOutputChars } : {}),
		...(spec.maxOutputCharsActions ? { maxOutputCharsActions: spec.maxOutputCharsActions } : {}),
		sensitiveParams: extractSensitiveParams(spec.shape, spec.sensitiveParams),
	};
}
