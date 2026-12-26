/**
 * stdio MCP transport — for local MCP clients.
 *
 * Available but not actively promoted. Uses the local profile's API key.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CommandRegistry } from "../core/registry.js";
import { resolveApiKey } from "../lib/profiles.js";
import { createElnoraServer } from "./server.js";

export async function startStdioServer(registry: CommandRegistry, profileName?: string): Promise<void> {
	const apiKey = resolveApiKey(profileName);
	const getContext = () => ({
		apiKey,
		clientId: "stdio",
		scopes: ["*"],
	});

	const server = createElnoraServer(registry, getContext, "stdio");
	const transport = new StdioServerTransport();
	await server.connect(transport);
}
