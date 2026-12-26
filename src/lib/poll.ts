/**
 * Poll for agent response — shared by tasks send, tasks create, and headless `elnora run`.
 *
 * Checks assistant message terminal metadata.status and task.isRunning
 * instead of returning an incomplete streaming draft or aborting early at 120s.
 */

import { ElnoraError, NetworkError, RateLimitError, ServerError } from "./errors.js";
import { awaitsHelpers, messageStatus, outcomeOf } from "./run-outcome.js";

const TERMINAL_MESSAGE_STATUSES = new Set([
	"completed",
	"done",
	"error",
	"failed",
	"awaiting_input",
	"awaiting_approval",
	"cancelled",
]);

/** Failed message reads in a row that end the wait. */
const MAX_READ_FAILURES = 5;
/**
 * Idle reads in a row after which no follow-up is expected. The platform starts the turn that uses
 * the helpers' results some seconds after they end, so one idle read proves nothing.
 */
const MAX_IDLE_READS = 8;

export interface PollOptions {
	timeoutMs?: number;
	intervalMs?: number;
	signal?: AbortSignal;
	/** Return undefined when no finished reply is there after this time. Waiting for helpers is not limited by it. */
	firstReplyMs?: number;
}

/** A plain error is a connection lost while the answer was read: the client wraps only the request itself. */
function isTransient(err: unknown): err is Error {
	if (!(err instanceof ElnoraError)) return err instanceof Error;
	return err instanceof NetworkError || err instanceof ServerError || err instanceof RateLimitError;
}

interface PollClient {
	get: <T = unknown>(
		endpoint: string,
		opts?: {
			pathParams?: Record<string, string>;
			queryParams?: Record<string, string | number | boolean | undefined>;
		},
	) => Promise<T>;
}

/** True only when the platform says that no helper and no turn is active. A refused or failed call proves nothing. */
async function helpersAreIdle(client: PollClient, taskId: string): Promise<boolean> {
	try {
		const jobs = await client.get<{ running?: number; turn_running?: boolean }>("task_jobs", {
			pathParams: { id: taskId },
		});
		return jobs?.running === 0 && jobs.turn_running === false;
	} catch {
		return false;
	}
}

export async function pollForResponse(
	client: PollClient,
	taskId: string,
	afterSequence = 0,
	timeoutOrOptions: number | PollOptions = 1_800_000,
): Promise<unknown> {
	const opts: PollOptions = typeof timeoutOrOptions === "number" ? { timeoutMs: timeoutOrOptions } : timeoutOrOptions;
	const timeoutMs = opts.timeoutMs ?? 1_800_000; // 30 minutes default for deep research runs
	const intervalMs = opts.intervalMs ?? 2_000;
	const start = Date.now();
	let deadline = start + Math.min(timeoutMs, opts.firstReplyMs ?? timeoutMs);
	let hasInterimReply = false;
	let idleReads = 0;
	let readFailures = 0;
	let lastError: Error | undefined;

	while (Date.now() < deadline) {
		if (opts.signal?.aborted) {
			throw new ElnoraError("Polling aborted by caller", { code: "ABORTED" });
		}

		// Inspect task running state when available (best-effort — never fail polling if task GET lacks permission).
		let isRunning: boolean | undefined;
		try {
			const task = await client.get<Record<string, unknown>>("task", {
				pathParams: { id: taskId },
				queryParams: { includeMessages: false },
			});
			if (task && typeof task.isRunning === "boolean") {
				isRunning = task.isRunning;
			}
		} catch {
			/* fall back to message inspection */
		}

		let messages: unknown;
		try {
			messages = await client.get("task_messages", {
				pathParams: { id: taskId },
				queryParams: { limit: 20 },
			});
			readFailures = 0;
			lastError = undefined;
		} catch (err) {
			if (opts.signal?.aborted || !isTransient(err) || ++readFailures >= MAX_READ_FAILURES) throw err;
			lastError = err;
		}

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
			if (latest) {
				const status = messageStatus(latest);
				// Terminal when: metadata.status is explicitly terminal, OR task is explicitly not running,
				// OR no status field exists and content is non-empty (backwards compat with minimal mocks/APIs).
				const content = typeof latest.content === "string" ? latest.content : "";
				if (
					(status && TERMINAL_MESSAGE_STATUSES.has(status)) ||
					isRunning === false ||
					(status === undefined && isRunning === undefined && content.length > 0)
				) {
					if (!awaitsHelpers(outcomeOf(latest, taskId))) return latest;

					hasInterimReply = true;
					deadline = start + timeoutMs;
					idleReads = (await helpersAreIdle(client, taskId)) ? idleReads + 1 : 0;
					if (idleReads >= MAX_IDLE_READS) return latest;
				}
			}
		}

		await new Promise<void>((resolve) => {
			if (opts.signal?.aborted) {
				resolve();
				return;
			}
			const onAbort = () => {
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(() => {
				opts.signal?.removeEventListener("abort", onAbort);
				resolve();
			}, intervalMs);
			opts.signal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	if (opts.firstReplyMs !== undefined && !hasInterimReply) return undefined;

	const secs = Math.round(timeoutMs / 1000);
	const reason = lastError ? `. The last read failed: ${lastError.message}` : "";
	throw new ElnoraError(`Timed out waiting for agent response (${secs}s)${reason}`, {
		code: "RESPONSE_TIMEOUT",
		suggestion: hasInterimReply
			? `Background helpers still work on the task. Read the interim reply with: elnora tasks messages ${taskId}`
			: `The agent may still be processing. Check with: elnora tasks messages ${taskId}`,
	});
}
