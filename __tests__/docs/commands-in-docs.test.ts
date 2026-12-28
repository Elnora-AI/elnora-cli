/**
 * Every `elnora ...` call and every MCP tool name in the docs, the skills and the
 * smoke tests must exist. The calls are parsed by the real program; nothing runs.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { Command, CommanderError } from "commander";
import { describe, expect, it } from "vitest";
import { buildCliToolList, mapCliToConsolidated } from "../../scripts/audit-mcp-parity.js";
import { buildProgram } from "../../src/adapters/cli.js";
import { addStandaloneCommands } from "../../src/commands/standalone.js";
import { buildRegistry } from "../../src/core/build-registry.js";

const ROOT = new URL("../../", import.meta.url);

function readDoc(file: string) {
	return { file, text: readFileSync(new URL(file, ROOT), "utf-8").replace(/\r\n/g, "\n") };
}

const DOCS = [
	...readdirSync(new URL("plugin/skills/", ROOT)).map((skill) => `plugin/skills/${skill}/SKILL.md`),
	"README.md",
	"INSTALL_FOR_AGENTS.md",
	"scripts/smoke-test-coldstart.sh",
	"scripts/smoke-test-coldstart.ps1",
	".github/ISSUE_TEMPLATE/bug_report.yml",
]
	.filter((file) => existsSync(new URL(file, ROOT)))
	.map(readDoc);

/** The plugin's other texts name MCP tools, but no commands. */
const TOOL_DOCS = [...DOCS, ...["plugin/README.md", "plugin/commands/protocol.md"].map(readDoc)];

const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;

// ---------------------------------------------------------------------------
// Find the calls
// ---------------------------------------------------------------------------

interface Call {
	line: number;
	words: string[];
	/** The text leaves arguments out on purpose, so only names and flags are checked. */
	partial: boolean;
}

const FENCED_BLOCK = /^[ \t]*```.*\n[\s\S]*?^[ \t]*```[ \t]*$/gm;
const INDENTED_CALL = /^(?: {4}|\t)[ \t]*(?:elnora|\$CLI) .*$/gm;
const INLINE_CODE = /(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[\s\S])+?(?<!`)\1(?!`)/g;

