import { describe, expect, test } from "vitest";
import { exitCodeOf, outcomeOf, withTaskStatus } from "../../src/lib/run-outcome.js";

const TASK_ID = "550e8400-e29b-41d4-a716-446655440000";

type Row = [name: string, metadata: Record<string, unknown>, status: string, exitCode: number, notice?: string];

const rows: Row[] = [
	[
		"a question",
		{ status: "awaiting_input" },
		"needs_input",
		7,
		`The agent needs your answer. Reply with: elnora tasks send ${TASK_ID} --message "..."`,
	],
	[
		"an approval",
		{ status: "awaiting_approval" },
		"needs_input",
		7,
		"The agent waits for your approval. Approve or refuse it in the web app.",
	],
	[
		"a request for a higher limit",
		{ status: "completed", run_proposal: { id: "p1" } },
		"needs_input",
		7,
		"The agent waits for your approval. Approve or refuse it in the web app.",
	],
	[
		"a large-job plan needs an answer, even with waiting jobs",
		{ status: "completed", big_job_plan: { id: "j1" }, background_jobs: 1 },
		"needs_input",
		7,
		"The agent made a plan for a large job. Approve it in the web app.",
	],
	[
		"a paused run",
		{ status: "completed", run_pause: { kind: "limit" }, partial: true, stop_reason: "paused" },
		"paused",
		7,
		"The run is paused. Continue it in the web app.",
	],
	["a cancelled status", { status: "cancelled" }, "cancelled", 1],
	["the other spelling of cancelled", { status: "canceled" }, "cancelled", 1],
	["a stopped run", { status: "completed", partial: true, stop_reason: "cancelled" }, "cancelled", 1],
	["an error", { status: "error" }, "failed", 1],
	["a failure", { status: "failed" }, "failed", 1],
	["a notice that there is no answer", { status: "completed", no_answer: true }, "failed", 1],
	["a cut-off reply", { status: "completed", partial: true }, "partial", 1, "The reply was cut off."],
	["any other stop reason", { status: "completed", stop_reason: "stall" }, "partial", 1, "The reply was cut off."],
	[
		"a finished reply with open helpers is partial",
		{ status: "completed", background_jobs: 2 },
		"partial",
		1,
		`Background helpers ended or wait, and no final answer came. Read the task with: elnora tasks messages ${TASK_ID}`,
	],
	["a normal reply", { status: "completed", background_jobs: 0 }, "completed", 0],
	["the older word for finished", { status: "Done" }, "completed", 0],
	["no status at all", {}, "completed", 0],
	["a draft of a run that ended", { status: "streaming" }, "failed", 1],
];

describe("maps each saved status to an outcome and exit code", () => {
	test.each(rows)("%s", (_name, metadata, status, exitCode, notice) => {
		for (const saved of [metadata, JSON.stringify(metadata)]) {
			const outcome = outcomeOf({ role: "assistant", content: "text", metadata: saved }, TASK_ID);
			expect(outcome.status).toBe(status);
			expect(exitCodeOf(outcome)).toBe(exitCode);
			expect(outcome.notice).toBe(notice);
		}
	});

	test("reads a status that is on the message itself, and a message without metadata", () => {
		expect(outcomeOf({ content: "text", status: "error" }, TASK_ID).status).toBe("failed");
		expect(outcomeOf({ content: "text", metadata: "not json" }, TASK_ID).status).toBe("completed");
		expect(outcomeOf({ content: "text", metadata: null }, TASK_ID).status).toBe("completed");
	});

	test("a task that is marked as failed is not a finished answer", () => {
		const ended = (task: Record<string, unknown> | null, metadata = {}) =>
			withTaskStatus(outcomeOf({ content: "Done", metadata }, TASK_ID), task, TASK_ID).status;
		expect(ended({ status: "failed" })).toBe("failed");
		expect(ended({ status: "active" })).toBe("completed");
		expect(ended({ status: "cancelled" })).toBe("cancelled");
		expect(ended({ status: "archived" })).toBe("completed");
		expect(ended(null)).toBe("completed");
		expect(ended({ status: "failed" }, { status: "awaiting_input" })).toBe("needs_input");
	});

	test("a task whose own status is not finished has no finished answer", () => {
		const withTask = (task: Record<string, unknown>, metadata = {}) =>
			withTaskStatus(outcomeOf({ content: "Done", metadata }, TASK_ID), task, TASK_ID);
		expect(withTask({ status: "running", isRunning: true })).toMatchObject({
			status: "failed",
			code: "TASK_INCOMPLETE",
			reason: "the status is still 'running'",
		});
		expect(withTask({ status: "awaiting_input" })).toMatchObject({
			status: "needs_input",
			code: "TASK_AWAITING_INPUT",
		});
		expect(withTask({ status: "awaiting_approval" })).toMatchObject({
			status: "needs_input",
			code: "TASK_AWAITING_APPROVAL",
		});
		expect(withTask({ status: "active", isRunning: false }).status).toBe("completed");
		expect(withTask({ isRunning: true }, { status: "awaiting_input" }).status).toBe("needs_input");
	});

	test("a finished reply stays finished when a new message already runs in the task", () => {
		const finished = outcomeOf({ content: "Done", metadata: { status: "completed" } }, TASK_ID);
		expect(withTaskStatus(finished, { status: "active", isRunning: true }, TASK_ID).status).toBe("completed");
	});

	test("gives the reason that the platform names for a failure", () => {
		const reasonOf = (message: Record<string, unknown>) => outcomeOf(message, TASK_ID).reason;
		expect(reasonOf({ metadata: { status: "error", error: "Out of memory" }, error: "other" })).toBe("Out of memory");
		expect(reasonOf({ status: "failed", error: "Quota exceeded" })).toBe("Quota exceeded");
		expect(reasonOf({ metadata: { status: "cancelled", error: "Stopped by an admin" } })).toBe("Stopped by an admin");
		expect(reasonOf({ metadata: { status: "error" } })).toBeUndefined();
	});

	test.each([
		[{ status: "awaiting_input" }, "TASK_AWAITING_INPUT"],
		[{ status: "awaiting_approval" }, "TASK_AWAITING_APPROVAL"],
		[{ status: "completed", big_job_plan: { id: "j1" } }, "TASK_AWAITING_APPROVAL"],
		...["streaming", "running", "pending", "in_progress", "draft", "queued"].map((status) => [
			{ status },
			"TASK_INCOMPLETE",
		]),
		[{ status: "error" }, undefined],
		[{ status: "completed" }, undefined],
	])("names the reason of a run that waits or did not finish (%o)", (metadata, code) => {
		expect(outcomeOf({ content: "text", metadata }, TASK_ID).code).toBe(code);
	});

	test("keeps the stop reason, the partial flag and the number of helpers", () => {
		const metadata = { status: "completed", partial: true, stop_reason: "cancelled", background_jobs: 3 };
		expect(outcomeOf({ metadata }, TASK_ID)).toEqual({
			status: "cancelled",
			partial: true,
			stopReason: "cancelled",
			backgroundJobs: 3,
		});
	});
});
