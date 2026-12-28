import { describe, expect, test, vi } from "vitest";
import { zodToCommanderOptions } from "../../../src/adapters/cli.js";
import { connectionsCreate, connectionsUpdate } from "../../../src/commands/connections/index.js";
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

const optionsOf = (command: typeof connectionsCreate | typeof connectionsUpdate) =>
	zodToCommanderOptions(command.inputSchema);

describe("connections offer only what works", () => {
	test("rest is not offered", () => {
		const input = { name: "Lab", url: "https://mcp.example.com" };
		expect(connectionsCreate.inputSchema.safeParse({ ...input, transport: "sse" }).success).toBe(true);
		expect(connectionsCreate.inputSchema.safeParse({ ...input, transport: "rest" }).success).toBe(false);
		for (const command of [connectionsCreate, connectionsUpdate]) {
			const texts = [command.description, ...optionsOf(command).map((o) => o.description)];
			expect(texts.filter((text) => /\bREST\b|\bAPI base URL\b/.test(text))).toEqual([]);
		}
	});

	test("update offers no address", () => {
		expect(optionsOf(connectionsUpdate).filter((o) => o.flags.startsWith("--url"))).toEqual([]);
		expect(connectionsUpdate.description).toContain("create a new connection");
	});

	test("headers can be read from stdin on create and update", () => {
		for (const command of [connectionsCreate, connectionsUpdate]) {
			expect(command.stdinField).toBe("headersJson");
			const help = optionsOf(command).find((o) => o.flags.startsWith("--headers-json"))?.description;
			expect(help).toContain("shell history");
		}
	});

	test("create says how to use a key saved in Elnora", () => {
		expect(connectionsCreate.description).toContain("connections update <id> --secret-id <id>");
	});
});
