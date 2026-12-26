/**
 * Resilient SSE streaming consumer for real-time agent output.
 *
 * Uses a configurable timeout (default 30 min), reconnects on transient stream
 * drops with a refreshed stream token, and recognizes the terminal signals of a
 * finished, paused or failed turn cleanly.
 */

import { AI_SERVER_URL, BASE_URL, DEFAULT_HEADERS } from "./config.js";
import { outcomeOf, type RunOutcome } from "./run-outcome.js";

async function getStreamToken(taskId: string, apiKey: string, apiBaseUrl?: string): Promise<string> {
	const url = `${apiBaseUrl ?? BASE_URL}/auth/stream-token`;
	const response = await fetch(url, {
		method: "POST",
		headers: {
			...DEFAULT_HEADERS,
			"X-API-Key": apiKey,
		},
		body: JSON.stringify({ taskId }),
		redirect: "manual",
		signal: AbortSignal.timeout(15_000),
	});

	if (response.status >= 300 && response.status < 400) {
		throw new Error("Stream token exchange blocked an unexpected redirect");
	}

	if (!response.ok) {
		throw new Error(`Stream token exchange failed: HTTP ${response.status}`);
	}

	const data = (await response.json()) as { token: string };
	return data.token;
}

export type StreamEvent =
	| { type: "think"; content: string; turn?: number }
	| { type: "tool_start"; tool: string }
	| { type: "tool_end"; tool: string; duration_ms?: number; success?: boolean }
	| { type: "progress"; content: string }
	/** `replace`: the text so far was a draft, and `content` takes its place. */
	| { type: "token"; content: string; agent?: string; replace?: boolean }
	| { type: "completed"; content?: string; partial?: boolean; stop_reason?: string; background_jobs?: number }
	| { type: "done"; content?: string }
	| { type: "awaiting_input"; content?: string }
	| { type: "ask_user"; content?: string }
	| { type: "approval_required"; content?: string }
	| { type: "error"; content: string }
	| { type: "timeout" };

const TERMINAL_EVENTS = new Set([
	"completed",
	"done",
	"awaiting_input",
	"ask_user",
	"approval_required",
	"error",
	"timeout",
]);
const DEFAULT_STREAM_TIMEOUT_MS = 1_800_000; // 30 minutes for deep research runs
const MAX_RECONNECTS = 3;

export interface StreamOptions {
	signal?: AbortSignal;
	aiServerBaseUrl?: string;
	apiBaseUrl?: string;
	timeoutMs?: number;
}

/**
 * Subscribe to SSE stream for a task's agent output with automatic reconnect on transient drops.
 */
