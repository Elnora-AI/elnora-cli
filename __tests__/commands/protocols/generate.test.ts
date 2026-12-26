import { afterEach, expect, test, vi } from "vitest";
import { buildProgram } from "../../../src/adapters/cli.js";
import { protocolsGenerate } from "../../../src/commands/protocols/generate.js";
import { tasksCreate } from "../../../src/commands/tasks/create.js";
import { tasksSend } from "../../../src/commands/tasks/send.js";
import type { CommandContext } from "../../../src/core/command.js";
import { CommandRegistry } from "../../../src/core/registry.js";
import { captureOutput, fakePlatform, inOrder, status, TASK_ID } from "../fake-platform.js";

const DESCRIPTION = "Western blot for a 50 kDa protein";
const exitCodeBefore = process.exitCode;

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	process.exitCode = exitCodeBefore;
});

test("a 150-character title is refused before any request", async () => {
	const post = vi.fn().mockResolvedValue({ id: "task-1" });
	const ctx = { client: { post }, mode: "cli" } as unknown as CommandContext;
	const generate = async (title: string) =>
		protocolsGenerate.execute(protocolsGenerate.inputSchema.parse({ description: DESCRIPTION, title }), ctx);

	await expect(generate("x".repeat(150))).rejects.toThrow("100");
	expect(post).not.toHaveBeenCalled();

	await generate("x".repeat(100));
	expect(post).toHaveBeenCalledWith("tasks", { title: "x".repeat(100) });
});

test("the command named after a failed message sends that message", async () => {
	const send = `POST /tasks/${TASK_ID}/messages`;
	const platform = fakePlatform({ [send]: inOrder(status(400), { id: "m1", sequence: 1 }) });
	const registry = new CommandRegistry();
	registry.register(protocolsGenerate);
	registry.register(tasksSend);
	const run = (args: string[]) => buildProgram(registry).parseAsync(["node", "elnora", ...args]);

	const output = captureOutput();
	try {
		await run(["protocols", "generate", "--description", DESCRIPTION]);
		const retry = JSON.parse(output.text.err).error.split(" elnora ")[1];
		expect(retry).toMatch(/^tasks send .* "<description>"$/);
		await run(retry.split(" ").map((word: string) => (word === '"<description>"' ? DESCRIPTION : word)));
	} finally {
		output.restore();
	}
	const sent = platform.requests.filter((r) => r.route === send);
	expect(sent.map((r) => r.body)).toEqual([{ content: DESCRIPTION }, { content: DESCRIPTION }]);
});

test.each([
	["generate", ["protocols", "generate", "--description", DESCRIPTION]],
	["send", ["tasks", "send", TASK_ID, "--message", DESCRIPTION]],
	["create", ["tasks", "create", "--message", DESCRIPTION]],
])("%s does not say to send again when the answer is lost", async (name, args) => {
	const lost = () => status(502);
	fakePlatform(name === "create" ? { "POST /tasks": lost } : { [`POST /tasks/${TASK_ID}/messages`]: lost });
	const registry = new CommandRegistry();
	for (const command of [protocolsGenerate, tasksCreate, tasksSend]) registry.register(command);
	const output = captureOutput();
	try {
		await buildProgram(registry).parseAsync(["node", "elnora", ...args]);
	} finally {
		output.restore();
	}
	expect(output.text.err).toMatch(/may have (arrived|been created)/);
	expect(output.text.err).not.toMatch(/Retry with|Try again/);
});

test("the commands that start a run say that it uses credits", () => {
	for (const command of [protocolsGenerate, tasksCreate, tasksSend]) {
		expect(command.description).toContain("uses credits");
	}
});

test("generate says when a completed run was cut short or paused", () => {
	expect(protocolsGenerate.description).toContain("unless metadata also has partial, stop_reason or run_pause");
});
