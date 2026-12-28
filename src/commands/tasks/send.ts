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
	taskId: z.string().uuid().describe("Task ID"),
	message: z.string().min(1).max(100_000).describe("Message content"),
	fileRefs: z
		.union([z.string(), z.array(z.string().uuid()).max(50)])
		.optional()
		.describe("Comma-separated file reference UUIDs (or UUID array in MCP)"),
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

export const tasksSend: ElnoraCommand<Input> = {
	name: "tasks.send",
	group: "tasks",
	description:
		"Send a message to an active task. This starts an agent run, which uses credits. Agent processes asynchronously; pass --stream or --wait to await completion.",
	stdinField: "message",
	inputSchema,
	annotations: { mcpScopes: ["messages:write"] },

	async execute(input, ctx) {
		const referencedFileIds = parseFileRefs(input.fileRefs);
		// A refused stream address must stop the command before the agent starts to work.
		if (input.stream && ctx.mode === "cli") resolveStreamAiServerUrl(ctx.client.baseUrl);

		const result = await ctx.client
			.post("task_messages", { content: input.message, referencedFileIds }, { pathParams: { id: input.taskId } })
			.catch(rethrowSendError("The message may have arrived. Read the messages of the task before you send it again."));

		const sequence =
			((result as Record<string, unknown>)?.sequence as number) ??
			((result as Record<string, unknown>)?.sequenceNumber as number) ??
			0;
		const timeoutMs = (input.timeout ?? 1800) * 1000;

		if (!input.wait && !input.stream) {
			return result;
		}

		if (ctx.mode === "mcp") {
			return waitForMcpReply(ctx, {
				taskId: input.taskId,
				sequence,
				timeoutMs,
				stream: input.stream,
				sent: { sent: true, taskId: input.taskId },
			});
		}

		if (input.stream) {
			const { outcome } = await streamReply(ctx.client, {
				taskId: input.taskId,
				afterSequence: sequence,
				apiKey: resolveApiKey(ctx.profileName),
				timeoutMs,
				quiet: ctx.output.quiet,
				signal: ctx.signal,
			});
			reportOutcome(outcome);
			return { sent: true, taskId: input.taskId, streamed: true };
		}

		const reply = await pollForResponse(ctx.client, input.taskId, sequence, { timeoutMs, signal: ctx.signal });
		reportOutcome(outcomeOf(reply, input.taskId));
		return reply;
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		const data = output as { id?: string; streamed?: boolean };
		if (format === "compact") return data.id ?? JSON.stringify(output);
		if (data.streamed) return "";
		return JSON.stringify(output, null, 2);
	},
};
