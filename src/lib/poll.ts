/**
 * Poll for agent response — shared by tasks send, tasks create, and headless `elnora run`.
 *
 * Checks assistant message terminal metadata.status and task running/draft state
 * so streaming drafts and draft tasks are never treated as completed prematurely,
 * and enforces a strict bounded timeout, also for a request that hangs.
 */

import { ElnoraError, NetworkError, RateLimitError, ServerError } from "./errors.js";
import { awaitsHelpers, messageStatus, outcomeOf } from "./run-outcome.js";
import { sleep } from "./sleep.js";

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

/** Failed message reads in a row that end the wait. */
const MAX_READ_FAILURES = 5;
/**
 * Idle reads in a row after which nothing more is expected. The task and its messages are read one after
 * the other, and the platform starts the turn that uses the helpers' results some seconds after they end,
 * so one idle read proves nothing.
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
			signal?: AbortSignal;
		},
	) => Promise<T>;
}

/** Undefined when the task cannot be read (a key without that scope, for example). */
async function isTaskRunning(client: PollClient, taskId: string, signal: AbortSignal): Promise<boolean | undefined> {
	try {
		const task = await client.get<Record<string, unknown>>("task", {
			pathParams: { id: taskId },
			queryParams: { includeMessages: false },
			signal,
		});
		if (typeof task?.status === "string" && NON_TERMINAL_TASK_STATUSES.has(task.status.toLowerCase())) return true;
		return typeof task?.isRunning === "boolean" ? task.isRunning : undefined;
	} catch {
		return undefined;
	}
}

/** True only when the platform says that no helper and no turn is active. A refused or failed call proves nothing. */
async function helpersAreIdle(client: PollClient, taskId: string, signal: AbortSignal): Promise<boolean> {
	try {
		const jobs = await client.get<{ running?: number; turn_running?: boolean }>("task_jobs", {
			pathParams: { id: taskId },
			signal,
		});
		return jobs?.running === 0 && jobs.turn_running === false;
	} catch {
		return false;
	}
}

/** The message's own status decides. Without one, any text counts as a reply once the task does not run. */
function isFinished(message: Record<string, unknown>, taskRunning: boolean | undefined): boolean {
	const status = messageStatus(message);
	if (status !== undefined) return TERMINAL_MESSAGE_STATUSES.has(status);
	return taskRunning !== true && typeof message.content === "string" && message.content.trim() !== "";
}

function latestReply(messages: unknown, afterSequence: number): Record<string, unknown> | undefined {
	const items = Array.isArray(messages) ? messages : (messages as { items?: unknown } | undefined)?.items;
	if (!Array.isArray(items)) return undefined;
	const sequenceOf = (m: Record<string, unknown>) => (m.sequence as number) ?? (m.sequenceNumber as number) ?? 0;
	return items
		.filter((m): m is Record<string, unknown> => m !== null && typeof m === "object")
		.filter((m) => (m.role === "assistant" || m.role === "Assistant") && sequenceOf(m) > afterSequence)
		.sort((a, b) => sequenceOf(b) - sequenceOf(a))[0];
}

export function timeoutError(
	taskId: string,
	timeoutMs: number,
	{ helpersWork = false, lastError }: { helpersWork?: boolean; lastError?: Error } = {},
): ElnoraError {
	const secs = Math.max(1, Math.round(timeoutMs / 1000));
	const reason = lastError ? `. The last read failed: ${lastError.message}` : "";
	return new ElnoraError(`Timed out waiting for agent response (${secs}s)${reason}`, {
		code: "RESPONSE_TIMEOUT",
		suggestion: helpersWork
			? `Background helpers still work on the task. Read the interim reply with: elnora tasks messages ${taskId}`
			: `The agent may still be processing. Check with: elnora tasks messages ${taskId}`,
	});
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
	let hasInterimReply = false;
	let idleReads = 0;
	let readFailures = 0;
	let lastError: Error | undefined;

	/** The end of the wait. The signal also stops a request that hangs. */
	const until = (deadline: number) => {
		const expiry = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
		return { deadline, signal: opts.signal ? AbortSignal.any([opts.signal, expiry]) : expiry };
	};
	let limit = until(start + Math.min(timeoutMs, opts.firstReplyMs ?? timeoutMs));

	while (true) {
		if (opts.signal?.aborted) throw new ElnoraError("Polling aborted by caller", { code: "ABORTED" });
		if (limit.signal.aborted || Date.now() >= limit.deadline) break;

		const taskRunning = await isTaskRunning(client, taskId, limit.signal);
		if (limit.signal.aborted) continue;
		let messages: unknown;
		try {
			messages = await client.get("task_messages", {
				pathParams: { id: taskId },
				queryParams: { limit: 20 },
				signal: limit.signal,
			});
			readFailures = 0;
			lastError = undefined;
		} catch (err) {
			if (limit.signal.aborted) continue;
			if (!isTransient(err) || ++readFailures >= MAX_READ_FAILURES) throw err;
			lastError = err;
		}

		const latest = latestReply(messages, afterSequence);
		if (latest) {
			let idle = taskRunning === false;
			if (isFinished(latest, taskRunning)) {
				if (!awaitsHelpers(outcomeOf(latest, taskId))) return latest;
				if (!hasInterimReply) limit = until(start + timeoutMs);
				hasInterimReply = true;
				idle = await helpersAreIdle(client, taskId, limit.signal);
			}
			// Helpers that ended without a follow-up, or a draft of a run that died.
			idleReads = idle ? idleReads + 1 : 0;
			if (idleReads >= MAX_IDLE_READS) return latest;
		}

		await sleep(Math.min(intervalMs, Math.max(0, limit.deadline - Date.now())), limit.signal);
	}

	if (opts.firstReplyMs !== undefined && !hasInterimReply) return undefined;

	throw timeoutError(taskId, timeoutMs, { helpersWork: hasInterimReply, lastError });
}
