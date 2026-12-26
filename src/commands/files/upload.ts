import { createHash } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../../lib/formats.generated.js";
import { readBoundedFileSync } from "../../lib/fs-safe.js";
import type { OutputFormat } from "../../lib/output.js";
import { confirmUpload, sendUpload } from "../_shared/upload.js";

const inputSchema = z.object({
	filePath: z.string().min(1).describe("Local file path to upload"),
	fileName: z.string().max(255).optional().describe("Override filename"),
	contentType: z
		.string()
		.max(100)
		.optional()
		.describe("MIME content type (auto-detected from 449-format catalog if omitted)"),
	folderId: z.string().uuid().optional().describe("Destination Knowledge Base folder UUID"),
	taskId: z.string().uuid().optional().describe("Optional task UUID to attach this upload to"),
});

type Input = z.infer<typeof inputSchema>;

export const filesUpload: ElnoraCommand<Input> = {
	name: "files.upload",
	group: "files",
	description:
		"Upload any supported file format (three-stage: initiate, verified presigned PUT, confirm with versionId)",
	inputSchema,
	annotations: { usesLocalFilesystem: true, mcpScopes: ["files:write"] },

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
		const contentType = input.contentType ?? guessMimeType(fileName);

		const { fileId, versionId } = await sendUpload(ctx.client, {
			fileName,
			bytes: fileBuffer,
			contentType,
			folderId: input.folderId,
			taskId: input.taskId,
		});
		const confirmed = await confirmUpload(ctx, fileId, versionId);

		return {
			fileId,
			versionId,
			fileName,
			contentType,
			sizeBytes: fileBuffer.byteLength,
			sha256: createHash("sha256").update(fileBuffer).digest("hex"),
			confirmed,
		};
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { fileId?: string; id?: string }).fileId ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