export async function* streamTask(
	taskId: string,
	apiKey: string,
	options?: StreamOptions,
): AsyncGenerator<StreamEvent> {
	const baseUrl = (options?.aiServerBaseUrl ?? AI_SERVER_URL).replace(/\/+$/, "");
	const timeoutMs = options?.timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS;
	const deadline = Date.now() + timeoutMs;
	let sawTerminal = false;
	let lastEventId: string | undefined;

	const parseRetryDelayMs = (response: Response, attempt: number): number => {
		const raw = response.headers?.get?.("retry-after");
		if (raw) {
			const secs = Number(raw.trim());
			if (Number.isFinite(secs) && secs >= 0) {
				return Math.min(secs * 1000, 15_000);
			}
		}
		return 1000 * (attempt + 1);
	};

	for (let attempt = 0; attempt <= MAX_RECONNECTS && !sawTerminal; attempt++) {
		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			yield { type: "timeout" };
			return;
		}
		if (options?.signal?.aborted) return;

		let streamToken: string;
		try {
			streamToken = await getStreamToken(taskId, apiKey, options?.apiBaseUrl);
		} catch (err) {
			yield {
				type: "error",
				content: `Failed to get stream token: ${err instanceof Error ? err.message : String(err)}`,
			};
			return;
		}

		const url = `${baseUrl}/api/v1/tasks/${taskId}/stream`;
		const perAttemptSignal = options?.signal
			? AbortSignal.any([options.signal, AbortSignal.timeout(remaining)])
			: AbortSignal.timeout(remaining);

		const headers: Record<string, string> = {
			Authorization: `Bearer ${streamToken}`,
			Accept: "text/event-stream",
		};
		if (lastEventId) {
			headers["Last-Event-ID"] = lastEventId;
		}

		let response: Response;
		try {
			response = await fetch(url, {
				headers,
				redirect: "manual",
				signal: perAttemptSignal,
			});
		} catch (err) {
			if (attempt < MAX_RECONNECTS && !options?.signal?.aborted && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
				continue;
			}
			yield { type: "error", content: `Stream connection failed: ${err instanceof Error ? err.message : String(err)}` };
			return;
		}

		if (response.status >= 300 && response.status < 400) {
			yield { type: "error", content: "Stream connection blocked an unexpected redirect" };
			return;
		}

		if (!response.ok || !response.body) {
			const retryable = response.status === 409 || response.status === 429 || response.status >= 500;
			if (retryable && attempt < MAX_RECONNECTS && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, parseRetryDelayMs(response, attempt)));
				continue;
			}
			yield { type: "error", content: `Stream connection failed: HTTP ${response.status}` };
			return;
		}

		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let eventType = "";
		let dataLines: string[] = [];

		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;

				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split("\n");
				buffer = lines.pop() ?? "";

				for (const rawLine of lines) {
					const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
					if (line.startsWith("id:")) {
						const idVal = line.slice(3).trim();
						if (idVal) lastEventId = idVal;
					} else if (line.startsWith("event:")) {
						eventType = line.slice(6).trim();
					} else if (line.startsWith("data:")) {
						dataLines.push(line.slice(5).trimStart());
					} else if (line === "") {
						if (dataLines.length > 0) {
							const raw = dataLines.join("\n");
							try {
								const parsed = JSON.parse(raw) as StreamEvent;
								const event: StreamEvent = eventType
									? ({ ...parsed, type: eventType } as unknown as StreamEvent)
									: parsed;
								yield event;
								if (TERMINAL_EVENTS.has(event.type)) {
									sawTerminal = true;
									return;
								}
							} catch {
								// Skip malformed frames
							}
							dataLines = [];
						}
						eventType = "";
					}
				}
			}
		} catch (err) {
			if (attempt < MAX_RECONNECTS && !options?.signal?.aborted && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
				continue;
			}
			yield { type: "error", content: `Stream interrupted: ${err instanceof Error ? err.message : String(err)}` };
			return;
		} finally {
			reader.releaseLock();
		}

		// Clean EOF without a terminal event — retry briefly unless already exhausted
		if (!sawTerminal && attempt < MAX_RECONNECTS && Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 1000));
		}
	}

	if (!sawTerminal && !options?.signal?.aborted) {
		if (Date.now() >= deadline) {
			yield { type: "timeout" };
		} else {
			yield { type: "error", content: "Stream ended before receiving a terminal event" };
		}
	}
}

/** Message status that a turn is saved with when its stream ends on this event. */
const SAVED_STATUS: Partial<Record<StreamEvent["type"], string>> = {
	completed: "completed",
	done: "completed",
	awaiting_input: "awaiting_input",
	ask_user: "awaiting_input",
	approval_required: "awaiting_approval",
};

/** How the turn ended, as far as its last event tells. Undefined when the stream broke or failed. */
export function outcomeOfEvent(event: StreamEvent | undefined, taskId: string): RunOutcome | undefined {
	const status = event && SAVED_STATUS[event.type];
	return status ? outcomeOf({ metadata: { ...event, status } }, taskId) : undefined;
}

/**
 * Collect the streamed reply into a single string. Empty when the reply is not a finished answer
 * (a question, an approval, a cut-off turn, open helpers): the saved reply carries that status.
 */
export async function collectStreamResponse(taskId: string, apiKey: string, options?: StreamOptions): Promise<string> {
	let content = "";
	let last: StreamEvent | undefined;
	for await (const event of streamTask(taskId, apiKey, options)) {
		last = event;
		if (event.type === "token") {
			content = event.replace ? event.content : content + event.content;
		} else if ((event.type === "completed" || event.type === "done") && event.content) {
			content = event.content;
		} else if (event.type === "error") {
			throw new Error(event.content);
		} else if (event.type === "timeout") {
			throw new Error("Stream timed out");
		}
	}
	return outcomeOfEvent(last, taskId)?.status === "completed" ? content : "";
}
