/**
 * Built-in MCP server with Streamable HTTP transport and API key auth.
 */

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import type { CommandRegistry } from "../core/registry.js";
import { createElnoraServer } from "./server.js";

export interface McpHttpConfig {
	port: number;
	host: string;
	tokenValidationUrl: string;
	mcpServiceKey: string;
}

export function createHttpApp(registry: CommandRegistry, config: McpHttpConfig): express.Application {
	const app = express();

	// Security headers (CoSAI MCP-T7)
	app.use((_req, res, next) => {
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.setHeader("X-Frame-Options", "DENY");
		res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
		res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
		res.setHeader("Cache-Control", "no-store");
		next();
	});

	// Health check
	app.get("/health", (_req, res) => {
		res.json({ status: "ok", service: "elnora-mcp" });
	});

	const limitOptions = {
		windowMs: 60_000,
		standardHeaders: "draft-7",
		legacyHeaders: false,
		message: { error: "rate_limit_exceeded", error_description: "Too many requests. Please retry later." },
	} as const;
	const preAuthLimit = rateLimit({
		...limitOptions,
		limit: 175,
		validate: { xForwardedForHeader: false, forwardedHeader: false },
	});
	const authenticatedLimit = rateLimit({
		...limitOptions,
		limit: 150,
		keyGenerator: (_req, res) => res.locals.auth.userId,
	});

	const authenticate: RequestHandler = async (req, res, next) => {
		const apiKey = req.headers["x-api-key"];
		if (typeof apiKey !== "string" || !apiKey) {
			res.status(401).json({ error: "missing_api_key", error_description: "X-API-Key header required" });
			return;
		}

		const userId = await validateApiKeyWithPlatform(apiKey, config);
		if (!userId) {
			res.status(401).json({ error: "invalid_api_key", error_description: "API key rejected by platform" });
			return;
		}
		res.locals.auth = { apiKey, userId };
		next();
	};

	app.post("/mcp", preAuthLimit, authenticate, authenticatedLimit, express.json({ limit: "1mb" }), async (req, res) => {
		const { apiKey, userId } = res.locals.auth;
		let server: ReturnType<typeof createElnoraServer> | undefined;
		let transport: StreamableHTTPServerTransport | undefined;
		try {
			const getContext = () => ({
				apiKey,
				clientId: `apikey:${userId}`,
				scopes: ["*"],
			});
			server = createElnoraServer(registry, getContext, "http");
			transport = new StreamableHTTPServerTransport({
				sessionIdGenerator: undefined,
				enableJsonResponse: true,
			});

			res.on("close", () => {
				transport?.close().catch(() => {});
				server?.close().catch(() => {});
			});

			await server.connect(transport);
			await transport.handleRequest(req, res, req.body);
		} catch (error) {
			transport?.close().catch(() => {});
			server?.close().catch(() => {});
			console.error("MCP request error:", error);
			if (!res.headersSent) {
				res.status(500).json({ error: "internal_error", error_description: "MCP request failed" });
			}
		}
	});

	// GET and DELETE on /mcp return 405 per MCP Streamable HTTP spec
	app.get("/mcp", (_req, res) => {
		res.status(405).json({ error: "method_not_allowed", error_description: "Stateless server — use POST" });
	});
	app.delete("/mcp", (_req, res) => {
		res.status(405).json({ error: "method_not_allowed", error_description: "Sessions not supported" });
	});

	return app;
}

export async function startHttpServer(registry: CommandRegistry, config: McpHttpConfig): Promise<void> {
	const app = createHttpApp(registry, config);
	// Start server
	const httpServer = app.listen(config.port, config.host, () => {
		console.error(`Elnora MCP server running on http://${config.host}:${config.port}/mcp`);
		console.error(`Health check: http://localhost:${config.port}/health`);
		console.error("API Key auth: Send X-API-Key header");
	});

	// Graceful shutdown — let in-flight requests drain before ECS kills the process
	const shutdown = (signal: string) => {
		console.error(`${signal} received — shutting down gracefully`);
		httpServer.close(() => process.exit(0));
		// Force-exit after 25s if connections haven't drained
		setTimeout(() => process.exit(1), 25_000).unref();
	};
	process.on("SIGTERM", () => shutdown("SIGTERM"));
	process.on("SIGINT", () => shutdown("SIGINT"));

	// Handle server-level errors
	httpServer.on("error", (err: NodeJS.ErrnoException) => {
		if (err.code === "EADDRINUSE") {
			console.error(`Port ${config.port} is already in use`);
		} else {
			console.error("HTTP server error:", err);
		}
		process.exit(1);
	});
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Validate API key against the Elnora platform's token validation endpoint. */
async function validateApiKeyWithPlatform(apiKey: string, config: McpHttpConfig): Promise<string | null> {
	try {
		const response = await fetch(config.tokenValidationUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-Service-Key": config.mcpServiceKey },
			body: JSON.stringify({ token: apiKey }),
			signal: AbortSignal.timeout(10_000),
		});
		const data = (await response.json()) as { valid?: boolean; user_id?: string | number };
		if (data.valid && data.user_id) return String(data.user_id);
		return null;
	} catch {
		return null;
	}
}
