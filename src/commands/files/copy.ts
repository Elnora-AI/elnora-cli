import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const copyInput = z.object({
	fileId: z.string().uuid().describe("Source file UUID"),
	destinationFolderId: z.string().uuid().describe("Destination KB folder UUID"),
});

export const filesCopy: ElnoraCommand<z.infer<typeof copyInput>> = {
	name: "files.copy",
	group: "files",
	description: "Copy a file into a destination Knowledge Base folder",
	inputSchema: copyInput,
	annotations: { mcpScopes: ["files:read", "files:write"] },
	async execute(input, ctx) {
		return ctx.client.post(
			"file_copy",
			{ destinationFolderId: input.destinationFolderId },
			{ pathParams: { id: input.fileId } },
		);
	},
	formatOutput: formatJson,
};
