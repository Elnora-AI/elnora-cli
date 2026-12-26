import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";
import { deliverFile, fetchLinkedFile, outputFileInput } from "../files/_raw-output.js";

const inputSchema = z.object({
	taskId: z.string().uuid().describe("Task ID"),
	attachmentId: z.string().uuid().describe("Attachment ID"),
	outputFile: outputFileInput,
});

type Input = z.infer<typeof inputSchema>;

export const tasksAttachmentContent: ElnoraCommand<Input> = {
	name: "tasks.attachmentContent",
	group: "tasks",
	description: "Get the content of a task attachment",
	inputSchema,
	outputSchema: z.any(),
	rawFields: ["content"],
	annotations: { readOnlyHint: true },

	async execute(input, ctx) {
		const answer = await ctx.client.get("task_attachment_content", {
			pathParams: { id: input.taskId, aid: input.attachmentId },
		});
		return deliverFile(
			ctx,
			{ taskId: input.taskId, attachmentId: input.attachmentId },
			await fetchLinkedFile(ctx, answer),
			{ outputFile: input.outputFile, saveCommand: "elnora tasks attachment-content <taskId> <attachmentId>" },
		);
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { content?: string }).content ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
