import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";
import { mayHaveArrived } from "../_shared/lost-send.js";

/**
 * Aggregate command — creates a task and sends the description as the first
 * message in a single call. Exists for agent workflows where one shot is
 * more natural than create-then-send. Exposed on both CLI and MCP.
 */
const inputSchema = z.object({
	description: z.string().min(10).max(5000).describe("Protocol description"),
	title: z.string().max(100).optional().describe("Task title (defaults to first 100 chars of description)"),
});

type Input = z.infer<typeof inputSchema>;

export const protocolsGenerate: ElnoraCommand<Input> = {
	name: "protocols.generate",
	group: "protocols",
	description:
		"Generate a bioprotocol — creates a task and sends the description in one call. Starts a paid agent run (uses credits). Returns the task and the queued user message, NOT the AI response; the agent processes asynchronously. Poll elnora_tasks_get with the returned task id every 5-10s until isRunning is false, then read the last assistant message with elnora_tasks_messages. Its metadata.status says how the run ended: 'completed' = the run ended and the protocol is ready, unless metadata also has partial, stop_reason or run_pause (then the run was cut short or paused), 'awaiting_input' = Elnora asks a question (answer with elnora_tasks_send), 'awaiting_approval' = a person must approve in the web app, 'error' = the run failed. A run can take 30 minutes or more.",
	stdinField: "description",
	inputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["tasks:write", "messages:write"] },

	async execute(input, ctx) {
		const body: Record<string, unknown> = { title: input.title || input.description.slice(0, 100) };
		const task = await ctx.client.post<{ id: string }>("tasks", body);
		if (!task?.id) {
			throw new Error("Task creation returned no ID");
		}
		try {
			const response = await ctx.client.post(
				"task_messages",
				{ content: input.description },
				{ pathParams: { id: task.id } },
			);
			return { taskId: task.id, response };
		} catch (err) {
			// Task exists but message send failed — surface the taskId so the caller
			// can retry with `tasks.send` instead of creating a duplicate task.
			const message = err instanceof Error ? err.message : String(err);
			const next = mayHaveArrived(err)
				? `The message may have arrived: check elnora tasks messages ${task.id} before you send it again.`
				: `Retry with: elnora tasks send ${task.id} --message "<description>"`;
			throw Object.assign(new Error(`Task ${task.id} created but message send failed: ${message}. ${next}`), {
				taskId: task.id,
			});
		}
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { taskId?: string }).taskId ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
