import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const modelCallsInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	limit: z.number().int().min(1).max(100).default(100).describe("Max rows (1-100)"),
	cursor: z.string().optional().describe("Pagination cursor"),
	ids: z.string().optional().describe("Comma-separated call UUIDs"),
	used: z.boolean().default(false).describe("Include compact summary of served models used"),
});

export const tasksModelCalls: ElnoraCommand<z.infer<typeof modelCallsInput>> = {
	name: "tasks.modelCalls",
	group: "tasks",
	description: "Inspect served-model call ledger for a task (benchmark provenance)",
	inputSchema: modelCallsInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_model_calls", {
			pathParams: { id: input.taskId },
			queryParams: { limit: input.limit, cursor: input.cursor, ids: input.ids, used: input.used },
		});
	},
	formatOutput: formatJson,
};

const taskOnlyInput = z.object({ taskId: z.string().uuid().describe("Task UUID") });

export const tasksUsage: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.usage",
	group: "tasks",
	description: "Get aggregated token, model, and credit usage for a task",
	inputSchema: taskOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_usage", { pathParams: { id: input.taskId } });
	},
	formatOutput: formatJson,
};

export const tasksWorkRecord: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.workRecord",
	group: "tasks",
	description: "Get structured execution work record (tool calls, steps, artifacts, subagents) for a task",
	inputSchema: taskOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read", "files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_work_record", { pathParams: { id: input.taskId } });
	},
	formatOutput: formatJson,
};

export const tasksRunLimits: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.runLimits",
	group: "tasks",
	description: "Inspect live run limits, budget remaining, and active big-job plans for a task",
	inputSchema: taskOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_run_limits", { pathParams: { id: input.taskId } });
	},
	formatOutput: formatJson,
};
