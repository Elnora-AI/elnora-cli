import { describe, expect, test } from "vitest";
import { zodToCommanderOptions } from "../../../src/adapters/cli.js";
import { routinesCreate, routinesUpdate } from "../../../src/commands/routines/index.js";
import { buildRegistry } from "../../../src/core/build-registry.js";
import type { ElnoraCommand } from "../../../src/core/command.js";

const WAITS = "It waits until its owner clicks Save routine in Elnora under Settings > Routines.";

const flagsOf = (command: ElnoraCommand) => zodToCommanderOptions(command.inputSchema).map((o) => o.flags);

describe("routine writes", () => {
	test("create says that the owner must click Save routine", () => {
		expect(routinesCreate.description).toContain(WAITS);
	});

	test("update says that pausing works at once", () => {
		expect(routinesUpdate.description).toContain(WAITS);
		expect(routinesUpdate.description).toContain("Pausing and resuming work at once.");
	});

	test("update offers no command fields", () => {
		expect(flagsOf(routinesUpdate).filter((f) => f.startsWith("--command-"))).toEqual([]);
		expect(routinesUpdate.description).not.toMatch(/command/i);
		// They are still set when a command routine is created.
		expect(flagsOf(routinesCreate).filter((f) => f.startsWith("--command-"))).toHaveLength(2);
	});
});

test("no command text says to leave a flag out", () => {
	const hits = buildRegistry()
		.all()
		.filter((command) =>
			[command.description, ...zodToCommanderOptions(command.inputSchema).map((o) => o.description)].some((text) =>
				text.includes("omit for false"),
			),
		)
		.map((command) => command.name);
	expect(hits).toEqual([]);
});
