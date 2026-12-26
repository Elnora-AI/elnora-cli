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
		upstream.mockImplementation(async () =>
			Response.json({
				valid: true,
				user_id: "test-user",
				scopes: ["tasks:read", "tasks:write", "messages:read", "messages:write", "files:read", "files:write"],
			}),
		);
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
		apiKey = "elnora_live_caller_test_key_000001",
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
			const response = await rpc("tools/list", {}, `elnora_live_invalid_test_key_${i}`);
			expect(response.status).toBe(401);
			await response.json();
		}
		const response = await rpc("tools/list", {}, "elnora_live_another_invalid_key", {
			"X-Forwarded-For": "192.0.2.1",
		});
		expect(response.status).toBe(429);
		expect(upstream).toHaveBeenCalledTimes(175);
	});

	test("shares the authenticated limit across keys for the same validated user", async () => {
		for (let i = 0; i < 150; i++) {
			const response = await rpc("tools/list", {}, `elnora_live_valid_test_key_${i}`);
			expect(response.status).toBe(200);
			await response.json();
		}
		const response = await rpc("tools/list", {}, "elnora_live_another_valid_key");
		expect(response.status).toBe(429);
		expect(upstream).toHaveBeenCalledTimes(151);
	}, 30_000);

	test("accepts camelCase userId from Platform TokenValidationResponseDTO", async () => {
		upstream.mockImplementation(async () =>
			Response.json({
				valid: true,
				userId: 42,
				organizationId: "11111111-1111-4111-8111-111111111111",
				scopes: "tasks:read files:read",
			}),
		);
		const response = await rpc("tools/list");
		expect(response.status).toBe(200);
		const { result } = (await response.json()) as { result: { tools: { name: string }[] } };
		expect(result.tools.map((t) => t.name)).toContain("elnora_tasks_list");
	});

	test("rejects non-elnora_live_ keys without calling Platform and blocks 3xx redirects", async () => {
		const malformed = await rpc("tools/list", {}, "not-a-valid-prefix");
		expect(malformed.status).toBe(401);
		expect(upstream).not.toHaveBeenCalled();

		upstream.mockImplementation(
			async () => new Response(null, { status: 302, headers: { Location: "https://evil.example" } }),
		);
		const redirected = await rpc("tools/list");
		expect(redirected.status).toBe(401);
		expect(upstream).toHaveBeenCalledWith(validationUrl, expect.objectContaining({ redirect: "manual" }));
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
		["elnora_tasks_create", { message: "test message", stream: true }],
		["elnora_tasks_send", { taskId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", message: "test message", stream: true }],
	] as const)("%s uses the caller's key for streaming", async (name, args) => {
		vi.stubEnv("ELNORA_API_KEY", "elnora_live_operator_test_key");
		upstream.mockImplementation(async (url) => {
			const path = new URL(String(url)).pathname;
			if (String(url) === validationUrl) {
				return Response.json({
					valid: true,
					userId: 99,
					scopes: ["tasks:read", "tasks:write", "messages:read", "messages:write"],
				});
			}
			if (path.endsWith("/auth/stream-token")) return Response.json({ token: "test-stream-token" });
			if (path.endsWith("/stream"))
				return new Response('event: token\ndata: {"content":"done"}\n\nevent: completed\ndata: {"content":"done"}\n\n');
			return Response.json({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
		});
		const response = await rpc("tools/call", { name, arguments: args });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ result: { content: [{ type: "text" }] } });
		const streamExchange = upstream.mock.calls.find(([url]) => String(url).endsWith("/auth/stream-token"));
		expect(new Headers(streamExchange?.[1]?.headers).get("X-API-Key")).toBe("elnora_live_caller_test_key_000001");
	});

	test("falls back to polling when an MCP SSE stream completes with zero tokens", async () => {
		upstream.mockImplementation(async (url) => {
			const path = new URL(String(url)).pathname;
			if (String(url) === validationUrl) {
				return Response.json({
					valid: true,
					userId: 99,
					scopes: ["tasks:read", "tasks:write", "messages:read", "messages:write"],
				});
			}
			if (path.endsWith("/auth/stream-token")) return Response.json({ token: "test-stream-token" });
			if (path.endsWith("/stream")) return new Response("event: completed\ndata: {}\n\n");
			if (path.endsWith("/messages")) {
				return Response.json([
					{ role: "assistant", sequence: 2, content: "recovered reply", metadata: { status: "completed" } },
				]);
			}
			return Response.json({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", sequence: 1, isRunning: false });
		});
		const response = await rpc("tools/call", {
			name: "elnora_tasks_send",
			arguments: { taskId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", message: "hello", stream: true, timeout: 10 },
		});
		expect(response.status).toBe(200);
		const body = (await response.json()) as { result: { content: { text: string }[] } };
		expect(body.result.content[0].text).toContain("recovered reply");
	});

	test("allows messages:write-only key to call elnora_tasks_send without streaming", async () => {
		upstream.mockImplementation(async (url) => {
			if (String(url) === validationUrl) {
				return Response.json({ valid: true, userId: 7, scopes: "messages:write" });
			}
			return Response.json({ id: "msg-1", sequence: 1 });
		});
		const response = await rpc("tools/call", {
			name: "elnora_tasks_send",
			arguments: { taskId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", message: "hello" },
		});
		expect(response.status).toBe(200);
		const body = (await response.json()) as { result: { isError?: boolean } };
		expect(body.result.isError).not.toBe(true);
	});

	test("rejects JSON-RPC batch arrays with HTTP 400 -32600", async () => {
		const response = await fetchLocal(endpoint, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				"X-API-Key": "elnora_live_caller_test_key_000001",
			},
			body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }]),
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: { code: -32600 } });
	});

	test("fails closed when token validation omits scopes", async () => {
		upstream.mockImplementation(async () => Response.json({ valid: true, userId: 42 }));
		const response = await rpc("tools/list");
		expect(response.status).toBe(200);
		const { result } = (await response.json()) as { result: { tools: { name: string }[] } };
		const names = result.tools.map(({ name }) => name);
		expect(names).not.toContain("elnora_files_download");
		expect(names).not.toContain("elnora_tasks_create");
	});
});
