import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ENDPOINTS } from "../../lib/config.js";
import { ValidationError } from "../../lib/errors.js";
import type { OutputFormat } from "../../lib/output.js";

function formatUnknown(output: unknown, format: OutputFormat): string {
	if (format === "compact") return (output as { id?: string })?.id ?? JSON.stringify(output);
	return JSON.stringify(output, null, 2);
}

const sourceIdSchema = z.string().uuid().describe("Knowledge source ID");

const listInputSchema = z.object({});

export const sourcesList: ElnoraCommand<z.infer<typeof listInputSchema>> = {
	name: "sources.list",
	group: "sources",
	description: "List knowledge sources, provider connections, and sync status",
	inputSchema: listInputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		mcpScopes: ["sources:read"],
		mcpGroup: {
			tool: "elnora_sources",
			action: "list",
			description:
				"Manage external Knowledge Sources (SharePoint, OneDrive, Google Drive sync). Actions: list, items (sources:read); create, update, sync, stop, recover, delete (sources:write).",
		},
		apiRoute: { method: "GET", path: "/knowledge-sources" },
	},

	async execute(_input, ctx) {
		return ctx.client.get("sources");
	},

	formatOutput: formatUnknown,
};

const itemsInputSchema = z.object({
	sourceId: sourceIdSchema,
	status: z.string().max(100).optional().describe("Filter items by sync or extraction status"),
	limit: z.number().int().min(1).max(1000).default(100).describe("Maximum items to return"),
	offset: z.number().int().min(0).default(0).describe("Number of items to skip"),
});

export const sourcesItems: ElnoraCommand<z.infer<typeof itemsInputSchema>> = {
	name: "sources.items",
	group: "sources",
	description: "List imported items for a knowledge source with pagination and optional status filtering",
	inputSchema: itemsInputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		mcpScopes: ["sources:read"],
		mcpGroup: { tool: "elnora_sources", action: "items" },
		apiRoute: { method: "GET", path: "/knowledge-sources/{id}/items" },
	},

	async execute(input, ctx) {
		return ctx.client.get("source_items", {
			pathParams: { id: input.sourceId },
			queryParams: { status: input.status, limit: input.limit, offset: input.offset },
		});
	},

	formatOutput: formatUnknown,
};

const createInputSchema = z.object({
	connectionId: z.string().min(1).describe("Provider connection ID"),
	link: z.string().min(1).optional().describe("Provider folder or drive link to synchronize"),
	ownDrive: z.boolean().optional().describe("Synchronize the connected account's own drive"),
	scope: z.enum(["user", "org"]).optional().describe("Whether the source is personal or organization-wide"),
});

export const sourcesCreate: ElnoraCommand<z.infer<typeof createInputSchema>> = {
	name: "sources.create",
	group: "sources",
	description: "Connect a provider folder or drive as a knowledge source and start its first sync",
	inputSchema: createInputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["sources:write"],
		mcpGroup: { tool: "elnora_sources", action: "create" },
		apiRoute: { method: "POST", path: "/knowledge-sources" },
		sensitiveParams: ["link"],
	},

	async execute(input, ctx) {
		if (input.ownDrive === true && input.link) {
			throw new ValidationError("Pass either --link or --own-drive, not both.");
		}
		if (input.ownDrive !== true && !input.link) {
			throw new ValidationError("A source needs either --link or --own-drive.");
		}
		return ctx.client.post("sources", {
			connectionId: input.connectionId,
			...(input.ownDrive === true ? { ownDrive: true } : { link: input.link }),
			scope: input.scope ?? "user",
		});
	},

	formatOutput: formatUnknown,
};

const updateInputSchema = z.object({
	sourceId: sourceIdSchema,
	enabled: z.boolean().describe("Enable scheduled synchronization (pass --enabled for true, omit for false)"),
});

export const sourcesUpdate: ElnoraCommand<z.infer<typeof updateInputSchema>> = {
	name: "sources.update",
	group: "sources",
	description: "Enable or disable scheduled synchronization for a knowledge source",
	inputSchema: updateInputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["sources:write"],
		mcpGroup: { tool: "elnora_sources", action: "update" },
		apiRoute: { method: "PATCH", path: "/knowledge-sources/{id}" },
	},

	async execute(input, ctx) {
		return ctx.client.patch("source", { enabled: input.enabled }, { pathParams: { id: input.sourceId } });
	},

	formatOutput: formatUnknown,
};

const sourceOnlyInputSchema = z.object({
	sourceId: sourceIdSchema,
});

type SourceOnlyInput = z.infer<typeof sourceOnlyInputSchema>;

function sourceAction(
	name: string,
	action: string,
	description: string,
	endpoint: string,
	method: "post" | "delete",
	annotations: ElnoraCommand["annotations"],
): ElnoraCommand<SourceOnlyInput> {
	return {
		name,
		group: "sources",
		description,
		inputSchema: sourceOnlyInputSchema,
		outputSchema: z.any(),
		annotations: {
			...annotations,
			mcpGroup: { tool: "elnora_sources", action },
			apiRoute: { method: method === "post" ? "POST" : "DELETE", path: ENDPOINTS[endpoint] },
		},

		async execute(input, ctx) {
			const opts = { pathParams: { id: input.sourceId } };
			return method === "post" ? ctx.client.post(endpoint, undefined, opts) : ctx.client.del(endpoint, opts);
		},

		formatOutput: formatUnknown,
	};
}

export const sourcesSync = sourceAction(
	"sources.sync",
	"sync",
	"Start a manual synchronization run for a knowledge source",
	"source_sync",
	"post",
	{ mcpScopes: ["sources:write"] },
);

export const sourcesStop = sourceAction(
	"sources.stop",
	"stop",
	"Stop a running or queued knowledge-source synchronization",
	"source_stop",
	"post",
	{ mcpScopes: ["sources:write"] },
);

export const sourcesRecover = sourceAction(
	"sources.recover",
	"recover",
	"Recover files archived by removing a knowledge source (Owner or Admin only)",
	"source_recover",
	"post",
	{ mcpScopes: ["sources:write"] },
);

export const sourcesDelete = sourceAction(
	"sources.delete",
	"delete",
	"Remove a knowledge source and archive its synced copies",
	"source",
	"delete",
	{ destructiveHint: true, mcpScopes: ["sources:write"] },
);

export function registerSourceCommands(): ElnoraCommand[] {
	return [
		sourcesList,
		sourcesItems,
		sourcesCreate,
		sourcesUpdate,
		sourcesSync,
		sourcesStop,
		sourcesRecover,
		sourcesDelete,
	];
}
