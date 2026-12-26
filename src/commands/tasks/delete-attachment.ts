import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const deleteAttachmentInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	attachmentId: z.string().uuid().describe("Attachment UUID"),
});

export const tasksDeleteAttachment: ElnoraCommand<z.infer<typeof deleteAttachmentInput>> = {
	name: "tasks.deleteAttachment",
	group: "tasks",
	description: "Remove an attachment from a task",
	inputSchema: deleteAttachmentInput,
	annotations: { destructiveHint: true, idempotentHint: true, mcpScopes: ["tasks:write", "files:write"] },
	async execute(input, ctx) {
		await ctx.client.del("task_attachment", { pathParams: { id: input.taskId, aid: input.attachmentId } });
		return { deleted: true, taskId: input.taskId, attachmentId: input.attachmentId };
	},
	formatOutput: formatJson,
};
