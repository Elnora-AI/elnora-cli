import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { expect, test, vi } from "vitest";
import { addRunCommand } from "../../src/commands/run.js";

test("the page of elnora run lists the options of its help, not the global ones that it ignores", async () => {
	const dir = mkdtempSync(join(tmpdir(), "elnora-docs-"));
	const argv = process.argv;
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		process.argv = ["node", "gen-docs-reference", "--out", dir];
		await import("../../scripts/gen-docs-reference.js");
		const page = readFileSync(join(dir, "run.mdx"), "utf8");
		const listed = [...page.matchAll(/^\| `(--[^`]+)`/gm)].map(([, flags]) => flags);

		const program = new Command();
		addRunCommand(program);
		const help = program.commands[0].helpInformation();
		expect(listed).toContain("--workdir <dir>");
		for (const flags of listed) expect(help).toContain(flags);
		expect(page).toContain("`--json`");
	} finally {
		process.argv = argv;
		log.mockRestore();
		rmSync(dir, { recursive: true, force: true });
	}
});
