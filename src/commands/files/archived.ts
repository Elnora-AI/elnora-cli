import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const archivedInput = z.object({
	limit: z.number().int().min(1).max(100).default(50).describe("Max archived files (1-100)"),
});

export const filesArchived: ElnoraCommand<z.infer<typeof archivedInput>> = {
	name: "files.archived",
	group: "files",
	description: "List archived files you can restore",
	inputSchema: archivedInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("file_archived", { queryParams: { limit: input.limit } });
	},
	formatOutput: formatJson,
};
