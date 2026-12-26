/**
 * Poll for agent response — shared by tasks send, tasks create, and headless `elnora run`.
 *
 * Checks assistant message terminal metadata.status and task running/draft state
 * so streaming drafts and draft tasks are never treated as completed prematurely,
 * and enforces a strict bounded timeout with clean timer/abort cleanup.
 */

import { ElnoraError } from "./errors.js";

const TERMINAL_MESSAGE_STATUSES = new Set([
	"completed",
	"done",
	"error",
	"failed",
	"awaiting_input",
	"awaiting_approval",
	"cancelled",
	"canceled",
]);

const NON_TERMINAL_TASK_STATUSES = new Set(["draft", "running", "in_progress", "pending", "queued", "streaming"]);

export interface PollOptions {
	timeoutMs?: number;
	intervalMs?: number;
	signal?: AbortSignal;
}

function getMessageStatus(msg: Record<string, unknown>): string | undefined {
	const meta = msg.metadata;
	if (
		meta &&
		typeof meta === "object" &&
		"status" in meta &&
		typeof (meta as { status?: unknown }).status === "string"
	) {
		return (meta as { status: string }).status.toLowerCase();
	}
	if (typeof meta === "string") {
		try {
			const parsed = JSON.parse(meta) as { status?: unknown };
			if (typeof parsed.status === "string") return parsed.status.toLowerCase();
		} catch {
			/* ignore */
		}
	}
	if (typeof msg.status === "string") return msg.status.toLowerCase();
	return undefined;
}

function isTaskInProgress(task: Record<string, unknown> | undefined): boolean | undefined {
	if (!task || typeof task !== "object") return undefined;
	if (typeof task.isRunning === "boolean" && task.isRunning) {
		return true;
	}
	if (typeof task.status === "string" && NON_TERMINAL_TASK_STATUSES.has(task.status.toLowerCase())) {
		return true;
	}
	if (typeof task.isRunning === "boolean") {
		return task.isRunning;
	}
	return undefined;
}

