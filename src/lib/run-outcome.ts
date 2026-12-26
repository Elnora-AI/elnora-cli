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
function metadataOf(message: Record<string, unknown>): Record<string, unknown> {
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

	const end = (result: RunStatus, notice?: string): RunOutcome => ({
		status: result,
		partial: result === "partial" || meta.partial === true,
		backgroundJobs,
		...(stopReason ? { stopReason } : {}),
		...(notice ? { notice } : {}),
	});

	// Waiting for a person comes first: a large-job plan also counts its waiting jobs as helpers.
	if (status === "awaiting_input") {
		return end("needs_input", `The agent needs your answer. Reply with: elnora tasks send ${taskId} --message "..."`);
	}
	if (status === "awaiting_approval" || meta.run_proposal) {
		return end("needs_input", "The agent waits for your approval. Approve or refuse it in the web app.");
	}
	if (meta.big_job_plan) {
		return end("needs_input", "The agent made a plan for a large job. Approve it in the web app.");
	}
	if (meta.run_pause) return end("paused", "The run is paused. Continue it in the web app.");
	if (status === "cancelled" || status === "canceled" || stopReason === "cancelled") return end("cancelled");
	if (status === "error" || status === "failed" || meta.no_answer === true) return end("failed");
	// Only a run that is over gets here, so a status that is not a finished one is a run that died.
	if (status !== undefined && status !== "completed" && status !== "done") return end("failed");
	if (meta.partial === true || stopReason) return end("partial", "The reply was cut off.");
	if (backgroundJobs > 0) {
		return end(
			"partial",
			`Background helpers ended or wait, and no final answer came. Read the task with: elnora tasks messages ${taskId}`,
		);
	}
	return end("completed");
}

/** A task that is marked as failed has no finished answer, whatever its last message says. */
export function withTaskStatus(outcome: RunOutcome, task: Record<string, unknown> | null): RunOutcome {
	const status = messageStatus(task ?? {});
	const failed = status !== undefined && ["error", "failed", "cancelled", "canceled"].includes(status);
	return failed && outcome.status === "completed" ? { ...outcome, status: "failed" } : outcome;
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
