import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const fileOnlyInput = z.object({ fileId: z.string().uuid().describe("File UUID") });

export const filesExtraction: ElnoraCommand<z.infer<typeof fileOnlyInput>> = {
	name: "files.extraction",
	group: "files",
	description: "Get the text extraction status of an uploaded file",
	inputSchema: fileOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("file_extraction", { pathParams: { id: input.fileId } });
	},
	formatOutput: formatJson,
};

export const filesRetryExtraction: ElnoraCommand<z.infer<typeof fileOnlyInput>> = {
	name: "files.retryExtraction",
	group: "files",
	description: "Re-queue failed text/OCR extraction for a file",
	inputSchema: fileOnlyInput,
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return ctx.client.post("file_extraction_retry", {}, { pathParams: { id: input.fileId } });
	},
	formatOutput: formatJson,
};
