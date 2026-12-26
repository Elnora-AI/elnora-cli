import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const fmt = (output: unknown, format: OutputFormat): string =>
	format === "compact" ? JSON.stringify(output) : JSON.stringify(output, null, 2);

const withdrawQueuedInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	queuedId: z
		.string()
		.regex(/^[A-Za-z0-9-]{1,64}$/)
		.describe("Queued message ID"),
});

export const tasksWithdrawQueued: ElnoraCommand<z.infer<typeof withdrawQueuedInput>> = {
	name: "tasks.withdrawQueued",
	group: "tasks",
	description: "Withdraw a queued follow-up message before the agent processes it",
	inputSchema: withdrawQueuedInput,
	outputSchema: z.any(),
	annotations: { destructiveHint: true, idempotentHint: true, mcpScopes: ["tasks:write", "messages:write"] },
	async execute(input, ctx) {
		await ctx.client.del("task_queued_message", { pathParams: { id: input.taskId, queuedId: input.queuedId } });
		return { withdrawn: true, taskId: input.taskId, queuedId: input.queuedId };
	},
	formatOutput: fmt,
};

const deleteAttachmentInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	attachmentId: z.string().uuid().describe("Attachment UUID"),
});

export const tasksDeleteAttachment: ElnoraCommand<z.infer<typeof deleteAttachmentInput>> = {
	name: "tasks.deleteAttachment",
	group: "tasks",
	description: "Remove an attachment from a task",
	inputSchema: deleteAttachmentInput,
	outputSchema: z.any(),
	annotations: { destructiveHint: true, idempotentHint: true, mcpScopes: ["tasks:write", "files:write"] },
	async execute(input, ctx) {
		await ctx.client.del("task_attachment", { pathParams: { id: input.taskId, aid: input.attachmentId } });
		return { deleted: true, taskId: input.taskId, attachmentId: input.attachmentId };
	},
	formatOutput: fmt,
};

const modelCallsInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	limit: z.number().int().min(1).max(100).default(100).describe("Max rows (1-100)"),
	cursor: z.string().optional().describe("Pagination cursor"),
	ids: z.string().optional().describe("Comma-separated call UUIDs"),
	used: z.boolean().default(false).describe("Include compact summary of served models used"),
});

export const tasksModelCalls: ElnoraCommand<z.infer<typeof modelCallsInput>> = {
	name: "tasks.modelCalls",
	group: "tasks",
	description: "Inspect served-model call ledger for a task (benchmark provenance)",
	inputSchema: modelCallsInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_model_calls", {
			pathParams: { id: input.taskId },
			queryParams: { limit: input.limit, cursor: input.cursor, ids: input.ids, used: input.used },
		});
	},
	formatOutput: fmt,
};

const taskOnlyInput = z.object({ taskId: z.string().uuid().describe("Task UUID") });

export const tasksUsage: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.usage",
	group: "tasks",
	description: "Get aggregated token, model, and credit usage for a task",
	inputSchema: taskOnlyInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_usage", { pathParams: { id: input.taskId } });
	},
	formatOutput: fmt,
};

export const tasksWorkRecord: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.workRecord",
	group: "tasks",
	description: "Get structured execution work record (tool calls, steps, artifacts, subagents) for a task",
	inputSchema: taskOnlyInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_work_record", { pathParams: { id: input.taskId } });
	},
	formatOutput: fmt,
};

export const tasksCancel: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.cancel",
	group: "tasks",
	description: "Cancel the active agent run for a task",
	inputSchema: taskOnlyInput,
	outputSchema: z.any(),
	annotations: { idempotentHint: true, mcpScopes: ["tasks:write"] },
	async execute(input, ctx) {
		return (
			(await ctx.client.post("task_cancel", {}, { pathParams: { id: input.taskId } })) ?? {
				cancelled: true,
				taskId: input.taskId,
			}
		);
	},
	formatOutput: fmt,
};

export const tasksAgents: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.agents",
	group: "tasks",
	description: "List active or recent subagents running inside a task",
	inputSchema: taskOnlyInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read", "messages:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_agents", { pathParams: { id: input.taskId } });
	},
	formatOutput: fmt,
};

const stopAgentsInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	agentId: z.string().max(128).optional().describe("Specific subagent ID (omit to stop all)"),
});

export const tasksStopAgents: ElnoraCommand<z.infer<typeof stopAgentsInput>> = {
	name: "tasks.stopAgents",
	group: "tasks",
	description: "Stop running subagent(s) inside a task",
	inputSchema: stopAgentsInput,
	outputSchema: z.any(),
	annotations: { idempotentHint: true, mcpScopes: ["tasks:write"] },
	async execute(input, ctx) {
		if (input.agentId) {
			return (
				(await ctx.client.post(
					"task_agents_stop",
					{ address: input.agentId },
					{ pathParams: { id: input.taskId } },
				)) ?? {
					stopped: true,
					taskId: input.taskId,
					address: input.agentId,
				}
			);
		}
		const listing = await ctx.client.get<Record<string, unknown>>("task_agents", {
			pathParams: { id: input.taskId },
		});
		const agents = Array.isArray(listing?.agents) ? (listing.agents as Record<string, unknown>[]) : [];
		const targets = agents
			.filter((a) => {
				const addr = String(a.address ?? "");
				if (!addr || addr === "main") return false;
				if (typeof a.stoppable === "boolean") return a.stoppable;
				return a.status === undefined || a.status === "busy";
			})
			.map((a) => String(a.address));
		const stopped: unknown[] = [];
		for (const address of targets) {
			try {
				const res = await ctx.client.post("task_agents_stop", { address }, { pathParams: { id: input.taskId } });
				stopped.push({ address, result: res });
			} catch (err) {
				if ((err as { code?: string })?.code !== "NOT_FOUND") throw err;
			}
		}
		return { taskId: input.taskId, stoppedCount: stopped.length, stopped };
	},
	formatOutput: fmt,
};

