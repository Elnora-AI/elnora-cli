import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { attachGlobalOptions } from "../../src/adapters/cli.js";
import { addMcpCommands } from "../../src/commands/mcp/serve.js";
import { CommandRegistry } from "../../src/core/registry.js";
import { resolveApiKey } from "../../src/lib/profiles.js";

vi.mock("../../src/lib/profiles.js", { spy: true });
vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
	StdioServerTransport: class {
		start = async () => {};
		send = async () => {};
		close = async () => {};
	},
}));

afterEach(() => vi.restoreAllMocks());

test.each([
	["before the command", ["--profile", "uni", "mcp", "serve", "--stdio"], "uni"],
	["after the command", ["mcp", "serve", "--stdio", "--profile", "uni"], "uni"],
	["nowhere", ["mcp", "serve", "--stdio"], undefined],
])("mcp serve --stdio uses the profile given %s", async (_where, args, profile) => {
	vi.mocked(resolveApiKey).mockReturnValue("test-key");
	const program = new Command().enablePositionalOptions();
	attachGlobalOptions(program);
	addMcpCommands(program, new CommandRegistry());
	await program.parseAsync(args, { from: "user" });
	expect(vi.mocked(resolveApiKey).mock.calls).toEqual([[profile]]);
});
