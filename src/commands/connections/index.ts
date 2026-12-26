import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import type { OutputFormat } from "../../lib/output.js";

function formatUnknown(output: unknown, format: OutputFormat): string {
	if (format === "compact") return (output as { id?: string })?.id ?? JSON.stringify(output);
	return JSON.stringify(output, null, 2);
}

function parseHeadersJson(value: string): Record<string, string> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		throw new ValidationError("--headers-json must be valid JSON.", 'Use an object such as {"X-API-Key":"..."}.');
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new ValidationError("--headers-json must be a JSON object of header names to string values.");
	}
	const headers: Record<string, string> = {};
	for (const [name, headerValue] of Object.entries(parsed)) {
		if (typeof headerValue !== "string") {
			throw new ValidationError(`Header '${name}' must have a string value.`);
		}
		headers[name] = headerValue;
	}
	return headers;
}

function parseAllowedTools(value: string | undefined): string[] | null | undefined {
	if (value === undefined) return undefined;
	const tools = value
		.split(",")
		.map((tool) => tool.trim())
		.filter(Boolean);
	return tools.length > 0 ? tools : null;
}

const emptyInputSchema = z.object({});

function readCommand(
	name: string,
	description: string,
	endpoint: string,
): ElnoraCommand<z.infer<typeof emptyInputSchema>> {
	return {
		name,
		group: "connections",
		description,
		inputSchema: emptyInputSchema,
		outputSchema: z.any(),
		annotations: { readOnlyHint: true, mcpScopes: ["connections:read"] },

		async execute(_input, ctx) {
			return ctx.client.get(endpoint);
		},

		formatOutput: formatUnknown,
	};
}

export const connectionsProviders = readCommand(
	"connections.providers",
	"List integration providers and vendor metadata",
	"providers",
);

export const connectionsRegistry = readCommand(
	"connections.registry",
	"Read the provider-neutral integration catalog and organization policy state",
	"connections_registry",
);

export const connectionsInventory = readCommand(
	"connections.inventory",
	"Read the organization-wide metadata inventory of MCP connections (Owner or Admin only)",
	"connections_inventory",
);

export const connectionsSlack = readCommand(
	"connections.slack",
	"Read the Slack integration status for the active organization",
	"slack_integration",
);

const listInputSchema = z.object({
	scope: z.enum(["all", "user", "org"]).default("all").describe("Which connections to list"),
	includeArchived: z.boolean().default(false).describe("Include archived connections"),
});

export const connectionsList: ElnoraCommand<z.infer<typeof listInputSchema>> = {
	name: "connections.list",
	group: "connections",
	description: "List MCP connections, optionally including organization-owned or archived connections",
	inputSchema: listInputSchema,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, mcpScopes: ["connections:read"] },

	async execute(input, ctx) {
		return ctx.client.get("connections", {
			queryParams: { scope: input.scope, includeArchived: input.includeArchived },
		});
	},

	formatOutput: formatUnknown,
};

const transportSchema = z.enum(["http", "streamable_http", "sse"]);
// The adapter adds "(use '-' to read from stdin)" to the field named in stdinField.
const HEADERS_HISTORY_NOTE = "A key typed on the command line stays in your shell history";

const createInputSchema = z.object({
	name: z.string().min(1).max(64).describe("Display name for the connection"),
	url: z.string().url().max(2048).describe("MCP server URL"),
	transport: transportSchema.default("streamable_http").describe("Connection transport"),
	headersJson: z
		.string()
		.optional()
		.describe(`JSON object of static headers, for example {"X-API-Key":"..."}. ${HEADERS_HISTORY_NOTE}`),
	allowedTools: z.string().optional().describe("Comma-separated tool allowlist; omit to allow every tool"),
	enabled: z.boolean().default(true).describe("Enable the connection immediately"),
	connect: z.boolean().default(false).describe("Probe and connect immediately after creating"),
});

export const connectionsCreate: ElnoraCommand<z.infer<typeof createInputSchema>> = {
	name: "connections.create",
	group: "connections",
	description:
		"Create a user-scoped MCP server connection, optionally probing it immediately. To use a key saved in Elnora, create the connection first, then run `connections update <id> --secret-id <id>` with no other option.",
	stdinField: "headersJson",
	inputSchema: createInputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["connections:write"] },

	async execute(input, ctx) {
		const allowedTools = parseAllowedTools(input.allowedTools);
		return ctx.client.post(
			"connections",
			{
				name: input.name,
				url: input.url,
				transport: input.transport,
				headers: input.headersJson === undefined ? {} : parseHeadersJson(input.headersJson),
				...(allowedTools !== undefined ? { allowedTools } : {}),
				enabled: input.enabled,
				connect: input.connect,
			},
			{ queryParams: { scope: "user" } },
		);
	},

	formatOutput: formatUnknown,
};

