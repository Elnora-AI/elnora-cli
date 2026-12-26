import { expect, test, vi } from "vitest";
import { zodToCommanderOptions } from "../../../src/adapters/cli.js";
import { registerUsageCommands } from "../../../src/commands/usage/index.js";
import type { CommandContext } from "../../../src/core/command.js";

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

test("a CSV export has the file name that the platform gives", async () => {
	const contentDisposition = `attachment; filename="usage__.csv"; filename*=UTF-8''usage_%C3%B5.csv`;
	const getBytes = vi
		.fn()
		.mockResolvedValue({ bytes: Buffer.from("a,b"), contentType: "text/csv", contentDisposition });
	const ctx = { client: { getBytes }, mode: "cli" } as unknown as CommandContext;
	const exports = registerUsageCommands().filter((command) => command.name.endsWith("Csv"));
	expect(exports.length).toBeGreaterThan(0);
	for (const command of exports) {
		expect(await command.execute(command.inputSchema.parse({}), ctx)).toMatchObject({ fileName: "usage_õ.csv" });
	}
});

test("every usage command with days or presets sends the time zone", async () => {
	const get = vi.fn().mockResolvedValue({});
	const getBytes = vi.fn().mockResolvedValue({ bytes: Buffer.from("a,b"), contentType: "text/csv" });
	const ctx = { client: { get, getBytes }, mode: "cli" } as unknown as CommandContext;
	const names: string[] = [];
	for (const command of registerUsageCommands()) {
		if (!zodToCommanderOptions(command.inputSchema).some((option) => option.flags.startsWith("--tz "))) continue;
		names.push(command.name.replace("usage.", ""));
		await command.execute(command.inputSchema.parse({ tz: "Europe/Tallinn" }), ctx);
	}
	// The platform reads no time zone for the raw events.
	expect(names).toEqual(
		"summary query queryCsv activity activityCsv meQuery meQueryCsv meActivity meActivityCsv".split(" "),
	);
	const calls = [...get.mock.calls, ...getBytes.mock.calls];
	expect(calls).toHaveLength(names.length);
	for (const [, options] of calls) expect(options.queryParams).toMatchObject({ tz: "Europe/Tallinn" });
});

test("the help of a saved view shows that a filter is a list", () => {
	const help = registerUsageCommands().flatMap((command) =>
		zodToCommanderOptions(command.inputSchema).filter((option) => option.flags.startsWith("--query-json ")),
	);
	expect(help).toHaveLength(2);
	for (const option of help) expect(option.description).toContain('"category":["research"]');
});

test("grouped usage query commands forward --top in queryParams", async () => {
	const get = vi.fn().mockResolvedValue({});
	const getBytes = vi.fn().mockResolvedValue({ bytes: Buffer.from("a,b"), contentType: "text/csv" });
	const ctx = { client: { get, getBytes }, mode: "cli" } as unknown as CommandContext;
	const grouped = registerUsageCommands().filter((c) =>
		["usage.query", "usage.queryCsv", "usage.meQuery", "usage.meQueryCsv"].includes(c.name),
	);
	expect(grouped).toHaveLength(4);
	for (const command of grouped) {
		await command.execute(command.inputSchema.parse({ top: 7 }), ctx);
	}
	const calls = [...get.mock.calls, ...getBytes.mock.calls];
	expect(calls).toHaveLength(4);
	for (const [, options] of calls) expect(options.queryParams).toMatchObject({ top: 7 });
});
