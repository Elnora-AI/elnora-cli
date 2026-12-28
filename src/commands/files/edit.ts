import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { formatJson } from "../../lib/output.js";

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
	annotations: { mcpScopes: ["files:read", "files:write"] },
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
	formatOutput: formatJson,
};
