import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Mock homedir so all path constants in common.ts resolve under TEST_HOME
const TEST_HOME = mkdtempSync(join(tmpdir(), "elnora-doctor-test-"));
vi.mock("node:os", async () => {
	const actual = await vi.importActual<typeof import("node:os")>("node:os");
	return { ...actual, homedir: () => TEST_HOME };
});

// Make the shadow-install check deterministic (default: no installs found → the
// check skips, independent of the test machine's real PATH). Individual tests
// override detectAllInstalls to exercise the warn path. uninstallCommandFor stays real.
vi.mock("../../src/lib/install-discovery.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../src/lib/install-discovery.js")>();
	return { ...actual, detectAllInstalls: vi.fn(() => []) };
});

// Dynamic import after mock so constants are built with mocked homedir
const { addDoctorCommand } = await import("../../src/commands/doctor.js");
const { detectAllInstalls } = await import("../../src/lib/install-discovery.js");
const { VERSION } = await import("../../src/lib/config.js");

// Helper to capture console.error output
function captureStderr() {
	const lines: string[] = [];
	const spy = vi.spyOn(console, "error").mockImplementation((msg?: unknown) => {
		lines.push(typeof msg === "string" ? msg : String(msg));
	});
	return {
		getOutput: () => lines.join("\n"),
		restore: () => spy.mockRestore(),
	};
}

// Helper to install a default successful fetch mock.
// Matches by parsed URL hostname (not substring) to avoid CodeQL's
// "Incomplete URL substring sanitization" false positive — even in test
// code we shouldn't use url.includes("hostname"), because a malicious URL
// could contain the hostname as a substring elsewhere in the URL.
function installFetchMock(overrides?: Record<string, { status: number; body?: unknown }>) {
	globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
		const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		const parsed = new URL(rawUrl);
		const host = parsed.hostname;

		if (overrides) {
			for (const [overrideHost, spec] of Object.entries(overrides)) {
				if (host === overrideHost) {
					return new Response(spec.body != null ? JSON.stringify(spec.body) : "", { status: spec.status });
				}
			}
		}

		if (host === "platform.elnora.ai" && parsed.pathname.endsWith("/health")) {
			return new Response("{}", { status: 200 });
		}
		if (host === "registry.npmjs.org") {
			return new Response(JSON.stringify({ version: "1.3.5" }), { status: 200 });
		}
		if (host === "mcp.elnora.ai") {
			return new Response("", { status: 401 });
		}
		if (parsed.pathname.endsWith("/ai-server/health") || parsed.pathname.endsWith("/api/v1/health")) {
			return new Response("{}", { status: 200 });
		}
		return new Response("{}", { status: 200 });
	}) as typeof fetch;
}

