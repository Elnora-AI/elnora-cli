/**
 * Built-in MCP server with Streamable HTTP transport, real platform scope enforcement,
 * two-layer rate limiting, and JSON-RPC batch rejection.
 */

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import type { CommandRegistry } from "../core/registry.js";
import { sanitizeErrorMessage } from "../lib/errors.js";
import { createElnoraServer } from "./server.js";

export interface McpHttpConfig {
	port: number;
	host: string;
	tokenValidationUrl: string;
	mcpServiceKey: string;
}

interface ValidatedKeyInfo {
	userId: string;
	scopes: string[];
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

		const validated = await validateApiKeyWithPlatform(apiKey, config);
		if (!validated) {
			res.status(401).json({ error: "invalid_api_key", error_description: "API key rejected by platform" });
			return;
		}
		res.locals.auth = { apiKey, userId: validated.userId, scopes: validated.scopes };
		next();
	};

	app.post("/mcp", preAuthLimit, authenticate, authenticatedLimit, express.json({ limit: "1mb" }), async (req, res) => {
		// Reject JSON-RPC batch arrays to prevent rate-limit multiplication.
		if (Array.isArray(req.body)) {
			res.status(400).json({
				jsonrpc: "2.0",
				error: { code: -32600, message: "JSON-RPC batch requests are not supported" },
				id: null,
			});
			return;
		}

		const { apiKey, userId, scopes } = res.locals.auth as { apiKey: string; userId: string; scopes: string[] };
		const abortController = new AbortController();
		let server: ReturnType<typeof createElnoraServer> | undefined;
		let transport: StreamableHTTPServerTransport | undefined;
		try {
			const getContext = () => ({
				apiKey,
				clientId: `apikey:${userId}`,
				scopes,
				signal: abortController.signal,
			});
			server = createElnoraServer(registry, getContext, "http");
			transport = new StreamableHTTPServerTransport({
				sessionIdGenerator: undefined,
				enableJsonResponse: true,
			});

			res.on("close", () => {
				abortController.abort();
				transport?.close().catch(() => {});
				server?.close().catch(() => {});
			});

			await server.connect(transport);
			await transport.handleRequest(req, res, req.body);
		} catch (error) {
			transport?.close().catch(() => {});
			server?.close().catch(() => {});
			console.error(`MCP request error: ${sanitizeErrorMessage(error)}`);
			if (!res.headersSent) {
				res.status(500).json({ error: "internal_error", error_description: "MCP request failed" });
			}
		}
	});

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
	const httpServer = app.listen(config.port, config.host, () => {
		console.error(`Elnora MCP server running on http://${config.host}:${config.port}/mcp`);
		console.error(`Health check: http://${config.host}:${config.port}/health`);
		console.error("API Key auth: Send X-API-Key header");
	});

	const shutdown = (signal: string) => {
		console.error(`${signal} received — shutting down gracefully`);
		httpServer.close(() => process.exit(0));
		setTimeout(() => process.exit(1), 25_000).unref();
	};
	process.on("SIGTERM", () => shutdown("SIGTERM"));
	process.on("SIGINT", () => shutdown("SIGINT"));

	httpServer.on("error", (err: NodeJS.ErrnoException) => {
		if (err.code === "EADDRINUSE") {
			console.error(`Port ${config.port} is already in use`);
		} else {
			console.error(`HTTP server error: ${sanitizeErrorMessage(err)}`);
		}
		process.exit(1);
	});
}

async function validateApiKeyWithPlatform(apiKey: string, config: McpHttpConfig): Promise<ValidatedKeyInfo | null> {
	if (!apiKey.startsWith("elnora_live_")) return null;
	try {
		const response = await fetch(config.tokenValidationUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-Service-Key": config.mcpServiceKey },
			body: JSON.stringify({ token: apiKey }),
			redirect: "manual",
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) return null;
		const data = (await response.json()) as {
			valid?: boolean;
			userId?: string | number;
			user_id?: string | number;
			scopes?: string | string[];
		};
		const uid = data.userId ?? data.user_id;
		if (!data.valid || uid === undefined || uid === null || String(uid).length === 0) return null;
		let scopes: string[] = [];
		if (Array.isArray(data.scopes)) {
			scopes = data.scopes.filter((s): s is string => typeof s === "string" && s.length > 0);
		} else if (typeof data.scopes === "string" && data.scopes.trim().length > 0) {
			scopes = data.scopes.trim().split(/\s+/);
		}
		return { userId: String(uid), scopes };
	} catch {
		return null;
	}
}
