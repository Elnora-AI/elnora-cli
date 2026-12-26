import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const taskOnlyInput = z.object({ taskId: z.string().uuid().describe("Task UUID") });

export const tasksCancel: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.cancel",
	group: "tasks",
	description: "Cancel the active agent run for a task",
	inputSchema: taskOnlyInput,
	annotations: { idempotentHint: true, mcpScopes: ["tasks:write"] },
	async execute(input, ctx) {
		return (
			(await ctx.client.post("task_cancel", {}, { pathParams: { id: input.taskId } })) ?? {
				cancelled: true,
				taskId: input.taskId,
			}
		);
	},
	formatOutput: formatJson,
};
