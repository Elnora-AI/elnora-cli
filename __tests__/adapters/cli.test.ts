import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { buildProgram, zodToCommanderOptions } from "../../src/adapters/cli.js";
import { addConfigCommand } from "../../src/commands/config.js";
import { addWhoamiCommand } from "../../src/commands/whoami.js";
import type { ElnoraCommand } from "../../src/core/command.js";
import type { CommandRegistry } from "../../src/core/registry.js";
import { VERSION } from "../../src/lib/config.js";

// The adapter builds a client via ElnoraApiClient.fromEnv for non-auth commands;
// stub it so these tests don't need a real profile/network.
vi.mock("../../src/lib/client.js", () => {
	class MockClient {
		static fromEnv() {
			return new MockClient();
		}
		async get() {
			return {
				userId: 7,
				email: "user@example.com",
				authType: "api_key",
				scopes: ["tasks:read"],
			};
		}
	}
	return { ElnoraApiClient: MockClient };
});

vi.mock("../../src/lib/profiles.js", () => ({
	loadProfiles: () => ({}),
	resolveApiKey: () => "elnora_live_test_key",
	resolveCredentialHint: () => "env:ELNORA_API_KEY",
}));

describe("zodToCommanderOptions", () => {
	test("converts required string to --flag <value>", () => {
		const schema = z.object({
			name: z.string().describe("Project name"),
		});
		const options = zodToCommanderOptions(schema);
		expect(options).toHaveLength(1);
		expect(options[0].flags).toBe("--name <value>");
		expect(options[0].description).toBe("Project name");
		expect(options[0].required).toBe(true);
		expect(options[0].isArgument).toBeUndefined();
	});

	test("converts optional string to --flag [value]", () => {
		const schema = z.object({
			description: z.string().optional().describe("Project description"),
		});
		const options = zodToCommanderOptions(schema);
		expect(options[0].flags).toBe("--description [value]");
		expect(options[0].required).toBe(false);
	});

	test("converts number with default", () => {
		const schema = z.object({
			page: z.number().int().default(1).describe("Page number"),
		});
		const options = zodToCommanderOptions(schema);
		expect(options[0].defaultValue).toBe(1);
		expect(options[0].required).toBe(false);
	});

	test("converts boolean to --flag (no value)", () => {
		const schema = z.object({
			compact: z.boolean().default(false).describe("Compact output"),
		});
		const options = zodToCommanderOptions(schema);
		expect(options[0].flags).toBe("--compact");
		expect(options[0].defaultValue).toBe(false);
	});

	test("converts enum to flag with choices", () => {
		const schema = z.object({
			role: z.enum(["Admin", "Member", "Viewer"]).describe("Member role"),
		});
		const options = zodToCommanderOptions(schema);
		expect(options[0].choices).toEqual(["Admin", "Member", "Viewer"]);
	});

	test("converts camelCase to kebab-case", () => {
		const schema = z.object({
			pageSize: z.number().default(25).describe("Results per page"),
		});
		const options = zodToCommanderOptions(schema);
		expect(options[0].flags).toBe("--page-size [value]");
	});

	test("converts required UUID field ending in Id to positional argument", () => {
		const schema = z.object({
			projectId: z.string().uuid().describe("Project ID"),
			name: z.string().optional().describe("New name"),
		});
		const options = zodToCommanderOptions(schema);
		const arg = options.find((o) => o.isArgument);
		const flag = options.find((o) => !o.isArgument);
		expect(arg).toBeDefined();
		expect(arg?.flags).toBe("<project-id>");
		expect(arg?.isArgument).toBe(true);
		expect(flag).toBeDefined();
		expect(flag?.flags).toBe("--name [value]");
	});

	test("handles empty schema", () => {
		const schema = z.object({});
		expect(zodToCommanderOptions(schema)).toEqual([]);
	});

	test("handles multiple fields in order", () => {
		const schema = z.object({
			projectId: z.string().uuid().describe("Project ID"),
			name: z.string().describe("Name"),
			description: z.string().optional().describe("Description"),
			page: z.number().default(1).describe("Page"),
		});
		const options = zodToCommanderOptions(schema);
		expect(options).toHaveLength(4);
		expect(options[0].isArgument).toBe(true); // projectId → argument
		expect(options[1].flags).toContain("--name");
		expect(options[2].flags).toContain("--description");
		expect(options[3].flags).toContain("--page");
	});
});

