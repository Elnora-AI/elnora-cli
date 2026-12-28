import { describe, expect, test, vi } from "vitest";
import { registerAuditCommands } from "../../../src/commands/audit/index.js";
import { auditList } from "../../../src/commands/audit/list.js";
import { registerFeedbackCommands } from "../../../src/commands/feedback/index.js";
import { feedbackSubmit } from "../../../src/commands/feedback/submit.js";
import type { CommandContext } from "../../../src/core/command.js";

const ORG_ID = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

function mockContext(overrides?: {
	getResult?: unknown;
	postResult?: unknown;
	putResult?: unknown;
	delResult?: unknown;
}): CommandContext {
	return {
		client: {
			get: vi.fn().mockResolvedValue(overrides?.getResult ?? {}),
			post: vi.fn().mockResolvedValue(overrides?.postResult ?? {}),
			put: vi.fn().mockResolvedValue(overrides?.putResult ?? {}),
			del: vi.fn().mockResolvedValue(overrides?.delResult ?? undefined),
		} as unknown as CommandContext["client"],
		profileName: "default",
		mode: "cli",
		output: { format: "json", compact: false },
	};
}

// ---------------------------------------------------------------------------
// audit.list
// ---------------------------------------------------------------------------

describe("audit.list", () => {
	test("has correct name and group", () => {
		expect(auditList.name).toBe("audit.list");
		expect(auditList.group).toBe("audit");
	});

	test("has readOnlyHint annotation", () => {
		expect(auditList.annotations?.readOnlyHint).toBe(true);
	});

	test("requires valid UUID org", () => {
		expect(() => auditList.inputSchema.parse({})).toThrow();
		expect(() => auditList.inputSchema.parse({ orgId: "not-uuid" })).toThrow();
	});

	test("uses default pagination", () => {
		const parsed = auditList.inputSchema.parse({ orgId: ORG_ID });
		expect(parsed.page).toBe(1);
		expect(parsed.pageSize).toBe(25);
	});

	test("calls GET audit_log with filters", async () => {
		const ctx = mockContext({ getResult: { items: [] } });
		await auditList.execute({ orgId: ORG_ID, page: 1, pageSize: 10, action: "create", userId: "u1" }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("audit_log", {
			pathParams: { orgId: ORG_ID },
			queryParams: { page: 1, pageSize: 10, action: "create", userId: "u1" },
		});
	});

	test("formatOutput json returns pretty JSON", () => {
		const output = { items: [] };
		expect(auditList.formatOutput(output, "json")).toBe(JSON.stringify(output, null, 2));
	});
});

describe("registerAuditCommands", () => {
	test("returns 1 command", () => {
		expect(registerAuditCommands()).toHaveLength(1);
	});
});

// ---------------------------------------------------------------------------
// feedback.submit
// ---------------------------------------------------------------------------

describe("feedback.submit", () => {
	test("has correct name and group", () => {
		expect(feedbackSubmit.name).toBe("feedback.submit");
		expect(feedbackSubmit.group).toBe("feedback");
	});

	test("requires title and description", () => {
		expect(() => feedbackSubmit.inputSchema.parse({})).toThrow();
		expect(() => feedbackSubmit.inputSchema.parse({ title: "Bug" })).toThrow();
	});

	test("calls POST feedback", async () => {
		const ctx = mockContext({ postResult: { id: "fb1" } });
		const input = feedbackSubmit.inputSchema.parse({ title: "Bug Report", description: "Something broke" });
		await feedbackSubmit.execute(input, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith("feedback", {
			title: "Bug Report",
			description: "Something broke",
			type: "Bug",
		});
	});

	test("feedback can be sent as a feature request", async () => {
		const ctx = mockContext({ postResult: { id: "fb1" } });
		const input = feedbackSubmit.inputSchema.parse({ title: "Idea", description: "Add this", type: "Feature" });
		await feedbackSubmit.execute(input, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith("feedback", {
			title: "Idea",
			description: "Add this",
			type: "Feature",
		});
		expect(feedbackSubmit.inputSchema.safeParse({ ...input, type: "Praise" }).success).toBe(false);
	});

	test("a title over 100 characters is refused", () => {
		const input = { title: "x".repeat(100), description: "Something broke" };
		expect(feedbackSubmit.inputSchema.safeParse(input).success).toBe(true);
		expect(feedbackSubmit.inputSchema.safeParse({ ...input, title: "x".repeat(101) }).success).toBe(false);
	});
});

describe("registerFeedbackCommands", () => {
	test("returns 1 command", () => {
		expect(registerFeedbackCommands()).toHaveLength(1);
	});
});
