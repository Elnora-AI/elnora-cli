/**
 * How an agent run ended, read from the reply the platform saved.
 * The one place that maps a saved reply to a status and an exit code.
 */

export type RunStatus = "completed" | "partial" | "failed" | "cancelled" | "needs_input" | "paused";

export interface RunOutcome {
	status: RunStatus;
	/** Why the run stopped early, in the platform's words. */
	stopReason?: string;
	/** The reply is not the whole answer. */
	partial: boolean;
	/** Background helpers that were still open when the reply was saved. */
	backgroundJobs: number;
	/** What the person can do next, for stderr. */
	notice?: string;
	/** Why the run failed, when the platform names it outside the reply text. */
	reason?: string;
	/** Error code for a run that waits for a person or did not finish. */
	code?: "TASK_AWAITING_INPUT" | "TASK_AWAITING_APPROVAL" | "TASK_INCOMPLETE";
}

/** The run waits for a person. Codes 2-6 belong to the error classes. */
export const NEEDS_PERSON_EXIT_CODE = 7;

const EXIT_CODES: Record<RunStatus, number> = {
	completed: 0,
	partial: 1,
	failed: 1,
	cancelled: 1,
	needs_input: NEEDS_PERSON_EXIT_CODE,
	paused: NEEDS_PERSON_EXIT_CODE,
};

export function exitCodeOf(outcome: RunOutcome): number {
	return EXIT_CODES[outcome.status];
}

/** A message's metadata, which the API sends as an object or as a JSON string. */
export function metadataOf(message: Record<string, unknown>): Record<string, unknown> {
	let meta = message.metadata;
	if (typeof meta === "string") {
		try {
			meta = JSON.parse(meta);
		} catch {
			return {};
		}
	}
	return meta && typeof meta === "object" ? (meta as Record<string, unknown>) : {};
}

export function messageStatus(message: Record<string, unknown>): string | undefined {
	const status = metadataOf(message).status ?? message.status;
	return typeof status === "string" ? status.toLowerCase() : undefined;
}

export function outcomeOf(saved: unknown, taskId: string): RunOutcome {
	const message = (saved ?? {}) as Record<string, unknown>;
	const meta = metadataOf(message);
	const status = messageStatus(message);
	const stopReason = typeof meta.stop_reason === "string" ? meta.stop_reason : undefined;
	const backgroundJobs = typeof meta.background_jobs === "number" ? meta.background_jobs : 0;
	const failure = [meta.error, message.error].find((text) => typeof text === "string" && text !== "") as
		| string
		| undefined;

	const end = (result: RunStatus, notice?: string, code?: RunOutcome["code"], reason?: string): RunOutcome => ({
		status: result,
		partial: result === "partial" || meta.partial === true,
		backgroundJobs,
		...(stopReason ? { stopReason } : {}),
		...(notice ? { notice } : {}),
		...(code ? { code } : {}),
		...(reason ? { reason } : {}),
	});

	// Waiting for a person comes first: a large-job plan also counts its waiting jobs as helpers.
	if (status === "awaiting_input") {
		return end(
			"needs_input",
			`The agent needs your answer. Reply with: elnora tasks send ${taskId} --message "..."`,
			"TASK_AWAITING_INPUT",
		);
	}
	if (status === "awaiting_approval" || meta.run_proposal) {
		return end(
			"needs_input",
			"The agent waits for your approval. Approve or refuse it in the web app.",
			"TASK_AWAITING_APPROVAL",
		);
	}
	if (meta.big_job_plan) {
		return end(
			"needs_input",
			"The agent made a plan for a large job. Approve it in the web app.",
			"TASK_AWAITING_APPROVAL",
		);
	}
	if (meta.run_pause) return end("paused", "The run is paused. Continue it in the web app.");
	if (status === "cancelled" || status === "canceled" || stopReason === "cancelled") {
		return end("cancelled", undefined, undefined, failure);
	}
	if (status === "error" || status === "failed" || meta.no_answer === true) {
		return end("failed", undefined, undefined, failure);
	}
	// Only a run that is over gets here, so a status that is not a finished one is a run that died.
	if (status !== undefined && status !== "completed" && status !== "done") {
		return end("failed", undefined, "TASK_INCOMPLETE", `the status is still '${status}'`);
	}
	if (meta.partial === true || stopReason) return end("partial", "The reply was cut off.");
	if (backgroundJobs > 0) {
		return end(
			"partial",
			`Background helpers ended or wait, and no final answer came. Read the task with: elnora tasks messages ${taskId}`,
		);
	}
	return end("completed");
}

const NON_TERMINAL_TASK_STATUSES = new Set(["draft", "running", "in_progress", "pending", "queued", "streaming"]);
const UNFINISHED_TASK_STATUSES = new Set([
	...NON_TERMINAL_TASK_STATUSES,
	"error",
	"failed",
	"cancelled",
	"canceled",
	"awaiting_input",
	"awaiting_approval",
]);

/** Undefined when the task does not say it. */
export function isTaskRunning(task: Record<string, unknown> | null | undefined): boolean | undefined {
	if (typeof task?.status === "string" && NON_TERMINAL_TASK_STATUSES.has(task.status.toLowerCase())) return true;
	return typeof task?.isRunning === "boolean" ? task.isRunning : undefined;
}

/**
 * A task whose own status is not a finished one has no finished answer, whatever its last message says.
 * `isRunning` does not count here: after a finished reply it means that a newer message already runs.
 */
export function withTaskStatus(outcome: RunOutcome, task: Record<string, unknown> | null, taskId: string): RunOutcome {
	const status = messageStatus(task ?? {});
	if (outcome.status !== "completed" || status === undefined || !UNFINISHED_TASK_STATUSES.has(status)) return outcome;
	return outcomeOf(task, taskId);
}

/** The reply is an interim one: background helpers work on, and a later turn brings the answer. */
export function awaitsHelpers(outcome: RunOutcome): boolean {
	return outcome.status === "partial" && outcome.backgroundJobs > 0;
}

/** Tell the person and the shell how the run ended. Only for the CLI: a server must keep its exit code. */
export function reportOutcome(outcome: RunOutcome): void {
	if (outcome.notice) process.stderr.write(`${outcome.notice}\n`);
	const code = exitCodeOf(outcome);
	if (code !== 0) process.exitCode = code;
}
