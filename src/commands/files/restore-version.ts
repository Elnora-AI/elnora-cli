import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const restoreVersionInput = z.object({
	fileId: z.string().uuid().describe("File UUID"),
	versionId: z.string().uuid().describe("Historical version UUID to restore"),
});

export const filesRestoreVersion: ElnoraCommand<z.infer<typeof restoreVersionInput>> = {
	name: "files.restoreVersion",
	group: "files",
	description: "Restore a file to a specific historical version",
	inputSchema: restoreVersionInput,
	annotations: { idempotentHint: true, mcpScopes: ["files:read", "files:write"] },
	async execute(input, ctx) {
		return ctx.client.post("file_version_restore", undefined, {
			pathParams: { id: input.fileId, vid: input.versionId },
		});
	},
	formatOutput: formatJson,
};
