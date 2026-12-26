/**
 * `elnora mcp serve` — start the built-in MCP server.
 * Defaults to 127.0.0.1 loopback bind for security (override via HOST or --host).
 */

import type { Command } from "commander";
import { attachGlobalOptions, resolveGlobalOptions } from "../../adapters/cli.js";
import type { CommandRegistry } from "../../core/registry.js";

function requireEnv(name: string): string {
	const value = process.env[name];
	if (!value) {
		throw new Error(`Required environment variable ${name} is not set`);
	}
	return value;
}

export function addMcpCommands(program: Command, registry: CommandRegistry): void {
	const mcp = program.command("mcp").enablePositionalOptions().description("MCP server management");
	attachGlobalOptions(mcp);

	const serveCmd = mcp
		.command("serve")
		.description("Start the built-in MCP server")
		.option("--http", "HTTP transport (default, for deployment)")
		.option("--stdio", "stdio transport (for local MCP clients)")
		.option("--port <port>", "HTTP port", process.env.PORT ?? "3000")
		.option("--host <host>", "HTTP bind address (default: 127.0.0.1)", process.env.HOST ?? "127.0.0.1")
		.action(async (opts, command: Command) => {
			if (opts.stdio) {
				const { startStdioServer } = await import("../../mcp/stdio-server.js");
				await startStdioServer(registry, resolveGlobalOptions(command).profile);
			} else {
				const { startHttpServer } = await import("../../mcp/http-server.js");
				await startHttpServer(registry, {
					port: Number.parseInt(opts.port, 10),
					host: opts.host,
					tokenValidationUrl: requireEnv("ELNORA_TOKEN_VALIDATION_URL"),
					mcpServiceKey: requireEnv("ELNORA_MCP_SERVICE_KEY"),
				});
			}
		});
	attachGlobalOptions(serveCmd);
}
