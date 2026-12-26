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

	async function run(args: string[]) {
		const program = buildProgram(makeRegistry(demoCmd));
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
