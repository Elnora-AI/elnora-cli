import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildProgram } from "../../../src/adapters/cli.js";
import { tasksCreate } from "../../../src/commands/tasks/create.js";
import { tasksSend } from "../../../src/commands/tasks/send.js";
import type { CommandContext } from "../../../src/core/command.js";
import { CommandRegistry } from "../../../src/core/registry.js";
import { ElnoraApiClient } from "../../../src/lib/client.js";
import { streamReply } from "../../../src/lib/stream-reply.js";
import { captureOutput, fakePlatform, inOrder, saved, sse, status, TASK_ID } from "../fake-platform.js";

const STREAM = `GET /tasks/${TASK_ID}/stream`;
const MESSAGES = `GET /tasks/${TASK_ID}/messages`;
const JOBS = `GET /tasks/${TASK_ID}/jobs`;

const CREATE = ["tasks", "create", "--message", "Hello"];
const SEND = ["tasks", "send", TASK_ID, "--message", "Hello"];
const both: [string, string[]][] = [
	["create", CREATE],
	["send", SEND],
];

describe("tasks create and tasks send wait for the reply", () => {
	const exitCodeBefore = process.exitCode;

	beforeEach(() => {
		process.exitCode = undefined;
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		process.exitCode = exitCodeBefore;
	});

	async function run(args: string[], options: { terminal?: boolean } = {}) {
		const registry = new CommandRegistry();
		registry.register(tasksCreate);
		registry.register(tasksSend);
		const output = captureOutput(options.terminal);
		try {
			await buildProgram(registry).parseAsync(["node", "elnora", ...args]);
		} finally {
			output.restore();
		}
		return { ...output.text, exitCode: process.exitCode };
	}

	describe.each(both)("%s", (_name, args) => {
		test("--wait exits 1 when the reply has status error, and still returns the message", async () => {
			fakePlatform({ [MESSAGES]: saved("It broke.", { status: "error" }) });
			const { out, exitCode } = await run([...args, "--wait"]);
			expect(JSON.parse(out)).toMatchObject({ content: "It broke.", metadata: { status: "error" } });
			expect(exitCode).toBe(1);
		});

		test("--wait exits 7 and says how to answer a question", async () => {
			fakePlatform({ [MESSAGES]: saved("Which cell line?", { status: "awaiting_input" }) });
			const { err, exitCode } = await run([...args, "--wait"]);
			expect(err).toContain(`elnora tasks send ${TASK_ID} --message`);
			expect(exitCode).toBe(7);
		});

		test("--wait leaves the exit code alone for a normal reply", async () => {
			fakePlatform({ [MESSAGES]: saved("The answer.") });
			const { err, exitCode } = await run([...args, "--wait"]);
			expect(err).toBe("");
			expect(exitCode).toBeUndefined();
		});

		test.each([
			["a pipe", false],
			["a terminal", true],
		])("a stream that falls back to polling prints the reply text once, not JSON (%s)", async (_where, terminal) => {
			fakePlatform({
				[STREAM]: sse({ type: "token", content: "The answer " }),
				[MESSAGES]: saved("The answer is 42."),
			});
			const { out, err, exitCode } = await run([...args, "--stream"], { terminal });
			expect(out).toBe("The answer is 42.\n");
			expect(err).toContain("Live output stopped. Waiting for the saved reply.\n");
			expect(exitCode).toBeUndefined();
		});

		test("--stream prints the notices that the platform added to the saved reply", async () => {
			fakePlatform({
				[STREAM]: sse({ type: "token", content: "The answer is 42." }, { type: "completed" }),
				[MESSAGES]: saved("The answer is 42.\n\nOne file was not saved."),
			});
			const { out } = await run([...args, "--stream"], { terminal: true });
			expect(out).toContain("The answer is 42.\n");
			expect(out.match(/The answer is 42\./g)).toHaveLength(1);
			expect(out).toContain("One file was not saved.\n");
		});

		test("--stream exits 7 when the stream ends with a question", async () => {
			const platform = fakePlatform({
				[STREAM]: sse({ type: "ask_user", content: "Which cell line?" }),
				[MESSAGES]: saved("Which cell line?", { status: "awaiting_input" }),
			});
			const { out, err, exitCode } = await run([...args, "--stream"]);
			expect(out).toBe("Which cell line?\n");
			expect(err).toBe(`The agent needs your answer. Reply with: elnora tasks send ${TASK_ID} --message "..."\n`);
			expect(exitCode).toBe(7);
			expect(platform.routes().filter((route) => route === STREAM)).toHaveLength(1);
		});

		test("--stream waits for the follow-up reply when helpers are still open", async () => {
			const interim = { status: "completed", background_jobs: 2 };
			fakePlatform({
				[STREAM]: sse({ type: "completed", content: "I started 2 helpers.", background_jobs: 2 }),
				[MESSAGES]: inOrder(saved("I started 2 helpers.", interim), saved("Final report.", undefined, 3)),
				[JOBS]: { running: 2, turn_running: false },
			});
			const { out, err, exitCode } = await run([...args, "--stream"]);
			expect(out).toBe("Final report.\n");
			expect(err).toContain("Waiting for 2 background helper(s)");
			expect(exitCode).toBeUndefined();
		});

		test.each([
			["completed", { type: "completed" }, undefined],
			["cut off", { type: "completed", partial: true, stop_reason: "stall" }, 1],
		])("--stream uses the stream's own words when the saved reply cannot be read (%s)", async (_name, last, code) => {
			fakePlatform({ [STREAM]: sse({ type: "token", content: "The answer." }, last), [MESSAGES]: status(403) });
			const { out, exitCode } = await run([...args, "--stream"]);
			expect(out).toBe("The answer.\n");
			expect(exitCode).toBe(code);
		});

		test("--stream refuses a stream address on another host before it sends the message", async () => {
			const platform = fakePlatform({ [MESSAGES]: saved("The answer.") });
			vi.stubEnv("ELNORA_AI_SERVER_URL", "https://other.example/ai-server");
			const { err, exitCode } = await run([...args, "--stream"]);
			expect(err).toContain("SSRF_BLOCKED");
			expect(platform.requests).toEqual([]);
			expect(exitCode).toBe(1);
		});

		test("a stream address on another host does not matter without --stream", async () => {
			fakePlatform({ [MESSAGES]: saved("The answer.") });
			vi.stubEnv("ELNORA_AI_SERVER_URL", "https://other.example/ai-server");
			const { out, exitCode } = await run([...args, "--wait"]);
			expect(JSON.parse(out)).toMatchObject({ content: "The answer." });
			expect(exitCode).toBeUndefined();
		});

		test("--stream reports a run that never started as a timeout", async () => {
			fakePlatform({ [STREAM]: sse({ type: "timeout" }) });
			const { out, err, exitCode } = await run([...args, "--stream"]);
			expect(out).toBe("");
			expect(err).toContain("RESPONSE_TIMEOUT");
			expect(exitCode).toBe(124);
		});
	});

	test("helpers that outlast the limit are a timeout, even when only the saved reply names them", async () => {
		fakePlatform({
			[STREAM]: sse({ type: "completed", content: "I started 2 helpers." }),
			[MESSAGES]: saved("I started 2 helpers.", { status: "completed", background_jobs: 2 }),
			[JOBS]: { running: 2, turn_running: false },
		});
		const output = captureOutput();
		const options = { taskId: TASK_ID, afterSequence: 1, apiKey: "test-key", timeoutMs: 100 };
		await expect(streamReply(new ElnoraApiClient("test-key"), options).finally(output.restore)).rejects.toMatchObject({
			code: "RESPONSE_TIMEOUT",
			suggestion: expect.stringContaining("interim reply"),
		});
		expect(output.text.out).toBe("");
	});

	test("MCP mode never touches the process exit code", async () => {
		fakePlatform({
			[STREAM]: sse({ type: "completed", content: "Half.", partial: true }),
			[MESSAGES]: saved("Half.", { status: "completed", partial: true }),
		});
		const output = captureOutput();
		const ctx: CommandContext = {
			client: new ElnoraApiClient("test-key"),
			mcpApiKey: "test-key",
			profileName: "default",
			mode: "mcp",
			output: { format: "json", compact: false },
		};
		try {
			const input = { message: "Hello", timeout: 10 };
			const replies = [
				await tasksSend.execute({ ...input, taskId: TASK_ID, wait: true, stream: false }, ctx),
				await tasksSend.execute({ ...input, taskId: TASK_ID, wait: false, stream: true }, ctx),
				await tasksCreate.execute({ ...input, wait: true, stream: false }, ctx),
				await tasksCreate.execute({ ...input, wait: false, stream: true }, ctx),
			];
			// The saved message, so the caller can see that the reply was cut off.
			for (const reply of replies) expect(reply).toMatchObject({ content: "Half.", metadata: { partial: true } });
		} finally {
			output.restore();
		}
		expect(process.exitCode).toBeUndefined();
	});

	test("MCP mode reads the saved reply when the stream address is refused", async () => {
		fakePlatform({ [MESSAGES]: saved("The answer.") });
		vi.stubEnv("ELNORA_AI_SERVER_URL", "https://other.example/ai-server");
		const output = captureOutput();
		const ctx: CommandContext = {
			client: new ElnoraApiClient("test-key"),
			mcpApiKey: "test-key",
			profileName: "default",
			mode: "mcp",
			output: { format: "json", compact: false },
		};
		const input = { message: "Hello", timeout: 10, wait: false, stream: true };
		try {
			expect(await tasksSend.execute({ ...input, taskId: TASK_ID }, ctx)).toMatchObject({ content: "The answer." });
			expect(await tasksCreate.execute(input, ctx)).toMatchObject({ content: "The answer." });
		} finally {
			output.restore();
		}
	});

	test("MCP mode logs a stream error without escape codes or secrets", async () => {
		fakePlatform({
			[STREAM]: sse({ type: "error", content: "lost\u001b[2J\u009b1m api_key=abc123" }),
			[MESSAGES]: saved("The answer."),
		});
		const output = captureOutput();
		const ctx: CommandContext = {
			client: new ElnoraApiClient("test-key"),
			mcpApiKey: "test-key",
			profileName: "default",
			mode: "mcp",
			output: { format: "json", compact: false },
		};
		const input = { message: "Hello", timeout: 10, wait: false, stream: true };
		try {
			await tasksSend.execute({ ...input, taskId: TASK_ID }, ctx);
			await tasksCreate.execute(input, ctx);
		} finally {
			output.restore();
		}
		expect(output.text.err).toBe("Stream failed (lost[2J1m [REDACTED]), polling fallback.\n".repeat(2));
	});

	test("a 150-character title is refused before any request", async () => {
		const platform = fakePlatform({});
		const { exitCode } = await run(["tasks", "create", "--title", "x".repeat(150)]);
		expect(exitCode).toBe(2);
		expect(platform.requests).toEqual([]);
	});
});
