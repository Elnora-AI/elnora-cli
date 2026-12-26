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
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: [],
		apiRoute: { method: "GET", path: "/formats" },
	},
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
	folder: z.string().uuid().optional().describe("Destination KB folder UUID"),
	task: z.string().uuid().optional().describe("Optional task UUID to link upload to"),
});

export const filesUploadContent: ElnoraCommand<z.infer<typeof uploadContentInput>> = {
	name: "files.uploadContent",
	group: "files",
	description: "Upload inline UTF-8 or base64 content end-to-end (initiate, presigned PUT, confirm with versionId)",
	stdinField: "content",
	inputSchema: uploadContentInput,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/files/upload" },
		additionalApiRoutes: [
			{ method: "POST", path: "/folders/{id}/files/upload" },
			{ method: "POST", path: "/files/{id}/upload/confirm" },
		],
		sensitiveParams: ["content"],
	},
	async execute(input, ctx) {
		if (isHazardFilename(input.fileName)) {
			throw new ValidationError(`File extension '${extractExtension(input.fileName)}' is blocked by hazard policy.`);
		}
		const bytes =
			input.encoding === "base64" ? Buffer.from(input.content, "base64") : Buffer.from(input.content, "utf8");
		if (bytes.byteLength === 0) throw new ValidationError("Content cannot be empty.");
		const mime = input.contentType ?? guessMimeType(input.fileName);
		const endpoint = input.folder ? "folder_upload" : "file_upload";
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
				...(input.folder ? { folderId: input.folder } : {}),
				...(input.task ? { taskId: input.task } : {}),
			},
			input.folder ? { pathParams: { id: input.folder } } : undefined,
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
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/files/archived" },
	},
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
	annotations: {
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/files/{id}/versions/{vid}/restore" },
	},
	async execute(input, ctx) {
		return ctx.client.post("file_version_restore", undefined, {
			pathParams: { id: input.fileId, vid: input.versionId },
		});
	},
	formatOutput: fmt,
};

const editInput = z.object({
	fileId: z.string().uuid().describe("File UUID"),
	baseVersion: z.string().uuid().describe("Base version UUID the edits target"),
	opsJson: z.string().min(2).describe("JSON array of edit ops (text.replace or office.text)"),
	encoding: z.string().max(32).optional().describe("Text encoding (default utf-8)"),
	bom: z.boolean().optional().describe("Whether base starts with BOM"),
	session: z.string().max(128).optional().describe("Optional edit session ID"),
});

export const filesEdit: ElnoraCommand<z.infer<typeof editInput>> = {
	name: "files.edit",
	group: "files",
	description: "Apply structured text.replace or office.text edit operations to a file version",
	stdinField: "opsJson",
	inputSchema: editInput,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/files/{id}/edits" },
		sensitiveParams: ["opsJson"],
	},
	async execute(input, ctx) {
		let ops: unknown;
		try {
			ops = JSON.parse(input.opsJson);
		} catch {
			throw new ValidationError("opsJson must be valid JSON array of edit operations.");
		}
		if (!Array.isArray(ops)) throw new ValidationError("opsJson must parse to a JSON array.");
		return ctx.client.post(
			"file_edits",
			{
				baseVersionId: input.baseVersion,
				ops,
				...(input.encoding ? { encoding: input.encoding } : {}),
				...(input.bom !== undefined ? { bom: input.bom } : {}),
				...(input.session ? { sessionId: input.session } : {}),
			},
			{ pathParams: { id: input.fileId } },
		);
	},
	formatOutput: fmt,
};

const officeTextInput = z.object({
	fileId: z.string().uuid().describe("File UUID"),
	version: z.string().uuid().optional().describe("Optional specific version UUID"),
});

export const filesOfficeText: ElnoraCommand<z.infer<typeof officeTextInput>> = {
	name: "files.officeText",
	group: "files",
	description: "Extract structured editable text runs from an Office document (DOCX/PPTX/XLSX)",
	inputSchema: officeTextInput,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/files/{id}/office-text" },
	},
	async execute(input, ctx) {
		return ctx.client.get("file_office_text", {
			pathParams: { id: input.fileId },
			queryParams: input.version ? { versionId: input.version } : undefined,
		});
	},
	formatOutput: fmt,
};

const copyInput = z.object({
	fileId: z.string().uuid().describe("Source file UUID"),
	destinationFolder: z.string().uuid().describe("Destination KB folder UUID"),
});

export const filesCopy: ElnoraCommand<z.infer<typeof copyInput>> = {
	name: "files.copy",
	group: "files",
	description: "Copy a file into a destination Knowledge Base folder",
	inputSchema: copyInput,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"], apiRoute: { method: "POST", path: "/files/{id}/copy" } },
	async execute(input, ctx) {
		return ctx.client.post(
			"file_copy",
			{ destinationFolderId: input.destinationFolder },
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
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/files/search" },
		sensitiveParams: ["q"],
	},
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
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/attachments/search" },
		sensitiveParams: ["q"],
	},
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
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/files/{id}/access" },
	},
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
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/files/{id}/extraction" },
	},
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
	annotations: {
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/files/{id}/extraction/retry" },
	},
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
	task: z.string().uuid().describe("Task UUID providing the isolated sandbox"),
	language: z.string().min(1).max(64).describe("Script language (Python, R, or Shell)"),
	version: z.string().uuid().optional().describe("Optional file version UUID (defaults to head)"),
});

export const filesRun: ElnoraCommand<z.infer<typeof runFileInput>> = {
	name: "files.run",
	group: "files",
	description: "Execute a script/code file inside a task's isolated sandbox (requires files:write + messages:write)",
	inputSchema: runFileInput,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["files:write", "messages:write"],
		apiRoute: { method: "POST", path: "/files/{id}/run" },
	},
	async execute(input, ctx) {
		return ctx.client.post(
			"file_run",
			{
				taskId: input.task,
				language: normalizeRunLanguage(input.language),
				...(input.version ? { versionId: input.version } : {}),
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
