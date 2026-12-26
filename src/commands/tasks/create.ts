import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";
import { pollForResponse } from "../../lib/poll.js";
import { resolveApiKey } from "../../lib/profiles.js";
import { collectStreamResponse, streamTask } from "../../lib/stream.js";
import { StreamRenderer } from "../../lib/stream-renderer.js";

const inputSchema = z.object({
	title: z.string().max(200).optional().describe("Task title"),
	message: z.string().max(100_000).optional().describe("Optional initial message (requires messages:write)"),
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
		"Create a new task. If --message is provided (requires tasks:write + messages:write), it is queued asynchronously; use --stream or --wait to await completion.",
	stdinField: "message",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["tasks:write"],
		apiRoute: { method: "POST", path: "/tasks" },
		additionalApiRoutes: [{ method: "POST", path: "/tasks/{id}/messages" }],
		sensitiveParams: ["title", "message"],
	},

	async execute(input, ctx) {
		const result = (await ctx.client.post("tasks", {
			title: input.title,
			initialMessage: input.message,
			...(input.clientTimeZone ? { clientTimeZone: input.clientTimeZone } : {}),
		})) as { id: string; [key: string]: unknown };

		const taskId = result.id;
		const sequence =
			((result as Record<string, unknown>)?.sequence as number) ??
			((result as Record<string, unknown>)?.sequenceNumber as number) ??
			0;
		const timeoutMs = input.timeout * 1000;

		if (!input.message || (!input.stream && !input.wait)) {
			return result;
		}

		const deadline = Date.now() + timeoutMs;

		if (ctx.mode === "mcp") {
			if (input.stream && ctx.mcpApiKey) {
				try {
					const content = await collectStreamResponse(taskId, ctx.mcpApiKey, {
						timeoutMs,
						apiBaseUrl: ctx.client.baseUrl,
						signal: ctx.signal,
					});
					if (content.trim().length > 0) {
						return { ...result, response: content };
					}
				} catch (err) {
					if (ctx.signal?.aborted) throw err;
					process.stderr.write(
						`Stream failed (${err instanceof Error ? err.message : String(err)}), polling fallback.\n`,
					);
				}
			}
			const remainingMs = Math.max(10_000, deadline - Date.now());
			return pollForResponse(ctx.client, taskId, sequence, { timeoutMs: remainingMs, signal: ctx.signal });
		}

		if (input.stream) {
			try {
				const apiKey = resolveApiKey(ctx.profileName);
				const renderer = new StreamRenderer({ quiet: ctx.output.quiet });
				let tokenChars = 0;
				let sawTerminal = false;
				let streamError: string | undefined;
				try {
					for await (const event of streamTask(taskId, apiKey, { timeoutMs, apiBaseUrl: ctx.client.baseUrl })) {
						if (event.type === "token") tokenChars += event.content.length;
						if (event.type === "completed" || event.type === "done" || event.type === "awaiting_input") {
							sawTerminal = true;
						}
						if (event.type === "error") streamError = event.content;
						if (event.type === "timeout") throw new Error("Stream timed out");
						renderer.renderEvent(event);
					}
				} finally {
					renderer.stopSpinner();
				}
				if (!sawTerminal || streamError || tokenChars === 0) {
					const remainingMs = Math.max(10_000, deadline - Date.now());
					return pollForResponse(ctx.client, taskId, sequence, { timeoutMs: remainingMs });
				}
				return { ...result, streamed: true };
			} catch {
				process.stderr.write("Streaming failed — falling back to polling.\n");
				const remainingMs = Math.max(10_000, deadline - Date.now());
				return pollForResponse(ctx.client, taskId, sequence, { timeoutMs: remainingMs });
			}
		}

		return pollForResponse(ctx.client, taskId, sequence, { timeoutMs });
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		const data = output as { id?: string; streamed?: boolean };
		if (format === "compact") return data.id ?? JSON.stringify(output);
		if (data.streamed) return "";
		return JSON.stringify(output, null, 2);
	},
};
