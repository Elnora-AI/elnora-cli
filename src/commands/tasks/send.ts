import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ElnoraError, sanitizeErrorMessage } from "../../lib/errors.js";
import type { OutputFormat } from "../../lib/output.js";
import { pollForResponse } from "../../lib/poll.js";
import { resolveApiKey } from "../../lib/profiles.js";
import { collectStreamResponse, streamTask } from "../../lib/stream.js";
import { StreamRenderer } from "../../lib/stream-renderer.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseFileRefs(fileRefs: string | string[] | undefined): string[] | undefined {
	if (!fileRefs) return undefined;
	const raw = Array.isArray(fileRefs) ? fileRefs : fileRefs.split(",");
	const uuids = raw.map((s) => s.trim()).filter((s) => UUID_RE.test(s));
	return uuids.length > 0 ? uuids : undefined;
}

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
		"Send a message to an active task. Agent processes asynchronously; pass --stream or --wait to await completion.",
	stdinField: "message",
	inputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["messages:write"] },

	async execute(input, ctx) {
		const referencedFileIds = parseFileRefs(input.fileRefs);

		const result = await ctx.client.post(
			"task_messages",
			{
				content: input.message,
				referencedFileIds,
			},
			{ pathParams: { id: input.taskId } },
		);

		const sequence =
			((result as Record<string, unknown>)?.sequence as number) ??
			((result as Record<string, unknown>)?.sequenceNumber as number) ??
			0;
		const timeoutSec = input.timeout ?? 1800;
		const timeoutMs = timeoutSec * 1000;

		if (!input.wait && !input.stream) {
			return result;
		}

		const deadline = Date.now() + timeoutMs;
		const makeTimeoutError = () =>
			new ElnoraError(`Timed out waiting for agent response (${timeoutSec}s)`, {
				code: "RESPONSE_TIMEOUT",
				suggestion: `The agent may still be processing. Check with: elnora tasks messages ${input.taskId}`,
			});

		if (ctx.mode === "mcp") {
			if (input.stream && ctx.mcpApiKey) {
				try {
					const content = await collectStreamResponse(input.taskId, ctx.mcpApiKey, {
						timeoutMs,
						apiBaseUrl: ctx.client.baseUrl,
						signal: ctx.signal,
					});
					if (content.trim().length > 0) {
						return { sent: true, taskId: input.taskId, response: content };
					}
				} catch (err) {
					if (ctx.signal?.aborted) throw err;
					if (err instanceof ElnoraError && err.code === "RESPONSE_TIMEOUT") throw makeTimeoutError();
					process.stderr.write(`Stream failed (${sanitizeErrorMessage(err)}), polling fallback.\n`);
				}
			}
			const remainingMs = deadline - Date.now();
			if (remainingMs <= 0) throw makeTimeoutError();
			return pollForResponse(ctx.client, input.taskId, sequence, { timeoutMs: remainingMs, signal: ctx.signal });
		}

		if (input.stream) {
			try {
				const apiKey = resolveApiKey(ctx.profileName);
				const renderer = new StreamRenderer({ quiet: ctx.output.quiet });
				let tokenChars = 0;
				let sawTerminal = false;
				let streamError: string | undefined;
				try {
					for await (const event of streamTask(input.taskId, apiKey, {
						timeoutMs,
						apiBaseUrl: ctx.client.baseUrl,
						signal: ctx.signal,
					})) {
						if (event.type === "token") tokenChars += event.content.length;
						if (event.type === "completed" || event.type === "done" || event.type === "awaiting_input") {
							sawTerminal = true;
						}
						if (event.type === "error") streamError = event.content;
						if (event.type === "timeout") throw makeTimeoutError();
						renderer.renderEvent(event);
					}
				} finally {
					renderer.stopSpinner();
				}
				if (ctx.signal?.aborted) {
					throw new ElnoraError("Streaming aborted by caller", { code: "ABORTED" });
				}
				// If SSE ended prematurely, errored, or yielded zero tokens, retrieve the persisted reply.
				if (!sawTerminal || streamError || tokenChars === 0) {
					const remainingMs = deadline - Date.now();
					if (remainingMs <= 0) throw makeTimeoutError();
					return pollForResponse(ctx.client, input.taskId, sequence, { timeoutMs: remainingMs, signal: ctx.signal });
				}
				return { sent: true, taskId: input.taskId, streamed: true };
			} catch (err) {
				if (ctx.signal?.aborted) throw err;
				if (err instanceof ElnoraError && (err.code === "RESPONSE_TIMEOUT" || err.code === "ABORTED")) {
					throw err;
				}
				process.stderr.write(`Streaming failed (${sanitizeErrorMessage(err)}) — falling back to polling.\n`);
				const remainingMs = deadline - Date.now();
				if (remainingMs <= 0) throw makeTimeoutError();
				return pollForResponse(ctx.client, input.taskId, sequence, { timeoutMs: remainingMs, signal: ctx.signal });
			}
		}

		return pollForResponse(ctx.client, input.taskId, sequence, { timeoutMs, signal: ctx.signal });
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		const data = output as { id?: string; streamed?: boolean };
		if (format === "compact") return data.id ?? JSON.stringify(output);
		if (data.streamed) return "";
		return JSON.stringify(output, null, 2);
	},
};
