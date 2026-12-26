import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

export const foldersEnsureDrafts: ElnoraCommand<Record<string, never>> = {
	name: "folders.ensureDrafts",
	group: "folders",
	description: "Ensure the caller's personal drafts folder exists",
	inputSchema: z.object({}),
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(_input, ctx) {
		return ctx.client.post("folder_drafts_user", {});
	},
	formatOutput: formatJson,
};

const ensureKbInput = z.object({
	displayName: z.string().max(120).optional().describe("Optional display name for personal KB folder"),
});

export const foldersEnsureKb: ElnoraCommand<z.infer<typeof ensureKbInput>> = {
	name: "folders.ensureKb",
	group: "folders",
	description: "Ensure the caller's personal Knowledge Base landing folder exists",
	inputSchema: ensureKbInput,
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return ctx.client.post("folder_ensure_user_kb", input.displayName ? { displayName: input.displayName } : {});
	},
	formatOutput: formatJson,
};

const ensureTaskUploadsInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
});

export const foldersEnsureTaskUploads: ElnoraCommand<z.infer<typeof ensureTaskUploadsInput>> = {
	name: "folders.ensureTaskUploads",
	group: "folders",
	description: "Ensure the uploads folder for a specific task exists",
	inputSchema: ensureTaskUploadsInput,
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return ctx.client.post("folder_uploads_task", {}, { pathParams: { taskId: input.taskId } });
	},
	formatOutput: formatJson,
};
