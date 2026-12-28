import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { addSetupCommand } from "../../src/commands/setup.js";
import { resolveApiKey } from "../../src/lib/profiles.js";
import { setupClaude } from "../../src/lib/setup/claude.js";
import { detectPlatforms } from "../../src/lib/setup/common.js";
import { setupCursor } from "../../src/lib/setup/cursor.js";

vi.mock("../../src/lib/profiles.js", { spy: true });
vi.mock("../../src/lib/setup/claude.js", () => ({ setupClaude: vi.fn(async () => true) }));
vi.mock("../../src/lib/setup/cursor.js", () => ({ setupCursor: vi.fn(() => true) }));
vi.mock("../../src/lib/setup/common.js", { spy: true });

const exitCodeBefore = process.exitCode;

afterEach(() => {
	vi.restoreAllMocks();
	process.exitCode = exitCodeBefore;
});

test("setup without a key keeps the key that Cursor has, and says what is missing", async () => {
	vi.mocked(detectPlatforms).mockReturnValue([
		{ name: "claude", label: "Claude Code", installed: true },
		{ name: "cursor", label: "Cursor", installed: true },
	]);
	vi.mocked(resolveApiKey).mockImplementation(() => {
		throw new Error("Profile 'default' not found.");
	});
	const lines = vi.spyOn(console, "error").mockImplementation(() => {});
	const program = new Command();
	addSetupCommand(program);
	await program.parseAsync(["setup"], { from: "user" });
	expect(setupClaude).toHaveBeenCalled();
	expect(setupCursor).not.toHaveBeenCalled();
	expect(lines.mock.calls.join("\n")).toContain("cursor: no API key found");
	expect(process.exitCode).toBe(1);
});
