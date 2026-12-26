import type { CommandContext } from "../../core/command.js";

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
