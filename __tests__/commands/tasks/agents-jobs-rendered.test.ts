import { describe, expect, test, vi } from "vitest";
import { tasksStopAgents } from "../../../src/commands/tasks/agents.js";
import { tasksCancelJobs } from "../../../src/commands/tasks/jobs.js";
import { tasksRenderedConfirm, tasksRenderedUpload } from "../../../src/commands/tasks/rendered.js";
import type { CommandContext } from "../../../src/core/command.js";

const TASK_ID = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const FILE_ID = "11111111-2222-4333-8444-555555555555";
const VERSION_ID = "66666666-7777-4888-9999-aaaaaaaaaaaa";
const FOLDER_ID = "b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";

function mockContext(): CommandContext {
	return {
		client: {
			get: vi.fn().mockResolvedValue({}),
			post: vi.fn().mockResolvedValue({}),
		} as unknown as CommandContext["client"],
		profileName: "default",
		mode: "cli",
		output: { format: "json", compact: false },
	};
}

describe("tasks.stopAgents", () => {
	test("stops only the given agent id", async () => {
		const ctx = mockContext();
		await tasksStopAgents.execute(tasksStopAgents.inputSchema.parse({ taskId: TASK_ID, agentId: "sub-1" }), ctx);
		expect(ctx.client.get).not.toHaveBeenCalled();
		expect(ctx.client.post).toHaveBeenCalledExactlyOnceWith(
			"task_agents_stop",
			{ address: "sub-1" },
			{ pathParams: { id: TASK_ID } },
		);
	});
});

describe("tasks.cancelJobs", () => {
	test("cancelJobs sends only the given job id", async () => {
		const ctx = mockContext();
		await tasksCancelJobs.execute(tasksCancelJobs.inputSchema.parse({ taskId: TASK_ID, jobId: "job-1" }), ctx);
		expect(ctx.client.post).toHaveBeenCalledExactlyOnceWith(
			"task_jobs_cancel",
			{ ids: ["job-1"] },
			{ pathParams: { id: TASK_ID } },
		);
	});
});

test("an empty id is refused, not read as 'all'", () => {
	expect(tasksStopAgents.inputSchema.safeParse({ taskId: TASK_ID, agentId: "" }).success).toBe(false);
	expect(tasksCancelJobs.inputSchema.safeParse({ taskId: TASK_ID, jobId: "" }).success).toBe(false);
});

describe("tasks.renderedUpload", () => {
	test("sends the source file, source version and folder ids", async () => {
		const ctx = mockContext();
		const ids = { sourceFileId: FILE_ID, sourceVersionId: VERSION_ID, folderId: FOLDER_ID };
		await tasksRenderedUpload.execute(
			tasksRenderedUpload.inputSchema.parse({ taskId: TASK_ID, fileName: "report.pdf", ...ids }),
			ctx,
		);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"task_rendered_upload",
			{ fileName: "report.pdf", contentType: "application/pdf", ...ids },
			{ pathParams: { id: TASK_ID } },
		);
	});
});

describe("tasks.renderedConfirm", () => {
	test("renderedConfirm has no extract option", async () => {
		const ctx = mockContext();
		const input = tasksRenderedConfirm.inputSchema.parse({
			taskId: TASK_ID,
			fileId: FILE_ID,
			versionId: VERSION_ID,
			extract: false,
		});
		expect(input).not.toHaveProperty("extract");
		await tasksRenderedConfirm.execute(input, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"task_rendered_confirm",
			{ versionId: VERSION_ID },
			{ pathParams: { id: TASK_ID, fileId: FILE_ID } },
		);
	});
});