// ---------------------------------------------------------------------------
// buildProgram — output format resolution (TTY-aware default, --json/--md/etc.)
// ---------------------------------------------------------------------------

const demoCmd: ElnoraCommand = {
	name: "demo.list",
	group: "demo",
	description: "List demo records",
	inputSchema: z.object({}),
	outputSchema: z.any(),
	async execute() {
		return { items: [{ id: "1", name: "Alpha" }], totalCount: 1 };
	},
	formatOutput(output: unknown) {
		return JSON.stringify(output, null, 2);
	},
};

function makeRegistry(cmd: ElnoraCommand): CommandRegistry {
	return {
		groups: () => [cmd.group],
		byGroup: () => [cmd],
		all: () => [cmd],
	} as unknown as CommandRegistry;
}

function spyStreams() {
	const out: string[] = [];
	const err: string[] = [];
	const o = vi.spyOn(process.stdout, "write").mockImplementation((c: unknown) => {
		out.push(String(c));
		return true;
	});
	const e = vi.spyOn(process.stderr, "write").mockImplementation((c: unknown) => {
		err.push(String(c));
		return true;
	});
	return {
		out: () => out.join(""),
		err: () => err.join(""),
		restore: () => {
			o.mockRestore();
			e.mockRestore();
		},
	};
}

function setTTY(stdout: boolean, stderr = stdout) {
	Object.defineProperty(process.stdout, "isTTY", { value: stdout, configurable: true });
	Object.defineProperty(process.stderr, "isTTY", { value: stderr, configurable: true });
}

