import { describe, expect, test, vi } from "vitest";
import { zodToCommanderOptions } from "../../../src/adapters/cli.js";
import { connectionsCreate } from "../../../src/commands/connections/index.js";
import type { CommandContext } from "../../../src/core/command.js";

describe("connections.create", () => {
	test("does not expose partnerId on user-scoped machine connections", () => {
		const flags = zodToCommanderOptions(connectionsCreate.inputSchema).map((o) => o.flags);
		expect(flags.some((f) => f.includes("partner-id"))).toBe(false);
		expect("partnerId" in connectionsCreate.inputSchema.shape).toBe(false);
	});

	test("posts user-scoped connection payload without provider field", async () => {
		const post = vi.fn().mockResolvedValue({ id: "conn-1" });
		const ctx = {
			client: { post } as unknown as CommandContext["client"],
			profileName: "default",
			mode: "cli",
			output: { format: "json", compact: false },
		} as CommandContext;

		await connectionsCreate.execute(
			{
				name: "Lab MCP",
				url: "https://mcp.example.com",
				transport: "streamable_http",
				enabled: true,
				connect: false,
			},
			ctx,
		);

		expect(post).toHaveBeenCalledWith(
			"connections",
			{
				name: "Lab MCP",
				url: "https://mcp.example.com",
				transport: "streamable_http",
				headers: {},
				enabled: true,
				connect: false,
			},
			{ queryParams: { scope: "user" } },
		);
	});
});
