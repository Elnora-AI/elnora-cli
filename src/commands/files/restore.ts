import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	fileId: z.string().uuid().describe("File ID"),
	versionId: z.string().uuid().optional().describe("Optional version ID to restore; omit to restore an archived file"),
});

type Input = z.infer<typeof inputSchema>;

export const filesRestore: ElnoraCommand<Input> = {
	name: "files.restore",
	group: "files",
	description: "Restore an archived file (or restore a specific historical version when --version-id is passed)",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/files/{id}/restore" },
		additionalApiRoutes: [{ method: "POST", path: "/files/{id}/versions/{vid}/restore" }],
	},

	async execute(input, ctx) {
		if (input.versionId) {
			return ctx.client.post("file_version_restore", undefined, {
				pathParams: { id: input.fileId, vid: input.versionId },
			});
		}
		return ctx.client.post("file_restore", undefined, {
			pathParams: { id: input.fileId },
		});
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