function isAssistantMessageTerminal(latest: Record<string, unknown>, taskRunning: boolean | undefined): boolean {
	const status = getMessageStatus(latest);
	// If the message declares an explicit status (e.g. "draft", "streaming", "in_progress",
	// "completed", "error"), trust that status — never return a non-terminal draft early
	// even if task.isRunning transiently reads false.
	if (status !== undefined) {
		return TERMINAL_MESSAGE_STATUSES.has(status);
	}
	// Without an explicit message status, do not return while the task itself is still running
	// or in a draft/pending state.
	if (taskRunning === true) {
		return false;
	}
	const content = typeof latest.content === "string" ? latest.content : "";
	return content.trim().length > 0;
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) {
		promise.catch(() => {});
		throw signal.reason instanceof Error ? signal.reason : new Error("Aborted");
	}
	let onAbort: (() => void) | undefined;
	const abortPromise = new Promise<never>((_resolve, reject) => {
		onAbort = () => {
			reject(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		return await Promise.race([promise, abortPromise]);
	} catch (err) {
		promise.catch(() => {});
		throw err;
	} finally {
		if (onAbort) signal.removeEventListener("abort", onAbort);
	}
}

export async function pollForResponse(
	client: {
		get: <T = unknown>(
			endpoint: string,
			opts?: {
				pathParams?: Record<string, string>;
				queryParams?: Record<string, string | number | boolean | undefined>;
				signal?: AbortSignal;
			},
		) => Promise<T>;
	},
	taskId: string,
	afterSequence = 0,
	timeoutOrOptions: number | PollOptions = 1_800_000,
): Promise<unknown> {
	const opts: PollOptions = typeof timeoutOrOptions === "number" ? { timeoutMs: timeoutOrOptions } : timeoutOrOptions;
	const timeoutMs = Math.max(0, opts.timeoutMs ?? 1_800_000); // 30 minutes default for deep research runs
	const intervalMs = Math.max(1, opts.intervalMs ?? 2_000);
	const secs = Math.max(1, Math.round(timeoutMs / 1000));

	const makeTimeoutError = () =>
		new ElnoraError(`Timed out waiting for agent response (${secs}s)`, {
			code: "RESPONSE_TIMEOUT",
			suggestion: `The agent may still be processing. Check with: elnora tasks messages ${taskId}`,
		});

	if (opts.signal?.aborted) {
		throw new ElnoraError("Polling aborted by caller", { code: "ABORTED" });
	}
	if (timeoutMs <= 0) {
		throw makeTimeoutError();
	}

	const deadline = Date.now() + timeoutMs;
	const pollAbort = new AbortController();
	let timedOut = false;

	const onCallerAbort = () => {
		pollAbort.abort(new ElnoraError("Polling aborted by caller", { code: "ABORTED" }));
	};
	opts.signal?.addEventListener("abort", onCallerAbort, { once: true });

	const deadlineTimer = setTimeout(() => {
		timedOut = true;
		pollAbort.abort(makeTimeoutError());
	}, timeoutMs);

	try {
		while (Date.now() < deadline) {
			if (opts.signal?.aborted) {
				throw new ElnoraError("Polling aborted by caller", { code: "ABORTED" });
			}
			if (timedOut || pollAbort.signal.aborted) {
				throw makeTimeoutError();
			}

			// Inspect task running/draft state when available (best-effort — never fail polling if task GET lacks permission).
			let taskRunning: boolean | undefined;
			try {
				const task = await raceWithAbort(
					client.get<Record<string, unknown>>("task", {
						pathParams: { id: taskId },
						queryParams: { includeMessages: false },
						signal: pollAbort.signal,
					}),
					pollAbort.signal,
				);
				taskRunning = isTaskInProgress(task);
			} catch (err) {
				if (opts.signal?.aborted) {
					throw new ElnoraError("Polling aborted by caller", { code: "ABORTED" });
				}
				if (timedOut || (err instanceof ElnoraError && err.code === "RESPONSE_TIMEOUT")) {
					throw makeTimeoutError();
				}
				/* fall back to message inspection on non-timeout GET failures (e.g. scope/403) */
			}

			const messages = await raceWithAbort(
				client.get("task_messages", {
					pathParams: { id: taskId },
					queryParams: { limit: 20 },
					signal: pollAbort.signal,
				}),
				pollAbort.signal,
			);

			const items = Array.isArray(messages)
				? messages
				: (((messages as Record<string, unknown>)?.items as unknown[]) ?? []);

			if (Array.isArray(items)) {
				// Find the latest assistant message after afterSequence.
				const assistants = items
					.filter((m): m is Record<string, unknown> => {
						if (!m || typeof m !== "object") return false;
						const msg = m as Record<string, unknown>;
						const seq = (msg.sequence as number) ?? (msg.sequenceNumber as number) ?? 0;
						return (msg.role === "assistant" || msg.role === "Assistant") && seq > afterSequence;
					})
					.sort((a, b) => {
						const sa = (a.sequence as number) ?? (a.sequenceNumber as number) ?? 0;
						const sb = (b.sequence as number) ?? (b.sequenceNumber as number) ?? 0;
						return sb - sa;
					});

				const latest = assistants[0];
				if (latest && isAssistantMessageTerminal(latest, taskRunning)) {
					return latest;
				}
			}

			const remaining = deadline - Date.now();
			if (remaining <= 0 || timedOut) {
				break;
			}
			if (opts.signal?.aborted) {
				throw new ElnoraError("Polling aborted by caller", { code: "ABORTED" });
			}

			const sleepMs = Math.min(intervalMs, remaining);
			await new Promise<void>((resolve) => {
				if (pollAbort.signal.aborted) {
					resolve();
					return;
				}
				const onAbort = () => {
					clearTimeout(timer);
					resolve();
				};
				const timer = setTimeout(() => {
					pollAbort.signal.removeEventListener("abort", onAbort);
					resolve();
				}, sleepMs);
				pollAbort.signal.addEventListener("abort", onAbort, { once: true });
			});
		}

		if (opts.signal?.aborted) {
			throw new ElnoraError("Polling aborted by caller", { code: "ABORTED" });
		}
		throw makeTimeoutError();
	} finally {
		clearTimeout(deadlineTimer);
		opts.signal?.removeEventListener("abort", onCallerAbort);
	}
}