describe("elnora doctor", () => {
	// A clean, isolated project dir so project-scope settings reads
	// (process.cwd()/.claude/settings.json) are deterministic across machines.
	let TEST_PROJECT: string;

	beforeEach(() => {
		installFetchMock();
		TEST_PROJECT = mkdtempSync(join(tmpdir(), "elnora-doctor-proj-"));
		vi.spyOn(process, "cwd").mockReturnValue(TEST_PROJECT);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		try {
			rmSync(TEST_HOME, { recursive: true, force: true });
			mkdirSync(TEST_HOME, { recursive: true });
		} catch {
			// ignore
		}
		try {
			rmSync(TEST_PROJECT, { recursive: true, force: true });
		} catch {
			// ignore
		}
	});

	test("checks the profile that the user names, and exits 1 when a check fails", async () => {
		const exitCodeBefore = process.exitCode;
		vi.stubEnv("ELNORA_API_KEY", undefined);
		vi.stubEnv("ELNORA_MCP_API_KEY", undefined);
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		try {
			await program.parseAsync(["node", "elnora", "doctor", "--profile", "uni"]);
			expect(capture.getOutput()).toContain("Profile 'uni' not found");
			expect(process.exitCode).toBe(1);
		} finally {
			capture.restore();
			vi.unstubAllEnvs();
			process.exitCode = exitCodeBefore;
		}
	});

	test.each([
		["the profile", undefined, "profile: uni ("],
		["the variable that has the key, because it wins over the profile", "test-key", "key: ELNORA_API_KEY ("],
	])("names %s when the sign-in works", async (_name, envKey, expected) => {
		mkdirSync(join(TEST_HOME, ".elnora"), { recursive: true });
		writeFileSync(join(TEST_HOME, ".elnora", "profiles.toml"), '[profiles.uni]\napi_key = "elnora_live_test"\n', {
			mode: 0o600,
		});
		vi.stubEnv("ELNORA_API_KEY", envKey);
		vi.stubEnv("ELNORA_MCP_API_KEY", undefined);
		const exitCodeBefore = process.exitCode;
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		try {
			await program.parseAsync(["node", "elnora", "doctor", "--profile", "uni"]);
			expect(capture.getOutput()).toContain(`Authenticated         ${expected}`);
		} finally {
			capture.restore();
			vi.unstubAllEnvs();
			process.exitCode = exitCodeBefore;
		}
	});

	test("renders three sections (CLI, Claude Code, MCP)", async () => {
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		expect(output).toContain("CLI");
		expect(output).toContain("Claude Code");
		expect(output).toContain("MCP");
		capture.restore();
	});

	test("skips Claude Code checks when ~/.claude/ missing", async () => {
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		// All three Claude Code checks should skip
		expect(output).toContain("(Claude Code not installed)");
		capture.restore();
	});

	test("passes plugin and skills checks when properly installed", async () => {
		// Pre-populate a fully-installed Claude Code + elnora plugin state
		const claude = join(TEST_HOME, ".claude");
		mkdirSync(join(claude, "plugins", "marketplaces", "elnora-plugins", "elnora", ".claude-plugin"), {
			recursive: true,
		});
		const skillsRoot = join(claude, "plugins", "marketplaces", "elnora-plugins", "elnora", "skills");
		for (const s of [
			"elnora-admin",
			"elnora-agent",
			"elnora-files",
			"elnora-folders",
			"elnora-orgs",
			"elnora-platform",
			"elnora-review",
			"elnora-search",
			"elnora-tasks",
		]) {
			mkdirSync(join(skillsRoot, s), { recursive: true });
			writeFileSync(join(skillsRoot, s, "SKILL.md"), "---\nname: x\n---\n");
		}
		writeFileSync(join(claude, "settings.json"), JSON.stringify({ enabledPlugins: { "elnora@elnora-plugins": true } }));
		writeFileSync(
			join(claude, "plugins", "marketplaces", "elnora-plugins", "elnora", ".claude-plugin", "plugin.json"),
			// Match the CLI version so the "Plugin version" check reports (matches CLI).
			// Using VERSION dynamically keeps the test valid across release-please bumps.
			JSON.stringify({ version: VERSION }),
		);

		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		// Verify the Claude Code section reports clean results
		expect(output).toMatch(/✓[^\n]*Plugin enabled.*elnora@elnora-plugins/);
		expect(output).toMatch(/✓[^\n]*Skills installed.*9 skills/);
		// Split the Plugin version check into a structure match + a literal
		// substring check so we don't have to build a regex from VERSION
		// (avoids regex-escaping pitfalls flagged by CodeQL).
		expect(output).toMatch(/✓[^\n]*Plugin version/);
		expect(output).toContain(`v${VERSION} (matches CLI)`);
		capture.restore();
	});

	test.each([
		[
			"passes with skills that this CLI does not know",
			["elnora-bulk", "elnora-tasks"],
			[],
			/✓[^\n]*Skills installed.*2 skills/,
		],
		["fails for a skill without its file", ["elnora-tasks"], ["elnora-bulk"], /✗[^\n]*Skills installed.*elnora-bulk/],
		["fails for a plugin without skills", [], [], /✗[^\n]*Skills installed.*none/],
	])("skills check %s", async (_what, whole, broken, expected) => {
		const root = join(TEST_HOME, ".claude", "plugins", "marketplaces", "elnora-plugins", "elnora", "skills");
		for (const name of ["", ...whole, ...broken]) mkdirSync(join(root, name), { recursive: true });
		for (const name of whole) writeFileSync(join(root, name, "SKILL.md"), "---\nname: x\n---\n");

		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		expect(capture.getOutput()).toMatch(expected);
		capture.restore();
	});

	describe("with a plugin that Claude Code installed", () => {
		const plugins = join(TEST_HOME, ".claude", "plugins");
		const checkout = join(plugins, "marketplaces", "elnora-plugins", "elnora");

		/** A plugin folder with one whole skill for each name. */
		function writePlugin(root: string, version: string, skills: string[]) {
			mkdirSync(join(root, ".claude-plugin"), { recursive: true });
			writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ version }));
			for (const name of skills) {
				mkdirSync(join(root, "skills", name), { recursive: true });
				writeFileSync(join(root, "skills", name, "SKILL.md"), "---\nname: x\n---\n");
			}
		}

		async function doctor(installs: Record<string, unknown>[]) {
			mkdirSync(plugins, { recursive: true });
			writeFileSync(
				join(plugins, "installed_plugins.json"),
				JSON.stringify({ version: 2, plugins: { "elnora@elnora-plugins": installs } }),
			);
			const capture = captureStderr();
			const program = new Command();
			addDoctorCommand(program);
			await program.parseAsync(["node", "elnora", "doctor"]);
			capture.restore();
			return capture.getOutput();
		}

		test("checks that copy, not the marketplace checkout", async () => {
			const installed = join(plugins, "cache", "elnora-plugins", "elnora", "1.0.0");
			writePlugin(installed, "1.0.0", ["elnora-tasks"]);
			writePlugin(checkout, VERSION, ["elnora-tasks", "elnora-files"]);

			const output = await doctor([{ scope: "user", installPath: installed }]);
			expect(output).toMatch(/✓[^\n]*Skills installed.*1 skills/);
			expect(output).toMatch(/![^\n]*Plugin version.*v1\.0\.0 \(CLI is/);
		});

		test("prefers the copy of this project", async () => {
			const cache = join(plugins, "cache", "elnora-plugins", "elnora");
			writePlugin(join(cache, "1.0.0"), "1.0.0", ["elnora-tasks"]);
			writePlugin(join(cache, "2.0.0"), "2.0.0", ["elnora-tasks", "elnora-files"]);

			const output = await doctor([
				{ scope: "project", projectPath: "/another/project", installPath: join(cache, "0.0.1") },
				{ scope: "user", installPath: join(cache, "1.0.0") },
				{ scope: "project", projectPath: TEST_PROJECT, installPath: join(cache, "2.0.0") },
			]);
			expect(output).toMatch(/✓[^\n]*Skills installed.*2 skills/);
		});

		test("falls back to the marketplace checkout when that copy is gone", async () => {
			writePlugin(checkout, VERSION, ["elnora-tasks", "elnora-files"]);
			const output = await doctor([{ scope: "user", installPath: join(plugins, "cache", "gone") }]);
			expect(output).toMatch(/✓[^\n]*Skills installed.*2 skills/);
		});

		test("fails for a SKILL.md that is a folder", async () => {
			const installed = join(plugins, "cache", "elnora-plugins", "elnora", "1.0.0");
			writePlugin(installed, "1.0.0", ["elnora-tasks"]);
			mkdirSync(join(installed, "skills", "elnora-files", "SKILL.md"), { recursive: true });

			const output = await doctor([{ scope: "user", installPath: installed }]);
			expect(output).toMatch(/✗[^\n]*Skills installed.*without SKILL\.md: elnora-files/);
		});
	});

	test("fails plugin check when settings.json has legacy entry only", async () => {
		const claude = join(TEST_HOME, ".claude");
		mkdirSync(claude, { recursive: true });
		writeFileSync(join(claude, "settings.json"), JSON.stringify({ enabledPlugins: { "elnora@elnora-ai": true } }));

		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		// Should fail with a hint about legacy entries
		expect(output).toMatch(/✗[^\n]*Plugin enabled.*legacy/);
		expect(output).toContain("elnora@elnora-ai");
		capture.restore();
	});

	test("warns when plugin version differs from CLI version", async () => {
		const claude = join(TEST_HOME, ".claude");
		mkdirSync(join(claude, "plugins", "marketplaces", "elnora-plugins", "elnora", ".claude-plugin"), {
			recursive: true,
		});
		const skillsRoot = join(claude, "plugins", "marketplaces", "elnora-plugins", "elnora", "skills");
		for (const s of [
			"elnora-admin",
			"elnora-agent",
			"elnora-files",
			"elnora-folders",
			"elnora-orgs",
			"elnora-platform",
			"elnora-review",
			"elnora-search",
			"elnora-tasks",
		]) {
			mkdirSync(join(skillsRoot, s), { recursive: true });
			writeFileSync(join(skillsRoot, s, "SKILL.md"), "---\nname: x\n---\n");
		}
		writeFileSync(join(claude, "settings.json"), JSON.stringify({ enabledPlugins: { "elnora@elnora-plugins": true } }));
		writeFileSync(
			join(claude, "plugins", "marketplaces", "elnora-plugins", "elnora", ".claude-plugin", "plugin.json"),
			JSON.stringify({ version: "1.2.0" }),
		);

		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		expect(output).toMatch(/![^\n]*Plugin version.*v1\.2\.0.*update the plugin, then restart Claude Code/);
		capture.restore();
	});

	test("warns when marketplace enabled but not cloned yet", async () => {
		const claude = join(TEST_HOME, ".claude");
		mkdirSync(claude, { recursive: true });
		writeFileSync(join(claude, "settings.json"), JSON.stringify({ enabledPlugins: { "elnora@elnora-plugins": true } }));

		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		// Plugin enabled but skills dir missing → skills check warns
		expect(output).toMatch(/![^\n]*Skills installed.*not cloned yet/);
		capture.restore();
	});

	test("passes MCP check on 401 (server up, unauthenticated)", async () => {
		installFetchMock({ "mcp.elnora.ai": { status: 401 } });
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		expect(output).toMatch(/✓[^\n]*Server reachable.*mcp\.elnora\.ai \(401/);
		capture.restore();
	});

	test.each([302, 503])("fails MCP check on %i", async (status) => {
		installFetchMock({ "mcp.elnora.ai": { status } });
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		expect(output).toMatch(new RegExp(`✗[^\\n]*Server unreachable.*${status}`));
		capture.restore();
	});

	test("fails the platform and AI server checks when they send the check to another page", async () => {
		// A redirect that fetch follows ends on a page that answers 200, such as a login.
		globalThis.fetch = vi.fn(async (_url, init) =>
			init?.redirect === "manual" ? new Response("", { status: 302 }) : new Response("{}"),
		) as typeof fetch;
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		capture.restore();
		expect(output).toMatch(/✗[^\n]*API unreachable.*302/);
		expect(output).toMatch(/✗[^\n]*AI Server unreachable.*302/);
	});

	test("checks the platform that ELNORA_API_URL names, not production", async () => {
		installFetchMock();
		vi.stubEnv("ELNORA_API_URL", "http://localhost:5325/api/v1");
		vi.resetModules();
		const { addDoctorCommand: addLocalDoctorCommand } = await import("../../src/commands/doctor.js");
		const capture = captureStderr();
		const program = new Command();
		addLocalDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		capture.restore();
		vi.unstubAllEnvs();
		vi.resetModules();

		expect(output).toMatch(/✓[^\n]*API reachable.*localhost \(200/);
		const urls = vi.mocked(globalThis.fetch).mock.calls.map(([url]) => String(url));
		expect(urls).toContain("http://localhost:5325/health");
		expect(urls.filter((url) => new URL(url).hostname === "platform.elnora.ai")).toEqual([]);
	});

	test("PATH check warns when neither install dir in PATH", async () => {
		const origPath = process.env.PATH;
		process.env.PATH = "/usr/local/bin:/usr/bin:/bin";
		try {
			const capture = captureStderr();
			const program = new Command();
			addDoctorCommand(program);
			await program.parseAsync(["node", "elnora", "doctor"]);
			const output = capture.getOutput();
			expect(output).toMatch(/![^\n]*PATH configured.*standard install dirs not in PATH/);
			capture.restore();
		} finally {
			process.env.PATH = origPath;
		}
	});

	test("summary line reflects pass/skip/fail counts", async () => {
		installFetchMock({ "mcp.elnora.ai": { status: 503 } });
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		// New skip-aware summary format: "N passed, N skipped, N failed."
		expect(output).toMatch(/\d+ passed/);
		expect(output).toMatch(/\d+ failed/);
		// Claude Code never launched in this env → those checks skip, not pass.
		expect(output).toMatch(/\d+ skipped/);
		capture.restore();
	});

	// ----- project-scope settings -----
	test("passes plugin check when enabled at project scope only", async () => {
		// User scope exists (so Claude Code counts as installed) but does NOT enable
		// the plugin; the project's .claude/settings.json does.
		const userClaude = join(TEST_HOME, ".claude");
		mkdirSync(userClaude, { recursive: true });
		writeFileSync(join(userClaude, "settings.json"), JSON.stringify({ enabledPlugins: {} }));
		const projClaude = join(TEST_PROJECT, ".claude");
		mkdirSync(projClaude, { recursive: true });
		writeFileSync(
			join(projClaude, "settings.json"),
			JSON.stringify({ enabledPlugins: { "elnora@elnora-plugins": true } }),
		);

		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		expect(output).toMatch(/✓[^\n]*Plugin enabled.*elnora@elnora-plugins.*project scope/);
		capture.restore();
	});

	// ----- skip is not counted as pass -----
	test("does not report 'All checks passed' when checks were skipped", async () => {
		// Fresh machine: Claude Code never installed → its 3 checks skip, plus the
		// shadow-install check skips (no active install resolvable under the test).
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		expect(output).not.toContain("All checks passed");
		expect(output).toMatch(/4 skipped/);
		capture.restore();
	});

	// ----- shadow-install detection -----
	test("warns about shadow installs with per-source uninstall commands", async () => {
		vi.mocked(detectAllInstalls).mockReturnValueOnce([
			{
				path: "/home/u/.elnora/bin/elnora",
				realPath: "/home/u/.elnora/bin/elnora",
				pathDir: "/home/u/.elnora/bin",
				source: "binary",
				active: true,
			},
			{
				path: "/usr/local/bin/elnora",
				realPath: "/usr/local/bin/elnora",
				pathDir: "/usr/local/bin",
				source: "npm",
				active: false,
			},
		]);
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		const output = capture.getOutput();
		expect(output).toMatch(/![^\n]*Shadow installs/);
		expect(output).toContain("/usr/local/bin/elnora");
		expect(output).toContain("npm uninstall -g @elnora-ai/cli");
		capture.restore();
	});

	test("passes when there is a single (active) install", async () => {
		vi.mocked(detectAllInstalls).mockReturnValueOnce([
			{
				path: "/home/u/.elnora/bin/elnora",
				realPath: "/home/u/.elnora/bin/elnora",
				pathDir: "/home/u/.elnora/bin",
				source: "binary",
				active: true,
			},
		]);
		const capture = captureStderr();
		const program = new Command();
		addDoctorCommand(program);
		await program.parseAsync(["node", "elnora", "doctor"]);
		expect(capture.getOutput()).toMatch(/✓[^\n]*No shadow installs/);
		capture.restore();
	});
});
