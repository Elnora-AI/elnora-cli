import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";
import { pollForResponse } from "../../lib/poll.js";
import { resolveApiKey } from "../../lib/profiles.js";
import { outcomeOf, reportOutcome } from "../../lib/run-outcome.js";
import { resolveStreamAiServerUrl } from "../../lib/stream.js";
import { streamReply } from "../../lib/stream-reply.js";
import { parseFileRefs } from "../_shared/lists.js";
import { rethrowSendError } from "../_shared/lost-send.js";
import { waitForMcpReply } from "../_shared/mcp-reply.js";

const inputSchema = z.object({
	title: z.string().max(100).optional().describe("Task title"),
	message: z.string().max(100_000).optional().describe("Optional initial message (requires messages:write)"),
	fileRefs: z
		.union([z.string(), z.array(z.string().uuid()).max(50)])
		.optional()
		.describe("Optional workspace file UUIDs to attach to the initial message (comma-separated in CLI)"),
	clientTimeZone: z.string().max(64).optional().describe("Optional IANA timezone"),
	wait: z.boolean().default(false).describe("Wait for agent response (polling)"),
	stream: z.boolean().default(false).describe("Stream agent response in real-time (SSE)"),
	timeout: z
		.number()
		.int()
		.min(10)
		.max(3600)
		.default(1800)
		.describe("Timeout in seconds when --wait or --stream is set (10-3600, default: 1800)"),
});

type Input = z.infer<typeof inputSchema>;

export const tasksCreate: ElnoraCommand<Input> = {
	name: "tasks.create",
	group: "tasks",
	description:
		"Create a new task. If --message is provided (requires tasks:write + messages:write), it starts an agent run, which uses credits, and is queued asynchronously; use --stream or --wait to await completion.",
	stdinField: "message",
	inputSchema,
	annotations: { mcpScopes: ["tasks:write"] },

	async execute(input, ctx) {
		const referencedFileIds = parseFileRefs(input.fileRefs);
		// A refused stream address must stop the command before the agent starts to work.
		if (input.message && input.stream && ctx.mode === "cli") resolveStreamAiServerUrl(ctx.client.baseUrl);
		const result = (await ctx.client
			.post("tasks", {
				title: input.title,
				initialMessage: input.message,
				...(referencedFileIds ? { referencedFileIds } : {}),
				...(input.clientTimeZone ? { clientTimeZone: input.clientTimeZone } : {}),
			})
			.catch(
				rethrowSendError("The task may have been created. Look in the task list before you create it again."),
			)) as { id: string; [key: string]: unknown };

		const taskId = result.id;
		const sequence =
			((result as Record<string, unknown>)?.sequence as number) ??
			((result as Record<string, unknown>)?.sequenceNumber as number) ??
			0;
		const timeoutMs = (input.timeout ?? 1800) * 1000;

		if (!input.message || (!input.stream && !input.wait)) {
			return result;
		}

		if (ctx.mode === "mcp") {
			return waitForMcpReply(ctx, { taskId, sequence, timeoutMs, stream: input.stream, sent: result });
		}

		if (input.stream) {
			const { outcome } = await streamReply(ctx.client, {
				taskId,
				afterSequence: sequence,
				apiKey: resolveApiKey(ctx.profileName),
				timeoutMs,
				quiet: ctx.output.quiet,
				signal: ctx.signal,
			});
			reportOutcome(outcome);
			return { ...result, streamed: true };
		}

		const reply = await pollForResponse(ctx.client, taskId, sequence, { timeoutMs, signal: ctx.signal });
		reportOutcome(outcomeOf(reply, taskId));
		return reply;
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		const data = output as { id?: string; streamed?: boolean };
		if (format === "compact") return data.id ?? JSON.stringify(output);
		if (data.streamed) return "";
		return JSON.stringify(output, null, 2);
	},
};
