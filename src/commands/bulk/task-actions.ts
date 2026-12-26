import { z } from "zod";
import type { CommandContext, ElnoraCommand } from "../../core/command.js";
import {
	bulkConcurrencyInput,
	bulkDryRunInput,
	bulkIdsInput,
	formatBulkOutput,
	parseCsvIds,
	runBulk,
} from "./_shared.js";

const inputSchema = z.object({
	ids: bulkIdsInput,
	concurrency: bulkConcurrencyInput,
	dryRun: bulkDryRunInput,
});

type Input = z.infer<typeof inputSchema>;

function taskBulkCommand(
	name: string,
	description: string,
	operation: (taskId: string, ctx: CommandContext) => Promise<Record<string, unknown>>,
	annotations: ElnoraCommand["annotations"],
): ElnoraCommand<Input> {
	return {
		name,
		group: "bulk",
		description,
		inputSchema,
		outputSchema: z.any(),
		annotations,

		async execute(input, ctx) {
			return runBulk({
				action: name,
				items: parseCsvIds(input.ids),
				concurrency: input.concurrency,
				dryRun: input.dryRun,
				operation: (taskId) => operation(taskId, ctx),
			});
		},

		formatOutput: formatBulkOutput,
	};
}

export const bulkTasksArchive = taskBulkCommand(
	"bulk.tasksArchive",
	"Archive many tasks with bounded concurrency and partial-failure reporting",
	async (taskId, ctx) => {
		await ctx.client.del("task", { pathParams: { id: taskId } });
		return { taskId, archived: true };
	},
	{
		destructiveHint: true,
		mcpScopes: ["tasks:write"],
		mcpGroup: { tool: "elnora_bulk", action: "tasksArchive" },
		apiRoute: { method: "DELETE", path: "/tasks/{id}" },
		sensitiveParams: ["ids"],
	},
);

export const bulkTasksUnarchive = taskBulkCommand(
	"bulk.tasksUnarchive",
	"Unarchive many tasks with bounded concurrency and partial-failure reporting",
	async (taskId, ctx) => {
		await ctx.client.post("task_unarchive", {}, { pathParams: { id: taskId } });
		return { taskId, unarchived: true };
	},
	{
		mcpScopes: ["tasks:write"],
		mcpGroup: { tool: "elnora_bulk", action: "tasksUnarchive" },
		apiRoute: { method: "POST", path: "/tasks/{id}/unarchive" },
		sensitiveParams: ["ids"],
	},
);
