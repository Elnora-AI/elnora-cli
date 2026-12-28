import { afterEach, describe, expect, test, vi } from "vitest";
import { healthCheck } from "../../src/commands/health.js";

describe("health.check command", () => {
	const originalFetch = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	test("has correct name and group", () => {
		expect(healthCheck.name).toBe("health.check");
		expect(healthCheck.group).toBe("health");
	});

	test("has Zod input schema (empty object)", () => {
		const parsed = healthCheck.inputSchema.parse({});
		expect(parsed).toEqual({});
	});

	test("has readOnlyHint annotation", () => {
		expect(healthCheck.annotations?.readOnlyHint).toBe(true);
	});

	test("asks the platform that ELNORA_API_URL names", async () => {
		vi.stubEnv("ELNORA_API_URL", "http://localhost:5265/api/v1");
		vi.resetModules();
		globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve("ok") });
		const { healthCheck: local } = await import("../../src/commands/health.js");
		await local.execute({}, {} as Parameters<typeof local.execute>[1]);
		vi.unstubAllEnvs();
		expect(globalThis.fetch).toHaveBeenCalledWith("http://localhost:5265/health", expect.anything());
	});

	test("calls /health and returns status from JSON", async () => {
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			text: () => Promise.resolve('{"status":"healthy"}'),
		});
		const ctx = {} as Parameters<typeof healthCheck.execute>[1];
		const result = await healthCheck.execute({}, ctx);
		expect(result.status).toBe("healthy");
		expect(result.timestamp).toBeDefined();
		expect(globalThis.fetch).toHaveBeenCalledWith(
			"https://platform.elnora.ai/health",
			expect.objectContaining({ signal: expect.any(AbortSignal) }),
		);
	});

	test("handles plain text response", async () => {
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			text: () => Promise.resolve("ok"),
		});
		const ctx = {} as Parameters<typeof healthCheck.execute>[1];
		const result = await healthCheck.execute({}, ctx);
		expect(result.status).toBe("ok");
	});

	test("does not follow a redirect", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(
				new Response(null, { status: 302, headers: { location: "https://login.example.com/start?next=1" } }),
			);
		globalThis.fetch = fetchMock;
		await expect(healthCheck.execute({}, {} as Parameters<typeof healthCheck.execute>[1])).rejects.toMatchObject({
			code: "UNEXPECTED_REDIRECT",
			message: "Unexpected redirect to login.example.com (blocked for security)",
		});
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
	});

	test("formatOutput compact returns just status", () => {
		const output = { status: "ok", timestamp: "2026-04-02T00:00:00Z" };
		expect(healthCheck.formatOutput(output, "compact")).toBe("ok");
	});

	test("formatOutput json returns JSON", () => {
		const output = { status: "ok", timestamp: "2026-04-02T00:00:00Z" };
		const formatted = healthCheck.formatOutput(output, "json");
		expect(JSON.parse(formatted)).toEqual(output);
	});
});
