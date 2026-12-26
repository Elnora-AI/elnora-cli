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

export type CommandMode = "cli" | "mcp";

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
		/** True when the user typed a format flag (--json, --md, --output, --compact or --fields). */
		explicit?: boolean;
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

	/** Zod schema for output, for a command whose answer has a fixed shape */
	outputSchema?: ZodType<O>;

	/**
	 * Optional: the input field whose value of "-" means "read this from stdin"
	 * (CLI only). Enables e.g. `cat protocol.md | elnora tasks send <id> --message -`.
	 */
	stdinField?: string;

	/**
	 * Optional: output fields that are never scrubbed, because the user asked for exactly this value:
	 * the content of a file, or the signed address of an upload.
	 */
	rawFields?: readonly string[];

	/** Execute the command */
	execute(input: I, ctx: CommandContext): Promise<O>;

	/** Format output for display (CLI renders this; MCP returns raw JSON) */
	formatOutput(output: O, format: OutputFormat): string;

	/** MCP tool annotations (optional) */
	annotations?: {
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
		/** If false, command is not exposed as an MCP tool (CLI-only). Default: true. */
		exposeInMcp?: boolean;
		/** Command accesses the local filesystem, so it cannot run over HTTP MCP. */
		usesLocalFilesystem?: boolean;
		/** Required OAuth scopes when this command is invoked via MCP. Empty array = public. */
		mcpScopes?: string[];
		/**
		 * Staff / SystemAdmin-only command. Excluded from the public developer
		 * portal (docs.elnora.ai) by the docs generator. Default: false.
		 */
		internal?: boolean;
	};
}
