import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const nameSearchInput = z.object({
	q: z.string().max(255).optional().describe("Filename substring"),
	limit: z.number().int().min(1).max(50).default(30).describe("Max results (1-50)"),
});

export const filesSearch: ElnoraCommand<z.infer<typeof nameSearchInput>> = {
	name: "files.search",
	group: "files",
	description: "Fast filename search across accessible KB and task files",
	inputSchema: nameSearchInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("file_search", { queryParams: { q: input.q, limit: input.limit } });
	},
	formatOutput: formatJson,
};

export const filesSearchAttachments: ElnoraCommand<z.infer<typeof nameSearchInput>> = {
	name: "files.searchAttachments",
	group: "files",
	description: "Search legacy task attachments by filename",
	inputSchema: nameSearchInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("attachments_search", { queryParams: { q: input.q, limit: input.limit } });
	},
	formatOutput: formatJson,
};
