import { describe, expect, test, vi } from "vitest";
import { AuthError, NetworkError, ServerError } from "../../src/lib/errors.js";
import { pollForResponse } from "../../src/lib/poll.js";
import { outcomeOf } from "../../src/lib/run-outcome.js";

const TASK_ID = "550e8400-e29b-41d4-a716-446655440000";

type Answer = unknown | Error;

/** A client that gives each endpoint's answers in order and then repeats the last one. */
function client(answers: { task?: Answer[]; messages: Answer[]; jobs?: Answer[] }) {
	const queues: Record<string, Answer[]> = {
		task: answers.task ?? [new Error("task GET refused")],
		task_messages: answers.messages,
		task_jobs: answers.jobs ?? [new Error("jobs GET refused")],
	};
	const calls: Record<string, number> = { task: 0, task_messages: 0, task_jobs: 0 };
	const get = vi.fn(async (endpoint: string) => {
		const queue = queues[endpoint];
		const answer = queue[Math.min(calls[endpoint]++, queue.length - 1)];
		if (answer instanceof Error) throw answer;
		return answer;
	});
	return { get: get as unknown as Parameters<typeof pollForResponse>[0]["get"], calls };
}

function reply(sequence: number, content: string, metadata: Record<string, unknown>) {
	return { items: [{ role: "assistant", sequence, content, metadata }] };
}

const interim = reply(2, "I started 2 helpers.", { status: "completed", background_jobs: 2 });
const final = reply(3, "Final report.", { status: "completed" });
const busy = { running: 2, turn_running: false };
const idle = { running: 0, turn_running: false };

