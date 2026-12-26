import { createHash } from "node:crypto";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ElnoraError, ValidationError } from "../../lib/errors.js";
import { extractExtension, FORMAT_COUNT, guessMimeType, isHazardFilename } from "../../lib/formats.generated.js";
import type { OutputFormat } from "../../lib/output.js";

const fmt = (output: unknown, format: OutputFormat): string =>
	format === "compact" ? JSON.stringify(output) : JSON.stringify(output, null, 2);

const formatsInput = z.object({
	live: z.boolean().default(true).describe("Fetch live /api/v1/formats from platform"),
});

export const filesFormats: ElnoraCommand<z.infer<typeof formatsInput>> = {
	name: "files.formats",
	group: "files",
	description: `List supported file format catalog (${FORMAT_COUNT} formats, compounds, hazard denylist, default-accept opaque binary policy)`,
	inputSchema: formatsInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: [] },
	async execute(input, ctx) {
		if (input.live) return ctx.client.get("formats");
		return { catalogCount: FORMAT_COUNT, defaultPolicy: "accept-opaque-binary" };
	},
	formatOutput: fmt,
};

const uploadContentInput = z.object({
	fileName: z.string().min(1).max(255).describe("Filename with extension"),
	content: z.string().min(1).describe("UTF-8 text or base64 content"),
	encoding: z.enum(["utf8", "base64"]).default("utf8").describe("Content encoding: utf8 or base64"),
	contentType: z.string().max(100).optional().describe("Optional MIME type override"),
	folderId: z.string().uuid().optional().describe("Destination KB folder UUID"),
	taskId: z.string().uuid().optional().describe("Optional task UUID to link upload to"),
});

export const filesUploadContent: ElnoraCommand<z.infer<typeof uploadContentInput>> = {
	name: "files.uploadContent",
	group: "files",
	description: "Upload inline UTF-8 or base64 content end-to-end (initiate, presigned PUT, confirm with versionId)",
	stdinField: "content",
	inputSchema: uploadContentInput,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		if (isHazardFilename(input.fileName)) {
			throw new ValidationError(`File extension '${extractExtension(input.fileName)}' is blocked by hazard policy.`);
		}
		const bytes =
			input.encoding === "base64" ? Buffer.from(input.content, "base64") : Buffer.from(input.content, "utf8");
		if (bytes.byteLength === 0) throw new ValidationError("Content cannot be empty.");
		const mime = input.contentType ?? guessMimeType(input.fileName);
		const endpoint = input.folderId ? "folder_upload" : "file_upload";
		const init = await ctx.client.post<{
			fileId?: string;
			id?: string;
			versionId?: string;
			uploadUrl?: string;
			url?: string;
		}>(
			endpoint,
			{
				fileName: input.fileName,
				contentType: mime,
				fileSizeBytes: bytes.byteLength,
				...(input.folderId ? { folderId: input.folderId } : {}),
				...(input.taskId ? { taskId: input.taskId } : {}),
			},
			input.folderId ? { pathParams: { id: input.folderId } } : undefined,
		);
		const fileId = init.fileId ?? init.id;
		const versionId = init.versionId;
		const uploadUrl = init.uploadUrl ?? init.url;
		if (!fileId || !versionId || !uploadUrl) throw new ElnoraError("Upload initiation returned incomplete response.");
		await ctx.client.putPresignedBytes(uploadUrl, bytes, mime);
		const confirmed = await ctx.client.post("file_upload_confirm", undefined, {
			pathParams: { id: fileId },
			queryParams: { versionId },
		});
		return {
			fileId,
			versionId,
			fileName: input.fileName,
			contentType: mime,
			sizeBytes: bytes.byteLength,
			sha256: createHash("sha256").update(bytes).digest("hex"),
			confirmed,
		};
	},
	formatOutput: fmt,
};

const archivedInput = z.object({
	limit: z.number().int().min(1).max(100).default(50).describe("Max archived files (1-100)"),
});

export const filesArchived: ElnoraCommand<z.infer<typeof archivedInput>> = {
	name: "files.archived",
	group: "files",
	description: "List archived files you can restore",
	inputSchema: archivedInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("file_archived", { queryParams: { limit: input.limit } });
	},
	formatOutput: fmt,
};

const restoreVersionInput = z.object({
	fileId: z.string().uuid().describe("File UUID"),
	versionId: z.string().uuid().describe("Historical version UUID to restore"),
});

export const filesRestoreVersion: ElnoraCommand<z.infer<typeof restoreVersionInput>> = {
	name: "files.restoreVersion",
	group: "files",
	description: "Restore a file to a specific historical version",
	inputSchema: restoreVersionInput,
	outputSchema: z.any(),
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return ctx.client.post("file_version_restore", undefined, {
			pathParams: { id: input.fileId, vid: input.versionId },
		});
	},
	formatOutput: fmt,
};

const editInput = z.object({
	fileId: z.string().uuid().describe("File UUID"),
	baseVersionId: z.string().uuid().describe("Base version UUID the edits target"),
	ops: z
		.union([z.string().min(2), z.array(z.record(z.string(), z.unknown())).max(1000)])
		.describe("Edit operations (JSON array string in CLI or array of text.replace/office.text ops in MCP)"),
	encoding: z.string().max(32).optional().describe("Text encoding (default utf-8)"),
	bom: z.boolean().optional().describe("Whether base starts with BOM"),
	sessionId: z.string().max(128).optional().describe("Optional edit session ID"),
});

