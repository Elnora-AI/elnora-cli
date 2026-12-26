import type { CommandContext } from "../../core/command.js";
import type { ElnoraApiClient } from "../../lib/client.js";
import { ElnoraError } from "../../lib/errors.js";

/** Start an upload and send the bytes. The platform keeps the file only when the upload is also confirmed. */
export async function sendUpload(
	client: Pick<ElnoraApiClient, "post" | "putPresignedBytes">,
	file: { fileName: string; bytes: Buffer; contentType: string; folderId?: string; taskId?: string },
): Promise<{ fileId: string; versionId: string }> {
	const { fileName, bytes, contentType, folderId, taskId } = file;
	const started = await client.post<Partial<Record<"fileId" | "id" | "versionId" | "uploadUrl" | "url", string>>>(
		folderId ? "folder_upload" : "file_upload",
		{
			fileName,
			contentType,
			fileSizeBytes: bytes.byteLength,
			...(folderId ? { folderId } : {}),
			...(taskId ? { taskId } : {}),
		},
		folderId ? { pathParams: { id: folderId } } : undefined,
	);
	const fileId = started.fileId ?? started.id;
	const { versionId } = started;
	const uploadUrl = started.uploadUrl ?? started.url;
	if (!fileId || !versionId || !uploadUrl) {
		throw new ElnoraError(
			`The platform did not start the upload of '${fileName}' (missing fileId, versionId or uploadUrl).`,
		);
	}
	await client.putPresignedBytes(uploadUrl, bytes, contentType);
	return { fileId, versionId };
}

/** Last step of an upload. Its error names the ids: without them the user could only upload everything again. */
export async function confirmUpload(ctx: CommandContext, fileId: string, versionId: string): Promise<unknown> {
	try {
		return await ctx.client.post("file_upload_confirm", undefined, {
			pathParams: { id: fileId },
			queryParams: { versionId },
		});
	} catch (err) {
		if (err instanceof Error) {
			err.message += ` Only the last step failed. Try files confirm-upload ${fileId} ${versionId}. If it says that the file was not found, upload again.`;
		}
		throw err;
	}
}
