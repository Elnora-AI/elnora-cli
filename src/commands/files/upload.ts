import { createHash } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ElnoraError, ValidationError } from "../../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../../lib/formats.generated.js";
import { readBoundedFileSync } from "../../lib/fs-safe.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	filePath: z.string().min(1).describe("Local file path to upload"),
	fileName: z.string().max(255).optional().describe("Override filename"),
	contentType: z
		.string()
		.max(100)
		.optional()
		.describe("MIME content type (auto-detected from 449-format catalog if omitted)"),
	folder: z.string().uuid().optional().describe("Destination Knowledge Base folder UUID"),
	task: z.string().uuid().optional().describe("Optional task UUID to attach this upload to"),
});

type Input = z.infer<typeof inputSchema>;

export const filesUpload: ElnoraCommand<Input> = {
	name: "files.upload",
	group: "files",
	description:
		"Upload any supported file format (three-stage: initiate, verified presigned PUT, confirm with versionId)",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		usesLocalFilesystem: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/files/upload" },
		additionalApiRoutes: [
			{ method: "POST", path: "/folders/{id}/files/upload" },
			{ method: "POST", path: "/files/{id}/upload/confirm" },
		],
	},

	async execute(input, ctx) {
		const fileName = input.fileName ?? basename(input.filePath);
		if (isHazardFilename(fileName)) {
			throw new ValidationError(
				`File extension '${extractExtension(fileName)}' is blocked by the platform hazard policy.`,
				"Archive or convert the file to a safe format before uploading.",
			);
		}

		const fileBuffer = readBoundedFileSync(input.filePath, 104_857_600, {
			emptyMessage: "Cannot upload an empty 0-byte file.",
			tooLargeMessage: (size) => `File exceeds 100 MB upload limit (${size} bytes).`,
		});
		const fileSize = fileBuffer.byteLength;
		const contentType = input.contentType ?? guessMimeType(fileName);

		const endpoint = input.folder ? "folder_upload" : "file_upload";
		const initBody: Record<string, unknown> = {
			fileName,
			contentType,
			fileSizeBytes: fileSize,
			...(input.folder ? { folderId: input.folder } : {}),
			...(input.task ? { taskId: input.task } : {}),
		};
		const uploadInfo = await ctx.client.post<Record<string, unknown>>(
			endpoint,
			initBody,
			input.folder ? { pathParams: { id: input.folder } } : undefined,
		);
		const presignedUrl = (uploadInfo.uploadUrl ?? uploadInfo.url) as string | undefined;
		const fileId = (uploadInfo.fileId ?? uploadInfo.id) as string | undefined;
		const versionId = uploadInfo.versionId as string | undefined;
		if (!presignedUrl || !fileId || !versionId) {
			throw new ElnoraError("Upload initiation returned an incomplete response (missing fileId/versionId/uploadUrl).");
		}

		await ctx.client.putPresignedBytes(presignedUrl, fileBuffer, contentType);

		const confirmed = await ctx.client.post("file_upload_confirm", undefined, {
			pathParams: { id: fileId },
			queryParams: { versionId },
		});

		return {
			fileId,
			versionId,
			fileName,
			contentType,
			sizeBytes: fileSize,
			sha256: createHash("sha256").update(fileBuffer).digest("hex"),
			confirmed,
		};
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { fileId?: string; id?: string }).fileId ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