const updateInputSchema = z.object({
	connectionId: z.string().min(1).describe("Connection ID"),
	name: z.string().min(1).max(64).optional().describe("New display name"),
	transport: transportSchema.optional().describe("New connection transport"),
	headersJson: z.string().optional().describe(`Replacement JSON object of static headers. ${HEADERS_HISTORY_NOTE}`),
	allowedTools: z
		.string()
		.optional()
		.describe("Replacement comma-separated tool allowlist; pass an empty value to clear"),
	secretId: z
		.string()
		.max(64)
		.optional()
		.describe("Saved secret ID to use, or an empty value to stop using one. Pass it with no other option."),
});

export const connectionsUpdate: ElnoraCommand<z.infer<typeof updateInputSchema>> = {
	name: "connections.update",
	group: "connections",
	description:
		"Update a user-scoped connection's name, transport, headers, tool allowlist, or saved key reference. The address cannot change: create a new connection for a new address.",
	stdinField: "headersJson",
	inputSchema: updateInputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["connections:write"] },

	async execute(input, ctx) {
		const body: Record<string, unknown> = {};
		if (input.name !== undefined) body.name = input.name;
		if (input.transport !== undefined) body.transport = input.transport;
		if (input.headersJson !== undefined) body.headers = parseHeadersJson(input.headersJson);
		const allowedTools = parseAllowedTools(input.allowedTools);
		if (allowedTools !== undefined) body.allowedTools = allowedTools;
		if (input.secretId !== undefined) body.secretId = input.secretId;
		if (Object.keys(body).length === 0) {
			throw new ValidationError("At least one connection field must be provided.");
		}
		return ctx.client.patch("connection", body, {
			pathParams: { id: input.connectionId },
			queryParams: { scope: "user" },
		});
	},

	formatOutput: formatUnknown,
};

const connectionIdInputSchema = z.object({
	connectionId: z.string().min(1).describe("Connection ID"),
});

type ConnectionIdInput = z.infer<typeof connectionIdInputSchema>;

function connectionAction(
	name: string,
	description: string,
	endpoint: string,
	method: "post" | "delete",
	annotations: ElnoraCommand["annotations"],
): ElnoraCommand<ConnectionIdInput> {
	return {
		name,
		group: "connections",
		description,
		inputSchema: connectionIdInputSchema,
		outputSchema: z.any(),
		annotations,

		async execute(input, ctx) {
			const opts = { pathParams: { id: input.connectionId }, queryParams: { scope: "user" } };
			return method === "post" ? ctx.client.post(endpoint, undefined, opts) : ctx.client.del(endpoint, opts);
		},

		formatOutput: formatUnknown,
	};
}

const setEnabledInputSchema = z.object({
	connectionId: z.string().min(1).describe("Connection ID"),
	enabled: z.boolean().describe("Enable the connection. Pass --enabled or --no-enabled."),
});

export const connectionsSetEnabled: ElnoraCommand<z.infer<typeof setEnabledInputSchema>> = {
	name: "connections.setEnabled",
	group: "connections",
	description: "Enable or pause a user-scoped connection",
	inputSchema: setEnabledInputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["connections:write"] },

	async execute(input, ctx) {
		return ctx.client.post(
			"connection_enabled",
			{ enabled: input.enabled },
			{ pathParams: { id: input.connectionId }, queryParams: { scope: "user" } },
		);
	},

	formatOutput: formatUnknown,
};

export const connectionsSetDefault = connectionAction(
	"connections.setDefault",
	"Mark a user-scoped connection as the default account for its provider",
	"connection_default",
	"post",
	{ mcpScopes: ["connections:write"] },
);

export const connectionsProbe = connectionAction(
	"connections.probe",
	"Probe a user-scoped connection and list the tools it exposes",
	"connection_probe",
	"post",
	{ mcpScopes: ["connections:write"] },
);

export const connectionsDelete = connectionAction(
	"connections.delete",
	"Archive a user-scoped connection and revoke its stored credentials",
	"connection",
	"delete",
	{ destructiveHint: true, mcpScopes: ["connections:write"] },
);

export function registerConnectionCommands(): ElnoraCommand[] {
	return [
		connectionsProviders,
		connectionsRegistry,
		connectionsInventory,
		connectionsList,
		connectionsSlack,
		connectionsCreate,
		connectionsUpdate,
		connectionsSetEnabled,
		connectionsSetDefault,
		connectionsProbe,
		connectionsDelete,
	];
}