export const filesEdit: ElnoraCommand<z.infer<typeof editInput>> = {
	name: "files.edit",
	group: "files",
	description: "Apply structured text.replace or office.text edit operations to a file version",
	stdinField: "ops",
	inputSchema: editInput,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		let ops: unknown = input.ops;
		if (typeof ops === "string") {
			try {
				ops = JSON.parse(ops);
			} catch {
				throw new ValidationError("ops must be a valid JSON array of edit operations.");
			}
		}
		if (!Array.isArray(ops)) throw new ValidationError("ops must be a JSON array of edit operations.");
		return ctx.client.post(
			"file_edits",
			{
				baseVersionId: input.baseVersionId,
				ops,
				...(input.encoding ? { encoding: input.encoding } : {}),
				...(input.bom !== undefined ? { bom: input.bom } : {}),
				...(input.sessionId ? { sessionId: input.sessionId } : {}),
			},
			{ pathParams: { id: input.fileId } },
		);
	},
	formatOutput: fmt,
};

const officeTextInput = z.object({
	fileId: z.string().uuid().describe("File UUID"),
	versionId: z.string().uuid().optional().describe("Optional specific version UUID"),
});

export const filesOfficeText: ElnoraCommand<z.infer<typeof officeTextInput>> = {
	name: "files.officeText",
	group: "files",
	description: "Extract structured editable text runs from an Office document (DOCX/PPTX/XLSX)",
	inputSchema: officeTextInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("file_office_text", {
			pathParams: { id: input.fileId },
			queryParams: input.versionId ? { versionId: input.versionId } : undefined,
		});
	},
	formatOutput: fmt,
};

const copyInput = z.object({
	fileId: z.string().uuid().describe("Source file UUID"),
	destinationFolderId: z.string().uuid().describe("Destination KB folder UUID"),
});

export const filesCopy: ElnoraCommand<z.infer<typeof copyInput>> = {
	name: "files.copy",
	group: "files",
	description: "Copy a file into a destination Knowledge Base folder",
	inputSchema: copyInput,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return ctx.client.post(
			"file_copy",
			{ destinationFolderId: input.destinationFolderId },
			{ pathParams: { id: input.fileId } },
		);
	},
	formatOutput: fmt,
};

const nameSearchInput = z.object({
	q: z.string().max(255).optional().describe("Filename substring"),
	limit: z.number().int().min(1).max(100).default(30).describe("Max results"),
});

export const filesSearch: ElnoraCommand<z.infer<typeof nameSearchInput>> = {
	name: "files.search",
	group: "files",
	description: "Fast filename search across accessible KB and task files",
	inputSchema: nameSearchInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("file_search", { queryParams: { q: input.q, limit: input.limit } });
	},
	formatOutput: fmt,
};

export const filesSearchAttachments: ElnoraCommand<z.infer<typeof nameSearchInput>> = {
	name: "files.searchAttachments",
	group: "files",
	description: "Search legacy task attachments by filename",
	inputSchema: nameSearchInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("attachments_search", { queryParams: { q: input.q, limit: input.limit } });
	},
	formatOutput: fmt,
};

const fileOnlyInput = z.object({ fileId: z.string().uuid().describe("File UUID") });

export const filesAccess: ElnoraCommand<z.infer<typeof fileOnlyInput>> = {
	name: "files.access",
	group: "files",
	description: "Inspect effective ACL / permissions for a file",
	inputSchema: fileOnlyInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("file_access", { pathParams: { id: input.fileId } });
	},
	formatOutput: fmt,
};

export const filesExtraction: ElnoraCommand<z.infer<typeof fileOnlyInput>> = {
	name: "files.extraction",
	group: "files",
	description: "Get text/OCR/Docling extraction status for an uploaded file",
	inputSchema: fileOnlyInput,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("file_extraction", { pathParams: { id: input.fileId } });
	},
	formatOutput: fmt,
};

export const filesRetryExtraction: ElnoraCommand<z.infer<typeof fileOnlyInput>> = {
	name: "files.retryExtraction",
	group: "files",
	description: "Re-queue failed text/OCR extraction for a file",
	inputSchema: fileOnlyInput,
	outputSchema: z.any(),
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return ctx.client.post("file_extraction_retry", {}, { pathParams: { id: input.fileId } });
	},
	formatOutput: fmt,
};

const RUN_LANGUAGE_ALIASES: Record<string, string> = {
	python: "Python",
	py: "Python",
	r: "R",
	bash: "Shell",
	sh: "Shell",
	shell: "Shell",
};

function normalizeRunLanguage(raw: string): string {
	const trimmed = raw.trim();
	return RUN_LANGUAGE_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

const runFileInput = z.object({
	fileId: z.string().uuid().describe("Code file UUID"),
	taskId: z.string().uuid().describe("Task UUID providing the execution sandbox"),
	language: z.string().min(1).max(64).describe("Script language (Python, R, or Shell)"),
	versionId: z.string().uuid().optional().describe("Optional file version UUID (defaults to head)"),
});

export const filesRun: ElnoraCommand<z.infer<typeof runFileInput>> = {
	name: "files.run",
	group: "files",
	description: "Execute a script/code file inside a task's execution sandbox (requires files:write + messages:write)",
	inputSchema: runFileInput,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write", "messages:write"] },
	async execute(input, ctx) {
		return ctx.client.post(
			"file_run",
			{
				taskId: input.taskId,
				language: normalizeRunLanguage(input.language),
				...(input.versionId ? { versionId: input.versionId } : {}),
			},
			{ pathParams: { id: input.fileId } },
		);
	},
	formatOutput: fmt,
};

export const fileParityCommands: ElnoraCommand[] = [
	filesFormats,
	filesUploadContent,
	filesArchived,
	filesRestoreVersion,
	filesEdit,
	filesOfficeText,
	filesCopy,
	filesSearch,
	filesSearchAttachments,
	filesAccess,
	filesExtraction,
	filesRetryExtraction,
	filesRun,
];
