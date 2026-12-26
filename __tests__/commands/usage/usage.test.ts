import { expect, test } from "vitest";
import { zodToCommanderOptions } from "../../../src/adapters/cli.js";
import { registerUsageCommands } from "../../../src/commands/usage/index.js";

test("the grouping help does not offer service", () => {
	const help = registerUsageCommands().flatMap((command) =>
		zodToCommanderOptions(command.inputSchema)
			.filter((option) => option.flags.startsWith("--by "))
			.map((option) => option.description),
	);
	expect(help.length).toBeGreaterThan(0);
	for (const text of help) {
		expect(text).not.toContain("service");
		expect(text).toContain(
			"section, group, item, model, provider, route, role, member, task, paid_by, paid_from or outcome",
		);
	}
});