describe("buildProgram output formatting", () => {
	let origOutTTY: boolean | undefined;
	let origErrTTY: boolean | undefined;
	let origExit: number | string | undefined;

	beforeEach(() => {
		origOutTTY = process.stdout.isTTY;
		origErrTTY = process.stderr.isTTY;
		origExit = process.exitCode;
	});

	afterEach(() => {
		vi.restoreAllMocks();
		Object.defineProperty(process.stdout, "isTTY", { value: origOutTTY, configurable: true });
		Object.defineProperty(process.stderr, "isTTY", { value: origErrTTY, configurable: true });
		process.exitCode = origExit;
	});

	async function run(args: string[], cmd = demoCmd) {
		const program = buildProgram(makeRegistry(cmd));
		await program.parseAsync(["node", "elnora", ...args]);
	}

	test("non-TTY default → JSON (pipes and agents unaffected)", async () => {
		setTTY(false);
		const cap = spyStreams();
		await run(["demo", "list"]);
		const out = cap.out();
		cap.restore();
		expect(JSON.parse(out).items[0].name).toBe("Alpha");
	});

	test("TTY default → human table, not JSON", async () => {
		setTTY(true);
		const cap = spyStreams();
		await run(["demo", "list"]);
		const out = cap.out();
		cap.restore();
		expect(out).toContain("id");
		expect(out).toContain("Alpha");
		expect(() => JSON.parse(out.trim())).toThrow();
	});

	test("--json forces JSON even on a TTY", async () => {
		setTTY(true);
		const cap = spyStreams();
		await run(["--json", "demo", "list"]);
		const out = cap.out();
		cap.restore();
		expect(JSON.parse(out).totalCount).toBe(1);
	});

	test("--compact → single-line JSON", async () => {
		setTTY(true);
		const cap = spyStreams();
		await run(["--compact", "demo", "list"]);
		const out = cap.out().trim();
		cap.restore();
		expect(out).not.toContain("\n");
		expect(JSON.parse(out).totalCount).toBe(1);
	});

	test("--md → markdown table even when piped", async () => {
		setTTY(false);
		const cap = spyStreams();
		await run(["--md", "demo", "list"]);
		const out = cap.out();
		cap.restore();
		expect(out).toContain("| id | name |");
	});

	test("--output markdown → markdown table", async () => {
		setTTY(false);
		const cap = spyStreams();
		await run(["--output", "markdown", "demo", "list"]);
		const out = cap.out();
		cap.restore();
		expect(out).toContain("| id | name |");
	});

	test("unknown --output value → ValidationError, exit 2", async () => {
		setTTY(false);
		const cap = spyStreams();
		await run(["--output", "yaml", "demo", "list"]);
		const err = cap.err();
		cap.restore();
		expect(JSON.parse(err).code).toBe("VALIDATION_ERROR");
		expect(process.exitCode).toBe(2);
	});

	test("--output csv routes through the generic renderer", async () => {
		setTTY(true);
		const cap = spyStreams();
		await run(["--output", "csv", "demo", "list"]);
		const out = cap.out();
		cap.restore();
		expect(out).toContain("id,name");
		expect(out).toContain("1,Alpha");
	});

	test("--fields filters columns through the adapter", async () => {
		setTTY(false);
		const cap = spyStreams();
		await run(["--fields", "id", "demo", "list"]);
		const out = cap.out();
		cap.restore();
		const parsed = JSON.parse(out);
		expect(parsed.items[0]).toHaveProperty("id");
		expect(parsed.items[0]).not.toHaveProperty("name");
	});

	test("ctx.output.explicit is true only when a format flag was typed", async () => {
		const seen: unknown[] = [];
		const cmd: ElnoraCommand = {
			...demoCmd,
			async execute(_input, ctx) {
				seen.push(ctx.output.explicit);
				return null;
			},
		};
		for (const tty of [false, true]) {
			setTTY(tty);
			await run(["demo", "list"], cmd);
			await run(["demo", "list", "--quiet"], cmd);
		}
		expect(seen).toEqual([false, false, false, false]);

		seen.length = 0;
		for (const flags of [["--json"], ["--md"], ["--output", "table"], ["--compact"], ["--fields", "id"]]) {
			await run(["demo", "list", ...flags], cmd);
		}
		expect(seen).toEqual([true, true, true, true, true]);
	});

	/** Run a command that returns `result`; returns its stdout and the exit code it left. */
	async function runReturning(result: unknown) {
		setTTY(false);
		process.exitCode = undefined;
		const cap = spyStreams();
		await run(["demo", "list"], { ...demoCmd, execute: async () => result });
		const out = cap.out();
		cap.restore();
		return { out, exitCode: process.exitCode };
	}

	const ok = { item: "a", success: true };
	const failed = (exitCode?: number) => ({ item: "b", success: false, error: "no", ...(exitCode ? { exitCode } : {}) });
	const summary = (...results: { success: boolean }[]) => ({
		action: "demo",
		total: results.length,
		failedCount: results.filter((r) => !r.success).length,
		results,
	});

	test("a bulk result with one failed item exits 1 and still prints the summary", async () => {
		const result = summary(ok, failed(3));
		const { out, exitCode } = await runReturning(result);
		expect(JSON.parse(out)).toEqual(result);
		expect(exitCode).toBe(1);
	});

	test("a bulk result where every item failed with exit code 3 exits 3", async () => {
		expect((await runReturning(summary(failed(3), failed(3)))).exitCode).toBe(3);
	});

	test.each([
		["different exit codes", summary(failed(3), failed(4))],
		["no exit codes", summary(failed(), failed())],
	])("a bulk result where every item failed with %s exits 1", async (_name, result) => {
		expect((await runReturning(result)).exitCode).toBe(1);
	});

	test("a list of rows follows the same rule", async () => {
		expect((await runReturning([ok, failed(3)])).exitCode).toBe(1);
		expect((await runReturning([failed(3), failed(3)])).exitCode).toBe(3);
	});

	test.each([
		["a bulk result without failures", summary(ok, ok)],
		["a list without failures", [ok, ok]],
		["a list without a success field", [{ id: "1" }, "text", null]],
		["an empty list", []],
	])("%s does not change the exit code", async (_name, result) => {
		expect((await runReturning(result)).exitCode).toBeUndefined();
	});

	test("an API answer that only has a failedCount field does not change the exit code", async () => {
		expect((await runReturning({ id: "1", failedCount: 2 })).exitCode).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------
// buildProgram — boolean flags: only what the user typed is sent
// ---------------------------------------------------------------------------

describe("buildProgram boolean flags", () => {
	let origOutTTY: boolean | undefined;
	let origErrTTY: boolean | undefined;
	let origExit: number | string | undefined;

	beforeEach(() => {
		origOutTTY = process.stdout.isTTY;
		origErrTTY = process.stderr.isTTY;
		origExit = process.exitCode;
		process.exitCode = undefined;
		setTTY(false);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		Object.defineProperty(process.stdout, "isTTY", { value: origOutTTY, configurable: true });
		Object.defineProperty(process.stderr, "isTTY", { value: origErrTTY, configurable: true });
		process.exitCode = origExit;
	});

	/** Run `demo set` with one boolean field; returns the inputs that reached execute, and stderr. */
	async function runSet(shape: z.ZodRawShape, args: string[]) {
		const received: unknown[] = [];
		const cmd: ElnoraCommand = {
			...demoCmd,
			name: "demo.set",
			inputSchema: z.object(shape),
			async execute(input) {
				received.push(input);
				return { ok: true };
			},
		};
		const cap = spyStreams();
		await buildProgram(makeRegistry(cmd)).parseAsync(["node", "elnora", "demo", "set", ...args]);
		const err = cap.err();
		cap.restore();
		return { received, err };
	}

	test("an optional boolean that was not typed is left out of the input", async () => {
		const { received } = await runSet({ shared: z.boolean().optional() }, []);
		expect(received).toHaveLength(1);
		expect(received[0]).not.toHaveProperty("shared");
	});

	test("a required boolean that was not typed stops with exit 2 and does not run", async () => {
		const { received, err } = await runSet({ enabled: z.boolean() }, []);
		expect(received).toEqual([]);
		expect(JSON.parse(err)).toMatchObject({ code: "VALIDATION_ERROR", error: expect.stringContaining("enabled") });
		expect(process.exitCode).toBe(2);
	});

	test.each([
		["optional", z.boolean().optional()],
		["required", z.boolean()],
		["default true", z.boolean().default(true)],
	])("--no-shared sends false and --shared sends true (%s)", async (_kind, shared) => {
		expect((await runSet({ shared }, ["--no-shared"])).received).toEqual([{ shared: false }]);
		expect((await runSet({ shared }, ["--shared"])).received).toEqual([{ shared: true }]);
	});

	test("a camelCase boolean has a --no- form too", async () => {
		const { received } = await runSet({ ownDrive: z.boolean().optional() }, ["--no-own-drive"]);
		expect(received).toEqual([{ ownDrive: false }]);
	});

	test("a boolean with .default(true) stays true when it was not typed", async () => {
		const { received } = await runSet({ live: z.boolean().default(true) }, []);
		expect(received).toEqual([{ live: true }]);
	});

	test("a boolean with .default(false) is unchanged", async () => {
		const shape = { dryRun: z.boolean().default(false) };
		expect((await runSet(shape, [])).received).toEqual([{ dryRun: false }]);
		expect((await runSet(shape, ["--dry-run"])).received).toEqual([{ dryRun: true }]);

		const cmd: ElnoraCommand = { ...demoCmd, inputSchema: z.object(shape) };
		const sub = buildProgram(makeRegistry(cmd)).commands[0].commands[0];
		expect(sub.options.map((o) => o.long)).not.toContain("--no-dry-run");
	});
});

// ---------------------------------------------------------------------------
// buildProgram — stdin "-" substitution
// ---------------------------------------------------------------------------

const sendCmd: ElnoraCommand = {
	name: "demo.send",
	group: "demo",
	description: "Send a demo message",
	stdinField: "message",
	inputSchema: z.object({ message: z.string().min(1) }),
	outputSchema: z.any(),
	async execute(input: unknown) {
		return { received: (input as { message: string }).message };
	},
	formatOutput(output: unknown) {
		return JSON.stringify(output);
	},
};

describe("buildProgram stdin '-' substitution", () => {
	const realStdin = process.stdin;
	let origExit: number | string | undefined;

	beforeEach(() => {
		origExit = process.exitCode;
		Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
		Object.defineProperty(process.stderr, "isTTY", { value: false, configurable: true });
	});
	afterEach(() => {
		vi.restoreAllMocks();
		Object.defineProperty(process, "stdin", { value: realStdin, configurable: true });
		process.exitCode = origExit;
	});

	function fakeStdin(content: string | null, isTTY: boolean) {
		const fake = new PassThrough() as PassThrough & { isTTY?: boolean };
		fake.isTTY = isTTY;
		if (content !== null) {
			fake.write(content);
			fake.end();
		}
		Object.defineProperty(process, "stdin", { value: fake, configurable: true });
	}

	async function runSend(cmd: ElnoraCommand, args: string[]) {
		const program = buildProgram(makeRegistry(cmd));
		await program.parseAsync(["node", "elnora", "demo", "send", ...args]);
	}

	test("reads the field from piped stdin when value is '-'", async () => {
		fakeStdin("hello world\n", false);
		const cap = spyStreams();
		await runSend(sendCmd, ["--message", "-"]);
		const out = cap.out();
		cap.restore();
		expect(JSON.parse(out).received).toBe("hello world");
	});

	test("keeps internal newlines, strips one trailing newline", async () => {
		fakeStdin("line1\nline2\n", false);
		const cap = spyStreams();
		await runSend(sendCmd, ["--message", "-"]);
		const out = cap.out();
		cap.restore();
		expect(JSON.parse(out).received).toBe("line1\nline2");
	});

	test("'-' with stdin a TTY → ValidationError, exit 2 (no hang)", async () => {
		fakeStdin(null, true);
		const cap = spyStreams();
		await runSend(sendCmd, ["--message", "-"]);
		const err = cap.err();
		cap.restore();
		expect(JSON.parse(err).code).toBe("VALIDATION_ERROR");
		expect(process.exitCode).toBe(2);
	});

	test("empty pipe → Zod min(1) ValidationError", async () => {
		fakeStdin("", false);
		const cap = spyStreams();
		await runSend(sendCmd, ["--message", "-"]);
		const err = cap.err();
		cap.restore();
		expect(JSON.parse(err).code).toBe("VALIDATION_ERROR");
	});

	test("a non-'-' value is used verbatim (stdin not read)", async () => {
		fakeStdin("SHOULD NOT BE READ", false);
		const cap = spyStreams();
		await runSend(sendCmd, ["--message", "literal"]);
		const out = cap.out();
		cap.restore();
		expect(JSON.parse(out).received).toBe("literal");
	});

	test("a command WITHOUT stdinField treats '-' as a literal value", async () => {
		const noStdin: ElnoraCommand = { ...sendCmd, stdinField: undefined };
		fakeStdin("SHOULD NOT BE READ", false);
		const cap = spyStreams();
		await runSend(noStdin, ["--message", "-"]);
		const out = cap.out();
		cap.restore();
		expect(JSON.parse(out).received).toBe("-");
	});
});

// Every declared stdinField must reference a real field in its command's schema.
describe("stdinField validity", () => {
	test("each command's stdinField exists in its input schema", async () => {
		const { buildRegistry } = await import("../../src/core/build-registry.js");
		const registry = buildRegistry();
		for (const cmd of registry.all()) {
			if (!cmd.stdinField) continue;
			const fields = zodToCommanderOptions(cmd.inputSchema).map((o) => {
				const token = o.flags.trim().split(/\s+/)[0];
				return token
					.replace(/^--/, "")
					.replace(/[<>[\]]/g, "")
					.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
			});
			expect(fields).toContain(cmd.stdinField);
		}
	});
});

// ---------------------------------------------------------------------------
// buildProgram — positional --version & global option placement
// ---------------------------------------------------------------------------

describe("buildProgram positional --version and global options", () => {
	let origOutTTY: boolean | undefined;
	let origErrTTY: boolean | undefined;
	let origExit: number | string | undefined;

	beforeEach(() => {
		origOutTTY = process.stdout.isTTY;
		origErrTTY = process.stderr.isTTY;
		origExit = process.exitCode;
	});

	afterEach(() => {
		vi.restoreAllMocks();
		Object.defineProperty(process.stdout, "isTTY", { value: origOutTTY, configurable: true });
		Object.defineProperty(process.stderr, "isTTY", { value: origErrTTY, configurable: true });
		process.exitCode = origExit;
	});

	function makeRestoreCmd(onExecute: (input: Record<string, unknown>) => void): ElnoraCommand {
		return {
			name: "skills.restore",
			group: "skills",
			description: "Restore an earlier version of a skill",
			inputSchema: z.object({
				scope: z.enum(["user", "org"]),
				slug: z.string().min(1),
				version: z.coerce.number().int().min(1),
			}),
			outputSchema: z.any(),
			async execute(input: unknown) {
				const rec = input as Record<string, unknown>;
				onExecute(rec);
				return { restored: true, ...rec };
			},
			formatOutput(output: unknown) {
				return JSON.stringify(output, null, 2);
			},
		};
	}

	test.each(["--version", "-V"])("root %s prints CLI VERSION and exits 0", async (flag) => {
		const cap = spyStreams();
		const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
			throw new Error(`EXIT:${code}`);
		}) as never);
		const program = buildProgram(makeRegistry(demoCmd));
		await expect(program.parseAsync(["node", "elnora", flag])).rejects.toThrow("EXIT:0");
		expect(exitSpy).toHaveBeenCalledWith(0);
		expect(cap.out().trim()).toBe(VERSION);
		cap.restore();
	});

	test("subcommand --help shows the command's description", async () => {
		const cap = spyStreams();
		vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
			throw new Error(`EXIT:${code}`);
		}) as never);
		const program = buildProgram(makeRegistry(demoCmd));
		await expect(program.parseAsync(["node", "elnora", "demo", "list", "--help"])).rejects.toThrow("EXIT:0");
		const out = cap.out();
		cap.restore();
		expect(out).toContain(demoCmd.description);
	});

	test("subcommand --version reaches handler with parsed number instead of printing CLI version", async () => {
		setTTY(false);
		const received: Record<string, unknown>[] = [];
		const cap = spyStreams();
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			throw new Error("UNEXPECTED_EXIT");
		}) as never);
		const program = buildProgram(makeRegistry(makeRestoreCmd((inp) => received.push(inp))));

		await program.parseAsync([
			"node",
			"elnora",
			"skills",
			"restore",
			"--scope",
			"user",
			"--slug",
			"s",
			"--version",
			"1",
		]);

		const out = cap.out();
		cap.restore();
		expect(exitSpy).not.toHaveBeenCalled();
		expect(received).toEqual([{ scope: "user", slug: "s", version: 1 }]);
		expect(JSON.parse(out)).toEqual({ restored: true, scope: "user", slug: "s", version: 1 });
	});

	test("--json works both before and after a subcommand with --version", async () => {
		setTTY(true);
		for (const args of [
			["--json", "skills", "restore", "--scope", "user", "--slug", "s", "--version", "1"],
			["skills", "restore", "--scope", "user", "--slug", "s", "--version", "1", "--json"],
		]) {
			const received: Record<string, unknown>[] = [];
			const cap = spyStreams();
			const program = buildProgram(makeRegistry(makeRestoreCmd((inp) => received.push(inp))));
			await program.parseAsync(["node", "elnora", ...args]);
			const out = cap.out();
			cap.restore();
			expect(received).toEqual([{ scope: "user", slug: "s", version: 1 }]);
			expect(JSON.parse(out)).toEqual({ restored: true, scope: "user", slug: "s", version: 1 });
		}
	});

	test("--compact works both before and after a subcommand", async () => {
		setTTY(true);
		for (const args of [
			["--compact", "demo", "list"],
			["demo", "list", "--compact"],
		]) {
			const cap = spyStreams();
			const program = buildProgram(makeRegistry(demoCmd));
			await program.parseAsync(["node", "elnora", ...args]);
			const out = cap.out().trim();
			cap.restore();
			expect(out).not.toContain("\n");
			expect(JSON.parse(out).totalCount).toBe(1);
		}
	});

	test("standalone whoami and config show accept --json before or after the command", async () => {
		setTTY(true);
		for (const args of [
			["--json", "whoami"],
			["whoami", "--json"],
		]) {
			const lines: string[] = [];
			const logSpy = vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
				lines.push(String(msg));
			});
			const program = buildProgram(makeRegistry(demoCmd));
			addWhoamiCommand(program);
			await program.parseAsync(["node", "elnora", ...args]);
			logSpy.mockRestore();
			expect(JSON.parse(lines.join("\n"))).toMatchObject({ email: "user@example.com", profile: "default" });
		}

		for (const args of [
			["--json", "config", "show"],
			["config", "show", "--json"],
		]) {
			const lines: string[] = [];
			const logSpy = vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
				lines.push(String(msg));
			});
			const program = buildProgram(makeRegistry(demoCmd));
			addConfigCommand(program);
			await program.parseAsync(["node", "elnora", ...args]);
			logSpy.mockRestore();
			expect(JSON.parse(lines.join("\n"))).toMatchObject({ active_profile: "default" });
		}
	});
});
