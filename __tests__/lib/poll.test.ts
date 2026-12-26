import { describe, expect, test, vi } from "vitest";
import { AuthError, ElnoraError, getExitCode, NetworkError, ServerError } from "../../src/lib/errors.js";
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
			await expect(pollForResponse(api, TASK_ID, 1, { timeoutMs: 150, intervalMs: 50 })).rejects.toMatchObject({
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

	test("does not return a draft or streaming assistant message prematurely even when isRunning is false", async () => {
		let pollCount = 0;
		const client = {
			get: vi.fn().mockImplementation(async (endpoint: string) => {
				if (endpoint === "task") {
					// Simulate transient lag where isRunning reads false while the assistant row is still a draft.
					return { id: TASK_ID, isRunning: false, status: "active" };
				}
				pollCount++;
				if (pollCount === 1) {
					return {
						items: [
							{
								role: "assistant",
								sequence: 2,
								content: "Partial streaming draft...",
								metadata: { status: "draft" },
							},
						],
					};
				}
				if (pollCount === 2) {
					return {
						items: [
							{
								role: "assistant",
								sequence: 2,
								content: "Still streaming...",
								metadata: { status: "streaming" },
							},
						],
					};
				}
				return {
					items: [
						{
							role: "assistant",
							sequence: 2,
							content: "Final complete answer.",
							metadata: { status: "completed" },
						},
					],
				};
			}),
		};

		const result = (await pollForResponse(client, TASK_ID, 1, {
			timeoutMs: 2_000,
			intervalMs: 10,
		})) as Record<string, unknown>;

		expect(pollCount).toBe(3);
		expect(result.content).toBe("Final complete answer.");
		expect((result.metadata as { status: string }).status).toBe("completed");
	});

	test("a draft of a run that died comes back as a failed reply", async () => {
		const idleTask = { isRunning: false, status: "active" };
		const running = { isRunning: true, status: "active" };
		const sevenIdle = Array.from({ length: 7 }, () => idleTask);
		const api = client({
			task: [...sevenIdle, running, idleTask],
			messages: [reply(2, "Dra", { status: "streaming" })],
		});
		const message = await pollForResponse(api, TASK_ID, 1, { timeoutMs: 2000, intervalMs: 1 });
		// Seven idle reads, one busy read that starts the count again, then eight idle reads in a row.
		expect(api.calls.task_messages).toBe(16);
		expect(outcomeOf(message, TASK_ID).status).toBe("failed");
	});

	test("never returns prematurely when task remains in draft status and times out cleanly", async () => {
		const client = {
			get: vi.fn().mockImplementation(async (endpoint: string) => {
				if (endpoint === "task") {
					return { id: TASK_ID, status: "draft" };
				}
				return {
					items: [
						{
							role: "assistant",
							sequence: 2,
							content: "Draft text without explicit message status",
						},
					],
				};
			}),
		};

		const started = Date.now();
		let caught: unknown;
		try {
			await pollForResponse(client, TASK_ID, 1, { timeoutMs: 80, intervalMs: 20 });
		} catch (err) {
			caught = err;
		}
		const elapsed = Date.now() - started;

		expect(caught).toBeInstanceOf(ElnoraError);
		expect((caught as ElnoraError).code).toBe("RESPONSE_TIMEOUT");
		expect(getExitCode(caught as ElnoraError)).toBe(124);
		expect(elapsed).toBeLessThan(1_000);
	});

	test("enforces bounded timeout even when an in-flight request hangs", async () => {
		const client = {
			get: vi.fn().mockImplementation(
				(_endpoint: string, opts?: { signal?: AbortSignal }) =>
					new Promise((_resolve, reject) => {
						opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
					}),
			),
		};

		const started = Date.now();
		let caught: unknown;
		try {
			await pollForResponse(client, TASK_ID, 0, { timeoutMs: 60, intervalMs: 10 });
		} catch (err) {
			caught = err;
		}
		const elapsed = Date.now() - started;

		expect(caught).toBeInstanceOf(ElnoraError);
		expect((caught as ElnoraError).code).toBe("RESPONSE_TIMEOUT");
		expect(elapsed).toBeLessThan(1_000);
	});

	test("aborts cleanly when caller AbortSignal fires mid-poll", async () => {
		const controller = new AbortController();
		const client = {
			get: vi.fn().mockImplementation(async (endpoint: string) => {
				if (endpoint === "task") return { id: TASK_ID, isRunning: true };
				return { items: [] };
			}),
		};

		setTimeout(() => controller.abort(), 35);

		let caught: unknown;
		try {
			await pollForResponse(client, TASK_ID, 0, {
				timeoutMs: 5_000,
				intervalMs: 2_000,
				signal: controller.signal,
			});
		} catch (err) {
			caught = err;
		}

		expect(caught).toBeInstanceOf(ElnoraError);
		expect((caught as ElnoraError).code).toBe("ABORTED");
	});

	test("rejects immediately with RESPONSE_TIMEOUT when timeoutMs <= 0", async () => {
		const client = { get: vi.fn() };
		await expect(pollForResponse(client, TASK_ID, 0, { timeoutMs: 0 })).rejects.toMatchObject({
			code: "RESPONSE_TIMEOUT",
		});
		expect(client.get).not.toHaveBeenCalled();
	});
});
