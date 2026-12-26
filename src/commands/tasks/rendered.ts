import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { contentTypeFor } from "../../lib/formats.js";
import { formatJson } from "../../lib/output.js";

const renderedUploadInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	fileName: z.string().min(1).max(255).describe("Deliverable filename"),
	contentType: z
		.string()
		.max(100)
		.optional()
		.describe(
			"MIME type (default: from the file name). A new version of an existing file takes this type too, so give it when the extension is unusual",
		),
	sizeBytes: z.number().int().min(1).max(104_857_600).optional().describe("File size in bytes"),
	sourceFileId: z.string().uuid().optional().describe("Source markdown file UUID"),
	sourceVersionId: z.string().uuid().optional().describe("Source markdown version UUID"),
	folderId: z.string().uuid().optional().describe("Target workspace folder UUID"),
});

export const tasksRenderedUpload: ElnoraCommand<z.infer<typeof renderedUploadInput>> = {
	name: "tasks.renderedUpload",
	group: "tasks",
	description:
		"Initiate upload of a rendered deliverable file linked to a task. PUT the bytes with the header Content-Type set to the returned contentType, then use tasks rendered-confirm",
	inputSchema: renderedUploadInput,
	rawFields: ["uploadUrl"],
	annotations: { mcpScopes: ["tasks:write", "files:write"] },
	async execute(input, ctx) {
		const contentType = input.contentType ?? contentTypeFor(input.fileName);
		const body: Record<string, unknown> = { fileName: input.fileName, contentType };
		if (input.sizeBytes !== undefined) body.sizeBytes = input.sizeBytes;
		if (input.sourceFileId) body.sourceFileId = input.sourceFileId;
		if (input.sourceVersionId) body.sourceVersionId = input.sourceVersionId;
		if (input.folderId) body.folderId = input.folderId;
		const started = await ctx.client.post<object>("task_rendered_upload", body, { pathParams: { id: input.taskId } });
		return { ...started, contentType };
	},
	formatOutput: formatJson,
};

const renderedConfirmInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
	fileId: z.string().uuid().describe("Rendered file UUID"),
	versionId: z.string().uuid().describe("Version UUID returned by initiate"),
});

export const tasksRenderedConfirm: ElnoraCommand<z.infer<typeof renderedConfirmInput>> = {
	name: "tasks.renderedConfirm",
	group: "tasks",
	description: "Confirm upload of a rendered deliverable file for a task",
	inputSchema: renderedConfirmInput,
	annotations: { idempotentHint: true, mcpScopes: ["tasks:write", "files:write"] },
	async execute(input, ctx) {
		return ctx.client.post(
			"task_rendered_confirm",
			{ versionId: input.versionId },
			{ pathParams: { id: input.taskId, fileId: input.fileId } },
		);
	},
	formatOutput: formatJson,
};
