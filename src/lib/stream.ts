/**
 * Resilient SSE streaming consumer for real-time agent output.
 *
 * Uses a configurable bounded timeout (default 30 min), reconnects on transient
 * stream drops with a refreshed stream token, cleans up streams/timers on abort
 * or timeout, scrubs error strings before surfacing them, and recognizes the
 * terminal signals of a finished, paused or failed turn cleanly.
 */

import { isLoopbackHost, validateBaseUrl } from "./client.js";
import { BASE_URL, DEFAULT_HEADERS, deriveAiServerUrl } from "./config.js";
import { ElnoraError, sanitizeErrorMessage } from "./errors.js";
import { outcomeOf, type RunOutcome } from "./run-outcome.js";
import { sleep } from "./sleep.js";

const TOKEN_TIMEOUT_MS = 15_000;

function combineSignals(timeoutMs: number, signal?: AbortSignal): AbortSignal {
	const timeoutSignal = AbortSignal.timeout(Math.max(1, timeoutMs));
	return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

/** The whole wait is over, not only one request. A timer can fire some milliseconds early. */
function isOver(deadline: number): boolean {
	return Date.now() >= deadline - 10;
}

async function getStreamToken(
	taskId: string,
	apiKey: string,
	apiBaseUrl?: string,
	timeoutMs = TOKEN_TIMEOUT_MS,
	signal?: AbortSignal,
): Promise<string> {
	const resolvedBase = (apiBaseUrl ?? (process.env.ELNORA_API_URL || BASE_URL)).trim().replace(/\/+$/, "");
	validateBaseUrl(resolvedBase);
	const url = `${resolvedBase}/auth/stream-token`;
	const response = await fetch(url, {
		method: "POST",
		headers: {
			...DEFAULT_HEADERS,
			"X-API-Key": apiKey,
		},
		body: JSON.stringify({ taskId }),
		redirect: "manual",
		signal: combineSignals(Math.min(TOKEN_TIMEOUT_MS, timeoutMs), signal),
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
	| { type: "awaiting_approval"; content?: string }
	| { type: "ask_user"; content?: string }
	| { type: "approval_required"; content?: string }
	| { type: "error"; content: string }
	| { type: "timeout" };

const TERMINAL_EVENTS = new Set([
	"completed",
	"done",
	"awaiting_input",
	"awaiting_approval",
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
	allowCrossOrigin?: boolean;
}

/**
 * Resolve and validate the AI-server stream base URL for a given API base URL.
 *
 * - When neither `options.aiServerBaseUrl` nor `ELNORA_AI_SERVER_URL` is set,
 *   derives `<apiOrigin>/ai-server` (replacing trailing `/api/v1` with `/ai-server`)
 *   so overridden `ELNORA_API_URL` endpoints never leak stream tokens to the
 *   production host.
 * - Enforces `validateBaseUrl()` (HTTPS for remote hosts, loopback-only for HTTP,
 *   no embedded credentials) on both API and AI-server URLs.
 * - Refuses cross-origin mismatches unless both endpoints are loopback hosts or
 *   explicitly opted in via `options.allowCrossOrigin` / `ELNORA_ALLOW_CROSS_ORIGIN_STREAM=1`.
 */
export function resolveStreamAiServerUrl(
	apiBaseUrl?: string,
	options?: Pick<StreamOptions, "aiServerBaseUrl" | "allowCrossOrigin">,
): string {
	const resolvedApiBase = (apiBaseUrl ?? (process.env.ELNORA_API_URL || BASE_URL)).trim().replace(/\/+$/, "");
	const parsedApi = validateBaseUrl(resolvedApiBase);

	const explicitAi = options?.aiServerBaseUrl?.trim() || process.env.ELNORA_AI_SERVER_URL?.trim();
	const candidateAi = (explicitAi || deriveAiServerUrl(resolvedApiBase)).replace(/\/+$/, "");
	const parsedAi = validateBaseUrl(candidateAi);

	const allowCrossOrigin =
		options?.allowCrossOrigin === true ||
		process.env.ELNORA_ALLOW_CROSS_ORIGIN_STREAM === "1" ||
		process.env.ELNORA_ALLOW_CROSS_ORIGIN_STREAM === "true";
	const bothLoopback = isLoopbackHost(parsedApi.hostname) && isLoopbackHost(parsedAi.hostname);

	if (parsedAi.origin !== parsedApi.origin && !bothLoopback && !allowCrossOrigin) {
		throw new ElnoraError(
			`SSRF blocked: AI server origin '${parsedAi.origin}' does not match API origin '${parsedApi.origin}'. Set ELNORA_ALLOW_CROSS_ORIGIN_STREAM=1 if a cross-origin stream endpoint is explicitly intended.`,
			{ code: "SSRF_BLOCKED" },
		);
	}

	return candidateAi;
}

/**
 * Subscribe to SSE stream for a task's agent output with automatic reconnect on transient drops.
 */
export async function* streamTask(
	taskId: string,
	apiKey: string,
	options?: StreamOptions,
): AsyncGenerator<StreamEvent> {
	const resolvedApiBase = (options?.apiBaseUrl ?? (process.env.ELNORA_API_URL || BASE_URL)).trim().replace(/\/+$/, "");
	const baseUrl = resolveStreamAiServerUrl(resolvedApiBase, options);
	const timeoutMs = options?.timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS;
	const deadline = Date.now() + timeoutMs;
	let sawTerminal = false;
	let lastEventId: string | undefined;
	const pause = (ms: number) => sleep(Math.min(ms, Math.max(0, deadline - Date.now())), options?.signal);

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
		if (options?.signal?.aborted) return;
		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			yield { type: "timeout" };
			return;
		}

		let streamToken: string;
		try {
			streamToken = await getStreamToken(taskId, apiKey, resolvedApiBase, remaining, options?.signal);
		} catch (err) {
			if (options?.signal?.aborted) return;
			if (isOver(deadline)) {
				yield { type: "timeout" };
				return;
			}
			yield {
				type: "error",
				content: sanitizeErrorMessage(
					`Failed to get stream token: ${err instanceof Error ? err.message : String(err)}`,
				),
			};
			return;
		}

		if (options?.signal?.aborted) return;
		const streamRemaining = deadline - Date.now();
		if (streamRemaining <= 0) {
			yield { type: "timeout" };
			return;
		}

		const url = `${baseUrl}/api/v1/tasks/${taskId}/stream`;
		const perAttemptSignal = combineSignals(streamRemaining, options?.signal);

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
			if (options?.signal?.aborted) return;
			if (isOver(deadline)) {
				yield { type: "timeout" };
				return;
			}
			if (attempt < MAX_RECONNECTS && Date.now() < deadline) {
				await pause(1000 * (attempt + 1));
				continue;
			}
			yield {
				type: "error",
				content: sanitizeErrorMessage(`Stream connection failed: ${err instanceof Error ? err.message : String(err)}`),
			};
			return;
		}

		if (response.status >= 300 && response.status < 400) {
			await response.body?.cancel().catch(() => {});
			yield { type: "error", content: "Stream connection blocked an unexpected redirect" };
			return;
		}

		if (!response.ok || !response.body) {
			await response.body?.cancel().catch(() => {});
			const retryable = response.status === 409 || response.status === 429 || response.status >= 500;
			if (retryable && attempt < MAX_RECONNECTS && Date.now() < deadline) {
				await pause(parseRetryDelayMs(response, attempt));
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
		let reachedEof = false;

		const readNextWithDeadline = async () => {
			if (perAttemptSignal.aborted) {
				throw perAttemptSignal.reason ?? new DOMException("The operation was aborted due to timeout", "TimeoutError");
			}
			let onAbort: (() => void) | undefined;
			const abortPromise = new Promise<never>((_resolve, reject) => {
				onAbort = () => {
					reject(
						perAttemptSignal.reason ?? new DOMException("The operation was aborted due to timeout", "TimeoutError"),
					);
				};
				perAttemptSignal.addEventListener("abort", onAbort, { once: true });
			});
			const readPromise = reader.read();
			try {
				return await Promise.race([readPromise, abortPromise]);
			} catch (err) {
				readPromise.catch(() => {});
				throw err;
			} finally {
				if (onAbort) perAttemptSignal.removeEventListener("abort", onAbort);
			}
		};

		try {
			while (true) {
				const { done, value } = await readNextWithDeadline();
				if (done) {
					reachedEof = true;
					break;
				}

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
								if (event.type === "error") {
									event.content = sanitizeErrorMessage(event.content);
								}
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
			if (options?.signal?.aborted) return;
			if (isOver(deadline)) {
				yield { type: "timeout" };
				return;
			}
			if (attempt < MAX_RECONNECTS && Date.now() < deadline) {
				await pause(1000 * (attempt + 1));
				continue;
			}
			yield {
				type: "error",
				content: sanitizeErrorMessage(`Stream interrupted: ${err instanceof Error ? err.message : String(err)}`),
			};
			return;
		} finally {
			// Not awaited: closing a connection must not hold up the reply.
			if (!reachedEof) reader.cancel().catch(() => {});
			reader.releaseLock();
		}

		// Clean EOF without a terminal event — retry briefly unless already exhausted
		if (!sawTerminal && attempt < MAX_RECONNECTS && Date.now() < deadline) {
			await pause(1000);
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
	awaiting_approval: "awaiting_approval",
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
			throw new ElnoraError(sanitizeErrorMessage(event.content), { code: "STREAM_ERROR" });
		} else if (event.type === "timeout") {
			throw new ElnoraError("Stream timed out", { code: "RESPONSE_TIMEOUT" });
		}
	}
	if (options?.signal?.aborted) {
		throw new ElnoraError("Streaming aborted by caller", { code: "ABORTED" });
	}
	return outcomeOfEvent(last, taskId)?.status === "completed" ? content : "";
}
