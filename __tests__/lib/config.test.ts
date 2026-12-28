import { afterEach, describe, expect, test, vi } from "vitest";
import { BASE_URL, buildUrl, DEFAULT_PAGE_SIZE, ENDPOINTS, MAX_PAGE_SIZE, MCP_URL } from "../../src/lib/config.js";

describe("config constants", () => {
	test("BASE_URL is platform.elnora.ai", () => {
		expect(BASE_URL).toBe("https://platform.elnora.ai/api/v1");
	});

	test("MCP_URL defaults to the production MCP endpoint", () => {
		expect(MCP_URL).toBe("https://mcp.elnora.ai/mcp");
	});

	test("ENDPOINTS has tasks and files endpoints (retired /projects removed)", () => {
		expect(ENDPOINTS.tasks).toBe("/tasks");
		expect(ENDPOINTS.files).toBe("/files");
		expect(ENDPOINTS.projects).toBeUndefined();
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
		expect(buildUrl("task", { id: "abc-123" })).toBe("https://platform.elnora.ai/api/v1/tasks/abc-123");
	});

	test("encodes reserved characters in an invitation token as one path segment", () => {
		const url = new URL(buildUrl("invitation_info", { token: "example/one?two#three" }));
		expect(url.pathname).toBe("/api/v1/invitations/example%2Fone%3Ftwo%23three");
		expect(url.search).toBe("");
		expect(url.hash).toBe("");
	});

	test.each(["", ".", ".."])("rejects non-resource path segments (%j)", (id) => {
		expect(() => buildUrl("task", { id })).toThrow("Invalid path parameter: id");
	});

	test("replaces multiple template variables", () => {
		expect(buildUrl("file_version_content", { id: "file-1", vid: "ver-2" })).toBe(
			"https://platform.elnora.ai/api/v1/files/file-1/versions/ver-2/content",
		);
	});

	test("works without params for parameterless endpoints", () => {
		expect(buildUrl("tasks")).toBe("https://platform.elnora.ai/api/v1/tasks");
	});

	test("accepts custom base URL", () => {
		expect(buildUrl("tasks", undefined, "https://staging.elnora.ai/api/v1")).toBe(
			"https://staging.elnora.ai/api/v1/tasks",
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
		delete process.env.ELNORA_AI_SERVER_URL;
	});

	test("MCP_URL honors ELNORA_MCP_URL", async () => {
		vi.resetModules();
		process.env.ELNORA_MCP_URL = "https://staging-mcp.example/mcp";
		const fresh = await import("../../src/lib/config.js");
		expect(fresh.MCP_URL).toBe("https://staging-mcp.example/mcp");
	});

	test("BASE_URL honors ELNORA_API_URL and derives AI_SERVER_URL on the same origin", async () => {
		vi.resetModules();
		process.env.ELNORA_API_URL = "http://127.0.0.1:5345/api/v1";
		const fresh = await import("../../src/lib/config.js");
		expect(fresh.BASE_URL).toBe("http://127.0.0.1:5345/api/v1");
		expect(fresh.AI_SERVER_URL).toBe("http://127.0.0.1:5345/ai-server");
		expect(fresh.deriveAiServerUrl("https://staging.elnora.ai/api/v1")).toBe("https://staging.elnora.ai/ai-server");
		expect(fresh.deriveAiServerUrl("http://localhost:8080")).toBe("http://localhost:8080/ai-server");
	});

	test("AI_SERVER_URL honors ELNORA_AI_SERVER_URL", async () => {
		vi.resetModules();
		process.env.ELNORA_API_URL = "http://127.0.0.1:5345/api/v1";
		process.env.ELNORA_AI_SERVER_URL = "http://127.0.0.1:8000";
		const fresh = await import("../../src/lib/config.js");
		expect(fresh.AI_SERVER_URL).toBe("http://127.0.0.1:8000");
	});

	test("a path before /api/v1 is kept, and a broken ELNORA_API_URL does not stop the import", async () => {
		vi.resetModules();
		process.env.ELNORA_API_URL = "not a url";
		const fresh = await import("../../src/lib/config.js");
		expect(fresh.AI_SERVER_URL).toBe("https://platform.elnora.ai/ai-server");
		expect(fresh.deriveAiServerUrl("https://lab.example/elnora/api/v1")).toBe("https://lab.example/elnora/ai-server");
	});
});
