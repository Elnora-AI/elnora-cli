import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	fileId: z.string().uuid().describe("File ID"),
	taskId: z.string().uuid().describe("Associated task ID (passed as ?taskId= query parameter)"),
});

type Input = z.infer<typeof inputSchema>;

export const filesWorkingCopy: ElnoraCommand<Input> = {
	name: "files.workingCopy",
	group: "files",
	description: "Create a task-scoped working copy of a file",
	inputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"], apiRoute: { method: "POST", path: "/files/{id}/working-copy" } },

	async execute(input, ctx) {
		return ctx.client.post("file_working_copy", undefined, {
			pathParams: { id: input.fileId },
			queryParams: { taskId: input.taskId },
		});
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
