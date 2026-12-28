import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const folderOnlyInput = z.object({ folderId: z.string().uuid().describe("Folder UUID") });

const archivedInput = z.object({
	limit: z.number().int().min(1).max(100).default(50).describe("Max archived folders"),
});

export const foldersArchived: ElnoraCommand<z.infer<typeof archivedInput>> = {
	name: "folders.archived",
	group: "folders",
	description: "List archived Knowledge Base folders",
	inputSchema: archivedInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("folder_archived", { queryParams: { limit: input.limit } });
	},
	formatOutput: formatJson,
};

export const foldersArchive: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.archive",
	group: "folders",
	description: "Archive a Knowledge Base folder",
	inputSchema: folderOnlyInput,
	annotations: { destructiveHint: true, idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		await ctx.client.post("folder_archive", {}, { pathParams: { id: input.folderId } });
		return { archived: true, folderId: input.folderId };
	},
	formatOutput: formatJson,
};

export const foldersRestore: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.restore",
	group: "folders",
	description: "Restore an archived Knowledge Base folder",
	inputSchema: folderOnlyInput,
	annotations: { idempotentHint: true, mcpScopes: ["files:read", "files:write"] },
	async execute(input, ctx) {
		return (
			(await ctx.client.post("folder_restore", {}, { pathParams: { id: input.folderId } })) ?? {
				restored: true,
				folderId: input.folderId,
			}
		);
	},
	formatOutput: formatJson,
};
