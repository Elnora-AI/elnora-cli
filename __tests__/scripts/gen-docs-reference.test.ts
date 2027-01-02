import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { buildProgram } from "../../src/adapters/cli.js";
import { addRunCommand } from "../../src/commands/run.js";
import { addStandaloneCommands } from "../../src/commands/standalone.js";
import { buildRegistry } from "../../src/core/build-registry.js";

const dir = mkdtempSync(join(tmpdir(), "elnora-docs-"));
const page = (file: string) => readFileSync(join(dir, file), "utf8");

beforeAll(async () => {
	const argv = process.argv;
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		process.argv = ["node", "gen-docs-reference", "--out", dir];
		await import("../../scripts/gen-docs-reference.js");
	} finally {
		process.argv = argv;
		log.mockRestore();
	}
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The first cell of each table row: `<task-id>`, `--message <value>`. */
const flagsIn = (text: string) =>
	[...text.matchAll(/^\| `((?:--|<)[^`]+)`/gm)].flatMap(([, flags]) => flags.split(", "));

test("the page of elnora run lists the options of its help, not the global ones that it ignores", () => {
	const text = page("run.mdx");
	const listed = flagsIn(text);

	const program = new Command();
	addRunCommand(program);
	const help = program.commands[0].helpInformation();
	expect(listed).toContain("--workdir <dir>");
	for (const flags of listed) expect(help).toContain(flags);
	expect(text).toContain("`--json`");
});

test("every command page shows what the CLI accepts: its arguments in order, and all its options", () => {
	const registry = buildRegistry();
	const program = buildProgram(registry);
	const kebab = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
	const commands = new Map(
		registry
			.all()
			.filter((c) => !c.annotations?.internal)
			.map((c) => {
				const [group, ...rest] = c.name.split(".");
				return [`elnora ${group} ${kebab(rest.join("-"))}`, c];
			}),
	);
	const wrong: string[] = [];
	const seen = new Set<string>();
	let checked = 0;

	for (const file of readdirSync(dir).filter((f) => f.endsWith(".mdx") && !["index.mdx", "run.mdx"].includes(f))) {
		for (const section of page(file)
			.split(/^## (?=elnora )/m)
			.slice(1)) {
			const [, group, name] = section.slice(0, section.indexOf("\n")).split(" ");
			const command = program.commands.find((c) => c.name() === group)?.commands.find((c) => c.name() === name);
			const args = command?.registeredArguments.map((a) => `<${a.name()}>`) ?? [];
			const options = command?.options.filter((o) => !o.hidden) ?? [];
			const required = options.filter((o) => o.required).map((o) => o.flags);

			const usage = section.match(/^```bash\nelnora \S+ \S+(.*)\n```/m)?.[1] ?? "no usage line";
			const shown = [...usage.matchAll(/ (--\S+ <[^>]+>|<[^>]+>)/g)].map((m) => m[1]);
			const expected = [...args, ...required];
			const listed = flagsIn(section);
			// What the command refuses to run without: the fields its own input check reports missing from nothing.
			const input = commands.get(`elnora ${group} ${name}`)?.inputSchema.safeParse({});
			const mandatory = (!input || input.success ? [] : input.error.issues)
				.filter((i) => i.path.length === 1)
				.map((i) => String(i.path[0]))
				.filter((k) => k !== "compact" && k !== "fields")
				.map(kebab)
				.sort();
			const markedYes = [...section.matchAll(/^\| `(?:--|<)([\w-]+)[^`]*` \| (?:\\\||[^|])* \| yes \|/gm)]
				.map((m) => m[1])
				.sort();
			if (
				!command ||
				!commands.has(`elnora ${group} ${name}`) ||
				shown.slice(0, args.length).join() !== args.join() ||
				[...shown].sort().join() !== expected.sort().join() ||
				listed.sort().join() !== [...args, ...options.map((o) => o.flags)].sort().join() ||
				markedYes.join() !== mandatory.join() ||
				usage.includes(",") ||
				mandatory.some((k) => !new RegExp(` (<${k}>|--${k})(?=[ ]|$)`).test(usage)) ||
				[...usage.matchAll(/ --([\w-]+)/g)].some((m) => !mandatory.includes(m[1]))
			)
				wrong.push(`elnora ${group} ${name}`);
			seen.add(`elnora ${group} ${name}`);
			checked++;
		}
	}

	expect(checked).toBe(commands.size);
	expect([...seen].sort()).toEqual([...commands.keys()].sort());
	expect(wrong).toEqual([]);
});

test("the CLI overview names every global flag and every command outside the groups", () => {
	const text = page("index.mdx");
	const program = new Command();
	const registry = buildRegistry();
	addStandaloneCommands(program, registry);

	for (const option of buildProgram(registry).options.filter((o) => o.long !== "--version"))
		expect(text).toContain(`| \`${option.flags}\` |`);
	// setup-claude is an old name for "setup claude".
	for (const name of program.commands.map((c) => c.name()).filter((n) => n !== "setup-claude"))
		expect(text).toContain(`\`elnora ${name}`);
});
