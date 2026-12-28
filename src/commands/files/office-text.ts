import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const officeTextInput = z.object({
	fileId: z.string().uuid().describe("File UUID"),
	versionId: z.string().uuid().optional().describe("Optional specific version UUID"),
});

export const filesOfficeText: ElnoraCommand<z.infer<typeof officeTextInput>> = {
	name: "files.officeText",
	group: "files",
	description: "Extract structured editable text runs from an Office document (DOCX or PPTX)",
	inputSchema: officeTextInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("file_office_text", {
			pathParams: { id: input.fileId },
			queryParams: input.versionId ? { versionId: input.versionId } : undefined,
		});
	},
	formatOutput: formatJson,
};
