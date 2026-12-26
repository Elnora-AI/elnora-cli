/**
 * ElnoraCommand<I,O> — the unified interface for CLI commands, MCP tools, and skills.
 *
 * Every command is defined once with Zod schemas. Three adapters consume this:
 * - CLI adapter: Zod → Commander.js options
 * - MCP adapter: Zod → JSON Schema for MCP tool definitions
 * - Skill adapter: generates SKILL.md from description + schema
 */

import type { ZodType } from "zod";
import type { ElnoraApiClient } from "../lib/client.js";
import type { OutputFormat } from "../lib/output.js";
import type { HttpMethod } from "../registry/client.js";

export type CommandMode = "cli" | "mcp";

export interface McpGroupAnnotation {
	/** Consolidated MCP tool name (e.g. "elnora_routines", "elnora_credits_usage"). */
	tool: string;
	/** Action enum value within the consolidated MCP tool (e.g. "list", "myQuery"). */
	action: string;
	/** Optional description for the consolidated MCP tool. */
	description?: string;
}

export interface ApiRouteAnnotation {
	method: HttpMethod;
	/** Canonical `/api/v1`-relative Platform API route template (or `/health`). */
	path: string;
}

export interface CommandContext {
	/** Authenticated API client */
	client: ElnoraApiClient;

	/** API key authenticated for this MCP request, if available. */
	mcpApiKey?: string;

	/** Optional abort signal cancelled when an HTTP MCP client disconnects. */
	signal?: AbortSignal;

	/** Active profile name */
	profileName: string;

	/** Execution mode — CLI renders output, MCP returns raw JSON */
	mode: CommandMode;

	/** Output preferences (CLI only) */
	output: {
		format: OutputFormat;
		compact: boolean;
		fields?: string[];
		/** Suppress non-essential chrome (spinners, progress) on stderr. */
		quiet?: boolean;
	};
}

export interface ElnoraCommand<I = unknown, O = unknown> {
	/** Command name in dot notation: "projects.create", "tasks.send" */
	name: string;

	/** Command group: "projects", "tasks", "files", etc. */
	group: string;

	/** Human-readable description (used for CLI help + MCP tool description) */
	description: string;

	/** Zod schema for input — auto-generates CLI flags + MCP JSON Schema */
	inputSchema: ZodType<I>;

	/** Zod schema for output — used for type safety + output formatting */
	outputSchema: ZodType<O>;

	/**
	 * Optional: the input field whose value of "-" means "read this from stdin"
	 * (CLI only). Enables e.g. `cat protocol.md | elnora tasks send <id> --message -`.
	 */
	stdinField?: string;

	/** Execute the command */
	execute(input: I, ctx: CommandContext): Promise<O>;

	/** Format output for display (CLI renders this; MCP returns raw JSON) */
	formatOutput(output: O, format: OutputFormat): string;

	/** MCP tool annotations and capability registry metadata */
	annotations?: {
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
		/** If false, command is not exposed as an MCP tool (CLI-only). Default: true. */
		exposeInMcp?: boolean;
		/** Command accesses the local filesystem, so it cannot run over HTTP MCP. */
		usesLocalFilesystem?: boolean;
		/** True for CLI-local commands intentionally excluded from hosted MCP (e.g. bulk local-fs sync). */
		hostedMcpExcluded?: boolean;
		/** Required OAuth/API-key scopes when this command is invoked via MCP. Empty array = public/any credential. */
		mcpScopes?: readonly string[];
		/** Consolidated domain MCP tool + action mapping (single source of truth for action-grouped tools). */
		mcpGroup?: McpGroupAnnotation;
		/** Primary Platform API route backed by this command (used for manifest sync verification). */
		apiRoute?: ApiRouteAnnotation;
		/** Additional Platform API routes exercised by multi-step/aggregate commands. */
		additionalApiRoutes?: readonly ApiRouteAnnotation[];
		/** Input field names carrying free-text, PII, or secret-adjacent payloads for audit-log redaction. */
		sensitiveParams?: readonly string[];
		/** Output character ceiling hint for bounded binary/archive/CSV payload commands (e.g. 8 MB). */
		maxOutputChars?: number;
		/**
		 * Staff / SystemAdmin-only command. Excluded from the public developer
		 * portal (docs.elnora.ai) by the docs generator. Default: false.
		 */
		internal?: boolean;
	};
}
