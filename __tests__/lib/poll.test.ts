import { describe, expect, test, vi } from "vitest";
import { ElnoraError, getExitCode } from "../../src/lib/errors.js";
import { pollForResponse } from "../../src/lib/poll.js";

const TASK_ID = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

describe("pollForResponse", () => {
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

	test("recognizes awaiting_approval as a terminal assistant status", async () => {
		const client = {
			get: vi.fn().mockImplementation(async (endpoint: string) => {
				if (endpoint === "task") return { id: TASK_ID, isRunning: false, status: "active" };
				return {
					items: [
						{
							role: "assistant",
							sequence: 2,
							content: "Approve GPU job plan?",
							metadata: { status: "awaiting_approval" },
						},
					],
				};
			}),
		};

		const result = (await pollForResponse(client, TASK_ID, 1, {
			timeoutMs: 1_000,
			intervalMs: 10,
		})) as Record<string, unknown>;

		expect(result.content).toBe("Approve GPU job plan?");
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
