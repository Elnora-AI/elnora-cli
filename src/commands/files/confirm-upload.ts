import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	fileId: z.string().uuid().describe("File ID to confirm upload"),
	versionId: z.string().uuid().describe("Version ID returned by upload initiation"),
});

type Input = z.infer<typeof inputSchema>;

export const filesConfirmUpload: ElnoraCommand<Input> = {
	name: "files.confirmUpload",
	group: "files",
	description: "Confirm a completed presigned file upload (passes required ?versionId=)",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/files/{id}/upload/confirm" },
	},

	async execute(input, ctx) {
		return ctx.client.post("file_upload_confirm", undefined, {
			pathParams: { id: input.fileId },
			queryParams: { versionId: input.versionId },
		});
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
