import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const taskOnlyInput = z.object({ taskId: z.string().uuid().describe("Task UUID") });

export const tasksJobs: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.jobs",
	group: "tasks",
	description: "List background compute/GPU jobs running for a task",
	inputSchema: taskOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_jobs", { pathParams: { id: input.taskId } });
	},
	formatOutput: formatJson,
};

// Strict: without an id this cancels everything, so a misspelled name must not be dropped.
const cancelJobsInput = z
	.object({
		taskId: z.string().uuid().describe("Task UUID"),
		jobId: z.string().min(1).max(128).optional().describe("Specific job ID (omit to cancel all)"),
	})
	.strict();

export const tasksCancelJobs: ElnoraCommand<z.infer<typeof cancelJobsInput>> = {
	name: "tasks.cancelJobs",
	group: "tasks",
	description: "Cancel running background compute/GPU job(s) for a task",
	inputSchema: cancelJobsInput,
	annotations: { idempotentHint: true, mcpScopes: ["tasks:write"] },
	async execute(input, ctx) {
		return (
			(await ctx.client.post("task_jobs_cancel", input.jobId ? { ids: [input.jobId] } : {}, {
				pathParams: { id: input.taskId },
			})) ?? { cancelled: true, taskId: input.taskId }
		);
	},
	formatOutput: formatJson,
};
