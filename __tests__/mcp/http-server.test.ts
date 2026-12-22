import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildRegistry } from "../../src/core/build-registry.js";
import { createHttpApp, type McpHttpConfig } from "../../src/mcp/http-server.js";

describe("McpHttpConfig", () => {
	test("config shape is valid", () => {
		const config: McpHttpConfig = {
			port: 3000,
			host: "0.0.0.0",
			tokenValidationUrl: "https://platform.elnora.ai/api/internal/validate-token",
			mcpServiceKey: "test-service-key",
		};
		expect(config.port).toBe(3000);
		expect(config.host).toBe("0.0.0.0");
		expect(config.tokenValidationUrl).toContain("validate-token");
		expect(config.mcpServiceKey).toBe("test-service-key");
	});
});

describe("HTTP MCP", () => {
	const validationUrl = "https://test.invalid/validate-token";
	const fetchLocal = globalThis.fetch;
	let server: Server;
	let endpoint: string;
	const upstream = vi.fn<typeof fetch>();

	beforeEach(async () => {
		const app = createHttpApp(buildRegistry(), {
			port: 0,
			host: "127.0.0.1",
			tokenValidationUrl: validationUrl,
			mcpServiceKey: "test-service-key",
		});
		server = app.listen(0, "127.0.0.1");
		await once(server, "listening");
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Expected a localhost TCP listener");
		endpoint = `http://127.0.0.1:${address.port}/mcp`;
		upstream.mockReset();
		upstream.mockImplementation(async () => Response.json({ valid: true, user_id: "test-user" }));
		vi.stubGlobal("fetch", upstream);
	});

	afterEach(async () => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
	});

	function rpc(
		method: string,
		params: Record<string, unknown> = {},
		apiKey = "caller-test-key",
		extraHeaders: Record<string, string> = {},
	) {
		return fetchLocal(endpoint, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				"X-API-Key": apiKey,
				...extraHeaders,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
	}

	test("limits unauthenticated requests from one peer before upstream validation", async () => {
		upstream.mockImplementation(async () => Response.json({ valid: false }));
		for (let i = 0; i < 175; i++) {
			const response = await rpc("tools/list", {}, `invalid-test-key-${i}`);
			expect(response.status).toBe(401);
			await response.json();
		}
		const response = await rpc("tools/list", {}, "another-invalid-test-key", {
			"X-Forwarded-For": "192.0.2.1",
		});
		expect(response.status).toBe(429);
		expect(upstream).toHaveBeenCalledTimes(175);
	});

	test("shares the authenticated limit across keys for the same validated user", async () => {
		for (let i = 0; i < 150; i++) {
			const response = await rpc("tools/list", {}, `valid-test-key-${i}`);
			expect(response.status).toBe(200);
			await response.json();
		}
		const response = await rpc("tools/list", {}, "another-valid-test-key");
		expect(response.status).toBe(429);
		expect(upstream).toHaveBeenCalledTimes(151);
	});

	test("does not advertise local-path tools over HTTP", async () => {
		const response = await rpc("tools/list");
		expect(response.status).toBe(200);
		const { result } = (await response.json()) as { result: { tools: { name: string }[] } };
		const names = result.tools.map(({ name }) => name);
		expect(names).toContain("elnora_files_download");
		expect(names.filter((name) => /^elnora_files_upload(?:Batch)?$/.test(name))).toEqual([]);
	});

	test.each([
		["elnora_tasks_create", { message: "test message", wait: true }],
		["elnora_tasks_send", { taskId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", message: "test message" }],
	] as const)("%s uses the caller's key for streaming", async (name, args) => {
		vi.stubEnv("ELNORA_API_KEY", "operator-test-key");
		upstream.mockImplementation(async (url) => {
			const path = new URL(String(url)).pathname;
			if (String(url) === validationUrl) return Response.json({ valid: true, user_id: "test-user" });
			if (path.endsWith("/auth/stream-token")) return Response.json({ token: "test-stream-token" });
			if (path.endsWith("/stream")) return new Response("event: completed\ndata: {}\n\n");
			return Response.json({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
		});
		const response = await rpc("tools/call", { name, arguments: args });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ result: { content: [{ type: "text" }] } });
		const streamExchange = upstream.mock.calls.find(([url]) => String(url).endsWith("/auth/stream-token"));
		expect(new Headers(streamExchange?.[1]?.headers).get("X-API-Key")).toBe("caller-test-key");
	});
});
