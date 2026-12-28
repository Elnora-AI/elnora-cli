import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const taskOnlyInput = z.object({ taskId: z.string().uuid().describe("Task UUID") });

export const tasksAgents: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.agents",
	group: "tasks",
	description: "List active or recent subagents running inside a task",
	inputSchema: taskOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read", "messages:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_agents", { pathParams: { id: input.taskId } });
	},
	formatOutput: formatJson,
};

// Strict: without an id this stops everything, so a misspelled name must not be dropped.
const stopAgentsInput = z
	.object({
		taskId: z.string().uuid().describe("Task UUID"),
		agentId: z.string().min(1).max(128).optional().describe("Specific subagent ID (omit to stop all)"),
	})
	.strict();

export const tasksStopAgents: ElnoraCommand<z.infer<typeof stopAgentsInput>> = {
	name: "tasks.stopAgents",
	group: "tasks",
	description: "Stop running subagent(s) inside a task",
	inputSchema: stopAgentsInput,
	annotations: { idempotentHint: true, mcpScopes: ["tasks:write"] },
	async execute(input, ctx) {
		if (input.agentId) {
			return (
				(await ctx.client.post(
					"task_agents_stop",
					{ address: input.agentId },
					{ pathParams: { id: input.taskId } },
				)) ?? {
					stopped: true,
					taskId: input.taskId,
					address: input.agentId,
				}
			);
		}
		const listing = await ctx.client.get<Record<string, unknown>>("task_agents", {
			pathParams: { id: input.taskId },
		});
		const agents = Array.isArray(listing?.agents) ? (listing.agents as Record<string, unknown>[]) : [];
		const targets = agents
			.filter((a) => {
				const addr = String(a.address ?? "");
				if (!addr || addr === "main") return false;
				if (typeof a.stoppable === "boolean") return a.stoppable;
				return a.status === undefined || a.status === "busy";
			})
			.map((a) => String(a.address));
		const stopped: unknown[] = [];
		for (const address of targets) {
			try {
				const res = await ctx.client.post("task_agents_stop", { address }, { pathParams: { id: input.taskId } });
				stopped.push({ address, result: res });
			} catch (err) {
				if ((err as { code?: string })?.code !== "NOT_FOUND") throw err;
			}
		}
		return { taskId: input.taskId, stoppedCount: stopped.length, stopped };
	},
	formatOutput: formatJson,
};