describe("pollForResponse", () => {
	test("returns at once when the agent waits for an approval", async () => {
		const api = client({ messages: [reply(2, "Approve this?", { status: "awaiting_approval" })] });
		const message = await pollForResponse(api, TASK_ID, 1, { timeoutMs: 200, intervalMs: 1 });
		expect(message).toMatchObject({ content: "Approve this?" });
		expect(api.calls.task_messages).toBe(1);
	});

	test("ignores a draft that is still being written", async () => {
		const api = client({
			messages: [reply(2, "Dra", { status: "streaming" }), reply(2, "The answer.", { status: "completed" })],
		});
		const message = await pollForResponse(api, TASK_ID, 1, { timeoutMs: 1000, intervalMs: 1 });
		expect(message).toMatchObject({ content: "The answer." });
	});

	test("firstReplyMs ends the wait for a reply that never comes, with no error", async () => {
		const api = client({ messages: [{ items: [] }] });
		const options = { timeoutMs: 60_000, firstReplyMs: 20, intervalMs: 1 };
		await expect(pollForResponse(api, TASK_ID, 1, options)).resolves.toBeUndefined();
	});

	describe("background helpers", () => {
		test("firstReplyMs does not limit the wait for helpers", async () => {
			const slow = Array.from({ length: 8 }, () => interim);
			const api = client({ messages: [...slow, final], jobs: [busy] });
			const options = { timeoutMs: 5000, firstReplyMs: 20, intervalMs: 5 };
			await expect(pollForResponse(api, TASK_ID, 1, options)).resolves.toMatchObject({ content: "Final report." });
		});

		test("waits for the follow-up reply while helpers run", async () => {
			const api = client({ messages: [interim, interim, interim, final], jobs: [busy] });
			const message = await pollForResponse(api, TASK_ID, 1, { timeoutMs: 1000, intervalMs: 1 });
			expect(message).toMatchObject({ content: "Final report." });
		});

		test("one idle read before the follow-up does not end the wait", async () => {
			const api = client({ messages: [interim, interim, interim, final], jobs: [busy, idle, idle] });
			const message = await pollForResponse(api, TASK_ID, 1, { timeoutMs: 1000, intervalMs: 1 });
			expect(message).toMatchObject({ content: "Final report." });
		});

		test("helpers idle and no follow-up is not reported as completed", async () => {
			const sevenIdle = Array.from({ length: 7 }, () => idle);
			const api = client({ messages: [interim], jobs: [...sevenIdle, { running: 0, turn_running: true }, idle] });
			const message = await pollForResponse(api, TASK_ID, 1, { timeoutMs: 2000, intervalMs: 1 });
			expect(message).toMatchObject({ content: "I started 2 helpers." });
			// Seven idle reads, one busy read that starts the count again, then eight idle reads in a row.
			expect(api.calls.task_jobs).toBe(16);
			expect(outcomeOf(message, TASK_ID).status).toBe("partial");
		});

		test("does not wait when a person must act first", async () => {
			const plan = { status: "completed", background_jobs: 1, big_job_plan: { id: "j1" } };
			const api = client({ messages: [reply(2, "The plan.", plan)], jobs: [busy] });
			await expect(pollForResponse(api, TASK_ID, 1, { timeoutMs: 200, intervalMs: 1 })).resolves.toMatchObject({
				content: "The plan.",
			});
		});

		test("times out with a hint when helpers outlast the limit", async () => {
			const api = client({ messages: [interim], jobs: [busy] });
			await expect(pollForResponse(api, TASK_ID, 1, { timeoutMs: 50, intervalMs: 1 })).rejects.toMatchObject({
				code: "RESPONSE_TIMEOUT",
				suggestion: expect.stringMatching(new RegExp(`interim reply.*elnora tasks messages ${TASK_ID}`)),
			});
		});

		test("keeps waiting when the jobs call is refused", async () => {
			const api = client({ messages: [...Array.from({ length: 12 }, () => interim), final] });
			const message = await pollForResponse(api, TASK_ID, 1, { timeoutMs: 1000, intervalMs: 1 });
			expect(message).toMatchObject({ content: "Final report." });
		});
	});

	describe("failed reads", () => {
		const badGateway = new ServerError("Server error (HTTP 502)");
		const done = reply(2, "The answer.", { status: "completed" });

		test("survives one 502 in the middle of a wait", async () => {
			const api = client({ messages: [{ items: [] }, badGateway, done] });
			const message = await pollForResponse(api, TASK_ID, 1, { timeoutMs: 1000, intervalMs: 1 });
			expect(message).toMatchObject({ content: "The answer." });
		});

		test("survives a connection that is lost in the middle of an answer", async () => {
			const api = client({ messages: [new TypeError("terminated"), done] });
			const message = await pollForResponse(api, TASK_ID, 1, { timeoutMs: 1000, intervalMs: 1 });
			expect(message).toMatchObject({ content: "The answer." });
		});

		test("stops at once on an auth error", async () => {
			const api = client({ messages: [new AuthError("bad key"), done] });
			await expect(pollForResponse(api, TASK_ID, 1, { timeoutMs: 1000, intervalMs: 1 })).rejects.toThrow("bad key");
			expect(api.calls.task_messages).toBe(1);
		});

		test("gives up after five failures in a row", async () => {
			const four = Array.from({ length: 4 }, () => new NetworkError("platform.example", "ECONNRESET"));
			const api = client({ messages: [...four, { items: [] }, ...four, badGateway, done] });
			await expect(pollForResponse(api, TASK_ID, 1, { timeoutMs: 2000, intervalMs: 1 })).rejects.toBe(badGateway);
			// The success after the first four starts the count again.
			expect(api.calls.task_messages).toBe(10);
		});

		test("names the last error when the time runs out", async () => {
			const api = client({ messages: [{ items: [] }, badGateway] });
			await expect(pollForResponse(api, TASK_ID, 1, { timeoutMs: 30, intervalMs: 20 })).rejects.toMatchObject({
				code: "RESPONSE_TIMEOUT",
				message: expect.stringContaining("Server error (HTTP 502)"),
			});
		});

		test("an aborted caller ends the wait at once", async () => {
			const abort = new AbortController();
			const api = client({ messages: [badGateway] });
			abort.abort();
			await expect(
				pollForResponse(api, TASK_ID, 1, { timeoutMs: 1000, intervalMs: 1, signal: abort.signal }),
			).rejects.toMatchObject({ code: "ABORTED" });
		});
	});
});
