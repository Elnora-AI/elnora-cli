import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { contentTypeFor, extensionOf, isHazardFilename } from "../../lib/formats.js";
import { formatJson } from "../../lib/output.js";

const folderUploadInitInput = z.object({
	folderId: z.string().uuid().describe("Folder UUID"),
	fileName: z.string().min(1).max(255).describe("Filename"),
	fileSizeBytes: z.number().int().min(1).max(104_857_600).describe("File size in bytes"),
	contentType: z.string().max(100).optional().describe("MIME type (auto-detected if omitted)"),
	taskId: z.string().uuid().optional().describe("Optional task UUID"),
});

export const foldersUpload: ElnoraCommand<z.infer<typeof folderUploadInitInput>> = {
	name: "folders.upload",
	group: "folders",
	description:
		"Initiate a presigned upload directly into a Knowledge Base folder. PUT the bytes with the header Content-Type set to the returned contentType, then use files confirm-upload",
	inputSchema: folderUploadInitInput,
	rawFields: ["uploadUrl"],
	annotations: { mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		if (isHazardFilename(input.fileName)) {
			throw new ValidationError(`Blocked hazard extension '${extensionOf(input.fileName)}'.`);
		}
		const contentType = input.contentType ?? contentTypeFor(input.fileName);
		const started = await ctx.client.post<object>(
			"folder_upload",
			{
				fileName: input.fileName,
				fileSizeBytes: input.fileSizeBytes,
				contentType,
				...(input.taskId ? { taskId: input.taskId } : {}),
			},
			{ pathParams: { id: input.folderId } },
		);
		return { ...started, contentType };
	},
	formatOutput: formatJson,
};

const folderUploadBatchItemSchema = z.object({
	fileName: z.string().min(1).max(255),
	fileSizeBytes: z.number().int().min(1).max(104_857_600),
	contentType: z.string().max(100).optional(),
	taskId: z.string().uuid().optional(),
});

const folderUploadBatchInitInput = z.object({
	folderId: z.string().uuid().describe("Folder UUID"),
	items: z
		.union([z.string().min(2), z.array(folderUploadBatchItemSchema).min(1).max(50)])
		.describe(
			"Upload items (JSON array string in CLI or array of {fileName, fileSizeBytes, contentType?, taskId?} in MCP)",
		),
});

export const foldersUploadBatch: ElnoraCommand<z.infer<typeof folderUploadBatchInitInput>> = {
	name: "folders.uploadBatch",
	group: "folders",
	description:
		"Batch-initiate presigned uploads directly into a Knowledge Base folder. For each item, PUT the bytes with the header Content-Type set to the returned contentType, then use files confirm-upload",
	stdinField: "items",
	inputSchema: folderUploadBatchInitInput,
	rawFields: ["uploadUrl"],
	annotations: { mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		let raw: unknown = input.items;
		if (typeof raw === "string") {
			try {
				raw = JSON.parse(raw);
			} catch {
				throw new ValidationError("items must be a valid JSON array.");
			}
		}
		if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("items must be a non-empty JSON array.");
		const items = raw.map((it: Record<string, unknown>) => {
			const fileName = String(it.fileName ?? "");
			if (isHazardFilename(fileName)) throw new ValidationError(`Blocked hazard extension on '${fileName}'.`);
			return {
				fileName,
				fileSizeBytes: Number(it.fileSizeBytes),
				contentType: typeof it.contentType === "string" ? it.contentType : contentTypeFor(fileName),
				...(it.taskId ? { taskId: it.taskId } : {}),
			};
		});
		const answer = await ctx.client.post<{ items: { data?: object }[] }>(
			"folder_upload_batch",
			{ items },
			{ pathParams: { id: input.folderId } },
		);
		// A failed item has no data.
		const started = answer.items.map((item, i) =>
			item.data ? { ...item, data: { ...item.data, contentType: items[i].contentType } } : item,
		);
		return { ...answer, items: started };
	},
	formatOutput: formatJson,
};
