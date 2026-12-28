import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const folderOnlyInput = z.object({ folderId: z.string().uuid().describe("Folder UUID") });

export const foldersFileCount: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.fileCount",
	group: "folders",
	description: "Count files inside a folder subtree",
	inputSchema: folderOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("folder_file_count", { pathParams: { id: input.folderId } });
	},
	formatOutput: formatJson,
};