export const tasksJobs: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.jobs",
	group: "tasks",
	description: "List background compute/GPU jobs running for a task",
	inputSchema: taskOnlyInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_jobs", { pathParams: { id: input.taskId } });
	},
	formatOutput: fmt,
};

const cancelJobsInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	jobId: z.string().max(128).optional().describe("Specific job ID (omit to cancel all)"),
});

export const tasksCancelJobs: ElnoraCommand<z.infer<typeof cancelJobsInput>> = {
	name: "tasks.cancelJobs",
	group: "tasks",
	description: "Cancel running background compute/GPU job(s) for a task",
	inputSchema: cancelJobsInput,
	outputSchema: z.any(),
	annotations: { idempotentHint: true, mcpScopes: ["tasks:write"] },
	async execute(input, ctx) {
		return (
			(await ctx.client.post("task_jobs_cancel", input.jobId ? { ids: [input.jobId] } : {}, {
				pathParams: { id: input.taskId },
			})) ?? { cancelled: true, taskId: input.taskId }
		);
	},
	formatOutput: fmt,
};

export const tasksRunLimits: ElnoraCommand<z.infer<typeof taskOnlyInput>> = {
	name: "tasks.runLimits",
	group: "tasks",
	description: "Inspect live run limits, budget remaining, and active big-job plans for a task",
	inputSchema: taskOnlyInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["tasks:read"] },
	async execute(input, ctx) {
		return ctx.client.get("task_run_limits", { pathParams: { id: input.taskId } });
	},
	formatOutput: fmt,
};

const renderedUploadInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	fileName: z.string().min(1).max(255).describe("Deliverable filename"),
	contentType: z.string().max(100).optional().describe("MIME content type"),
	sizeBytes: z.number().int().min(1).max(104_857_600).optional().describe("File size in bytes"),
	sourceFileId: z.string().uuid().optional().describe("Source markdown file UUID"),
	sourceVersionId: z.string().uuid().optional().describe("Source markdown version UUID"),
	folderId: z.string().uuid().optional().describe("Target workspace folder UUID"),
});

export const tasksRenderedUpload: ElnoraCommand<z.infer<typeof renderedUploadInput>> = {
	name: "tasks.renderedUpload",
	group: "tasks",
	description: "Initiate upload of a rendered deliverable file linked to a task",
	inputSchema: renderedUploadInput,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["tasks:write", "files:write"] },
	async execute(input, ctx) {
		const body: Record<string, unknown> = { fileName: input.fileName };
		if (input.contentType) body.contentType = input.contentType;
		if (input.sizeBytes !== undefined) body.sizeBytes = input.sizeBytes;
		if (input.sourceFileId) body.sourceFileId = input.sourceFileId;
		if (input.sourceVersionId) body.sourceVersionId = input.sourceVersionId;
		if (input.folderId) body.folderId = input.folderId;
		return ctx.client.post("task_rendered_upload", body, { pathParams: { id: input.taskId } });
	},
	formatOutput: fmt,
};

const renderedConfirmInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	fileId: z.string().uuid().describe("Rendered file UUID"),
	versionId: z.string().uuid().describe("Version UUID returned by initiate"),
	extract: z.boolean().optional().describe("Optional override for text extraction queueing"),
});

export const tasksRenderedConfirm: ElnoraCommand<z.infer<typeof renderedConfirmInput>> = {
	name: "tasks.renderedConfirm",
	group: "tasks",
	description: "Confirm upload of a rendered deliverable file for a task",
	inputSchema: renderedConfirmInput,
	outputSchema: z.any(),
	annotations: { idempotentHint: true, mcpScopes: ["tasks:write", "files:write"] },
	async execute(input, ctx) {
		const body: Record<string, unknown> = { versionId: input.versionId };
		if (input.extract !== undefined) body.extract = input.extract;
		return ctx.client.post("task_rendered_confirm", body, {
			pathParams: { id: input.taskId, fileId: input.fileId },
		});
	},
	formatOutput: fmt,
};

export const taskParityCommands: ElnoraCommand[] = [
	tasksWithdrawQueued,
	tasksDeleteAttachment,
	tasksModelCalls,
	tasksUsage,
	tasksWorkRecord,
	tasksCancel,
	tasksAgents,
	tasksStopAgents,
	tasksJobs,
	tasksCancelJobs,
	tasksRunLimits,
	tasksRenderedUpload,
	tasksRenderedConfirm,
];