/** `elnora` or `$CLI` where a shell expects a command, not as an argument of another program. */
const CALL_START = /(?:^`*|[|;&(]|\b(?:if|then|do|else)[ \t])[ \t]*(?:\w+=\S*[ \t]+)*(?:elnora|\$CLI)(?=\s|$)/gm;

const TOKEN =
	/(?<space>(?:[ \t]|\\\n)+)|(?<end>[|&;)`\n])|(?<placeholder><[^\s<>][^<>\n]*>)|(?<comment>#|\d?>|<)|(?<more>(?:\.\.\.|…)(?=[\s`]|$))|"(?<double>(?:\\[\s\S]|[^"\\])*)"|'(?<single>[^']*)'|[\s\S]/g;

function readWords(text: string): { words: string[]; partial: boolean } {
	const words: string[] = [];
	let word: string | undefined;
	let partial = false;
	for (const { 0: token, index, groups = {} } of text.matchAll(TOKEN)) {
		if (groups.space) {
			if (word !== undefined) words.push(word);
			word = undefined;
			// A listing: "elnora files        Manage files".
			if (/^ {2,}[A-Z]/.test(text.slice(index))) return { words, partial: true };
		} else if (groups.end || (groups.comment && word === undefined)) {
			break;
		} else if (groups.more && word === undefined) {
			partial = true;
		} else {
			word = (word ?? "") + (groups.double ?? groups.single ?? token);
		}
	}
	if (word !== undefined) words.push(word);
	return { words, partial };
}

function callsIn(file: string, text: string): Call[] {
	const isScript = /\.(sh|ps1)$/.test(file);
	const prose = text.replace(FENCED_BLOCK, (block) => block.replace(/[^\n]/g, " "));
	const blocks = isScript
		? [{ 0: text, index: 0 }]
		: [...text.matchAll(FENCED_BLOCK), ...prose.matchAll(INDENTED_CALL)];
	const inline = isScript ? [] : [...prose.matchAll(INLINE_CODE)];

	const read = (code: string, index: number, inBlock: boolean): Call[] =>
		[...code.matchAll(CALL_START)].map((match) => {
			const end = match.index + match[0].length;
			const { words, partial } = readWords(code.slice(end));
			const complete = words.filter((word) => word !== "--help" && word !== "-h");
			return {
				line: lineAt(text, index + end),
				words: complete,
				partial: partial || !inBlock || complete.length < words.length,
			};
		});

	return [
		...blocks.flatMap((block) => read(block[0], block.index, true)),
		...inline.flatMap((span) => read(span[0].replace(/\n/g, " "), span.index, false)),
	]
		.filter(({ words }) => words.length > 0 && !words[0].startsWith("<")) // `elnora <group> <action> ...`
		.sort((a, b) => a.line - b.line);
}

// ---------------------------------------------------------------------------
// Check them
// ---------------------------------------------------------------------------

const registry = buildRegistry();
const program = buildProgram(registry);
addStandaloneCommands(program, registry);
program.command("hidden-example", { hidden: true }).action(() => {});

// Report parse errors by throwing, and stop before any command runs.
const makeParseOnly = (command: Command) => {
	command.exitOverride().configureOutput({ writeOut() {}, writeErr() {} });
	command.commands.forEach(makeParseOnly);
};
makeParseOnly(program);
/** The call parsed. The message says what is still wrong with it, if anything. */
class Parsed extends Error {}
program.hook("preAction", (_program, action) => {
	for (let command = action; command.parent; command = command.parent) {
		const { parent } = command;
		if (!parent.createHelp().visibleCommands(parent).includes(command)) throw new Parsed("hidden command");
	}
	throw new Parsed();
});

const INCOMPLETE = new Set([
	"commander.help",
	"commander.missingArgument",
	"commander.excessArguments",
	"commander.optionMissingArgument",
]);

/** Why the call does not work, or undefined when it does. */
function problemWith({ words, partial }: Call): string | undefined {
	try {
		program.parse(words, { from: "user" });
	} catch (err) {
		if (err instanceof Parsed) return err.message || undefined;
		const { code, message } = err as CommanderError;
		if (code === "commander.version" || (partial && INCOMPLETE.has(code))) return undefined;
		if (code === "commander.help") return "needs a subcommand";
		return message.replace(/^error: /, "").split("\n")[0];
	}
}

function commandProblems(file: string, text: string): string[] {
	return callsIn(file, text).flatMap((call) => {
		const problem = problemWith(call);
		return problem ? [`${file}:${call.line}: ${problem} (elnora ${call.words.join(" ")})`] : [];
	});
}

const TOOLS = new Set([
	"elnora_whoami",
	...buildCliToolList().flatMap(({ name }) => [name, mapCliToConsolidated(name)?.tool ?? name]),
]);
/** Named in the elnora-agent skill as examples of tools that do not exist. */
const MADE_UP_TOOLS = new Set(["elnora_run_agent", "elnora_ask_agent"]);

function toolProblems(file: string, text: string): string[] {
	return [...text.matchAll(/(?<=__|[^\w-]|^)elnora_[a-zA-Z][\w-]*/g)]
		.filter(([name]) => !name.startsWith("elnora_live_") && !TOOLS.has(name) && !MADE_UP_TOOLS.has(name))
		.map(({ 0: name, index }) => `${file}:${lineAt(text, index)}: no such MCP tool (${name})`);
}

// ---------------------------------------------------------------------------

const block = (...lines: string[]) => ["```bash", ...lines, "```"].join("\n");

describe("commands in the docs", () => {
	it("the checker finds the mistakes it is made for", () => {
		const bad = block(
			"elnora projects list",
			"$CLI --compact tasks list --nope",
			"elnora files get <FILE_ID> --nope",
			"elnora tasks get",
			"elnora tasks get <TASK_ID> extra",
			"elnora health",
			"elnora projects list --help",
			"elnora hidden-example",
			"VAR=$(elnora tasks lost | jq -r .id) && elnora tasks list --lost",
			"elnora flags        Manage feature flags",
		);
		expect(commandProblems("bad.md", bad)).toEqual([
			"bad.md:2: unknown command 'projects' (elnora projects list)",
			"bad.md:3: unknown option '--nope' (elnora --compact tasks list --nope)",
			"bad.md:4: unknown option '--nope' (elnora files get <FILE_ID> --nope)",
			"bad.md:5: missing required argument 'task-id' (elnora tasks get)",
			expect.stringMatching(/^bad\.md:6: too many arguments/),
			"bad.md:7: needs a subcommand (elnora health)",
			"bad.md:8: unknown command 'projects' (elnora projects list)",
			"bad.md:9: hidden command (elnora hidden-example)",
			"bad.md:10: unknown command 'lost' (elnora tasks lost)",
			"bad.md:10: unknown option '--lost' (elnora tasks list --lost)",
			"bad.md:11: unknown command 'flags' (elnora flags)",
		]);

		const prose = "Run `elnora projects list` or `elnora tasks send ...\n--nope`.\n\n    elnora tasks list --nope";
		expect(commandProblems("bad.md", prose)).toEqual([
			"bad.md:1: unknown command 'projects' (elnora projects list)",
			"bad.md:1: unknown option '--nope' (elnora tasks send --nope)",
			"bad.md:4: unknown option '--nope' (elnora tasks list --nope)",
		]);
		expect(commandProblems("bad.ps1", "& elnora projects list --compact 2>$null")).toHaveLength(1);

		expect(toolProblems("bad.md", "| `elnora_projects_list` |\nmcp__elnora__elnora_flags_get")).toEqual([
			"bad.md:1: no such MCP tool (elnora_projects_list)",
			"bad.md:2: no such MCP tool (elnora_flags_get)",
		]);
	});

	it("the checker accepts good lines", () => {
		const good = [
			block(
				'elnora tasks send <TASK_ID> --message "Use <this>; then | stop" --stream > response.txt',
				"elnora completion bash >> ~/.bashrc",
				"$CLI --compact tasks messages <TASK_ID> | jq '.items[-1]'",
				'elnora tasks send <task-id> \\\n  --message "..." --wait   # waits --nope',
				"elnora tasks create --message 'A | B' --wait",
				"if elnora whoami --json >/dev/null 2>&1; then",
				"elnora --version",
				"elnora setup claude --help",
				"elnora open [page]         # Open platform in browser",
				"elnora tasks        Manage tasks",
				"claude mcp add elnora --transport http --scope user https://mcp.elnora.ai/mcp",
			),
			"Run commands as `elnora <group> <action> ...`, for example `elnora tasks create ... --stream > reply.txt`.",
			"The `elnora` program has `elnora setup <tool>` and `elnora mcp`; pipe with `elnora ... | jq`.",
		].join("\n");
		expect(commandProblems("good.md", good)).toEqual([]);
		expect(callsIn("good.md", good).map(({ words }) => words.join(" "))).toEqual([
			"tasks send <TASK_ID> --message Use <this>; then | stop --stream",
			"completion bash",
			"--compact tasks messages <TASK_ID>",
			"tasks send <task-id> --message ... --wait",
			"tasks create --message A | B --wait",
			"whoami --json",
			"--version",
			"setup claude",
			"open [page]",
			"tasks",
			"tasks create --stream",
			"setup <tool>",
			"mcp",
		]);

		const tools =
			"elnora_whoami, `elnora_tasks_list`, mcp__elnora__elnora_routines, elnora_<group>_<action>, elnora_live_abc";
		expect(toolProblems("good.md", tools)).toEqual([]);
	});

	it("every command and flag in the docs exists", () => {
		for (const { file, text } of DOCS) expect(callsIn(file, text), `no calls found in ${file}`).not.toHaveLength(0);
		expect(DOCS.flatMap(({ file, text }) => commandProblems(file, text))).toEqual([]);
	});

	it("every MCP tool name in the docs exists", () => {
		expect(TOOL_DOCS.flatMap(({ file, text }) => toolProblems(file, text))).toEqual([]);
	});
});
