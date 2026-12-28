import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const copyFolderInput = z.object({
	folderId: z.string().uuid().describe("Source folder UUID"),
	destinationFolderId: z.string().uuid().describe("Destination folder UUID"),
});

export const foldersCopy: ElnoraCommand<z.infer<typeof copyFolderInput>> = {
	name: "folders.copy",
	group: "folders",
	description: "Copy a folder and its contents into a destination folder",
	inputSchema: copyFolderInput,
	annotations: { mcpScopes: ["files:read", "files:write"] },
	async execute(input, ctx) {
		return ctx.client.post(
			"folder_copy",
			{ destinationFolderId: input.destinationFolderId },
			{ pathParams: { id: input.folderId } },
		);
	},
	formatOutput: formatJson,
};
