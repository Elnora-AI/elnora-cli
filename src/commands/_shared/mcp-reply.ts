import type { CommandContext } from "../../core/command.js";
import { ElnoraError, sanitizeErrorMessage } from "../../lib/errors.js";
import { pollForResponse, timeoutError } from "../../lib/poll.js";
import { collectStreamResponse } from "../../lib/stream.js";

/**
 * Wait for the agent's reply to an MCP tool call. A streamed reply comes back as `response`, next to the fields
 * of `sent`. Without a stream, or when it fails, this polls and returns the saved reply.
 */
export async function waitForMcpReply(
	ctx: CommandContext,
	request: { taskId: string; sequence: number; timeoutMs: number; stream: boolean; sent: object },
): Promise<unknown> {
	const { taskId, sequence, timeoutMs } = request;
	const { signal } = ctx;
	const deadline = Date.now() + timeoutMs;
	if (request.stream && ctx.mcpApiKey) {
		try {
			const content = await collectStreamResponse(taskId, ctx.mcpApiKey, {
				timeoutMs,
				apiBaseUrl: ctx.client.baseUrl,
				signal,
			});
			if (content.trim().length > 0) return { ...request.sent, response: content };
		} catch (err) {
			if (signal?.aborted) throw err;
			if (err instanceof ElnoraError && err.code === "RESPONSE_TIMEOUT") throw timeoutError(taskId, timeoutMs);
			process.stderr.write(`Stream failed (${sanitizeErrorMessage(err)}), polling fallback.\n`);
		}
	}
	const remainingMs = deadline - Date.now();
	if (remainingMs <= 0) throw timeoutError(taskId, timeoutMs);
	return pollForResponse(ctx.client, taskId, sequence, { timeoutMs: remainingMs, signal });
}
