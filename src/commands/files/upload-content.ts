import { createHash } from "node:crypto";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { contentTypeFor, extensionOf, isHazardFilename } from "../../lib/formats.js";
import { formatJson } from "../../lib/output.js";
import { confirmUpload, sendUpload } from "../_shared/upload.js";

/** Buffer.from skips characters that are not base64, which would store a damaged file. */
function decodeBase64(content: string): Buffer {
	// A space inside a line is not a line break: the content is plain text, or a "+" got lost on the way.
	const base64 = content
		.replace(/^data:[^,]*;base64,/i, "")
		.split(/[\r\n]+/)
		.map((line) => line.trim())
		.join("");
	if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(base64) || base64.replace(/=+$/, "").length % 4 === 1) {
		throw new ValidationError("content is not valid base64.");
	}
	return Buffer.from(base64, "base64");
}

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
	annotations: { mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		if (isHazardFilename(input.fileName)) {
			throw new ValidationError(`File extension '${extensionOf(input.fileName)}' is blocked by hazard policy.`);
		}
		const bytes = input.encoding === "base64" ? decodeBase64(input.content) : Buffer.from(input.content, "utf8");
		if (bytes.byteLength === 0) throw new ValidationError("Content cannot be empty.");
		const mime = input.contentType ?? contentTypeFor(input.fileName);
		const { fileId, versionId } = await sendUpload(ctx.client, {
			fileName: input.fileName,
			bytes,
			contentType: mime,
			folderId: input.folderId,
			taskId: input.taskId,
		});
		const confirmed = await confirmUpload(ctx, fileId, versionId);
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
	formatOutput: formatJson,
};
