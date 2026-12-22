import { afterEach, describe, expect, test, vi } from "vitest";
import { BASE_URL, buildUrl, DEFAULT_PAGE_SIZE, ENDPOINTS, MAX_PAGE_SIZE, MCP_URL } from "../../src/lib/config.js";

describe("config constants", () => {
	test("BASE_URL is platform.elnora.ai", () => {
		expect(BASE_URL).toBe("https://platform.elnora.ai/api/v1");
	});

	test("MCP_URL defaults to the production MCP endpoint", () => {
		expect(MCP_URL).toBe("https://mcp.elnora.ai/mcp");
	});

	test("ENDPOINTS has projects endpoint", () => {
		expect(ENDPOINTS.projects).toBe("/projects");
	});

	test("ENDPOINTS has task_messages endpoint", () => {
		expect(ENDPOINTS.task_messages).toBe("/tasks/{id}/messages");
	});

	test("MAX_PAGE_SIZE is 100", () => {
		expect(MAX_PAGE_SIZE).toBe(100);
	});

	test("DEFAULT_PAGE_SIZE is 25", () => {
		expect(DEFAULT_PAGE_SIZE).toBe(25);
	});
});

describe("buildUrl", () => {
	test("replaces single template variable", () => {
		expect(buildUrl("project", { id: "abc-123" })).toBe("https://platform.elnora.ai/api/v1/projects/abc-123");
	});

	test("encodes reserved characters in an invitation token as one path segment", () => {
		const url = new URL(buildUrl("invitation_accept", { token: "example/one?two#three" }));
		expect(url.pathname).toBe("/api/v1/invitations/example%2Fone%3Ftwo%23three/accept");
		expect(url.search).toBe("");
		expect(url.hash).toBe("");
	});

	test.each(["", ".", ".."])("rejects non-resource path segments (%j)", (id) => {
		expect(() => buildUrl("project", { id })).toThrow("Invalid path parameter: id");
	});

	test("replaces multiple template variables", () => {
		expect(buildUrl("project_member_role", { id: "proj-1", uid: "user-2" })).toBe(
			"https://platform.elnora.ai/api/v1/projects/proj-1/members/user-2/role",
		);
	});

	test("works without params for parameterless endpoints", () => {
		expect(buildUrl("projects")).toBe("https://platform.elnora.ai/api/v1/projects");
	});

	test("accepts custom base URL", () => {
		expect(buildUrl("projects", undefined, "https://staging.elnora.ai/api/v1")).toBe(
			"https://staging.elnora.ai/api/v1/projects",
		);
	});

	test("throws for unknown endpoint", () => {
		expect(() => buildUrl("nonexistent")).toThrow("Unknown endpoint: nonexistent");
	});
});

describe("env-var URL overrides", () => {
	afterEach(() => {
		vi.resetModules();
		delete process.env.ELNORA_MCP_URL;
		delete process.env.ELNORA_API_URL;
	});

	test("MCP_URL honors ELNORA_MCP_URL", async () => {
		vi.resetModules();
		process.env.ELNORA_MCP_URL = "https://staging-mcp.example/mcp";
		const fresh = await import("../../src/lib/config.js");
		expect(fresh.MCP_URL).toBe("https://staging-mcp.example/mcp");
	});

	test("BASE_URL honors ELNORA_API_URL", async () => {
		vi.resetModules();
		process.env.ELNORA_API_URL = "https://staging.example/api/v1";
		const fresh = await import("../../src/lib/config.js");
		expect(fresh.BASE_URL).toBe("https://staging.example/api/v1");
	});
});
