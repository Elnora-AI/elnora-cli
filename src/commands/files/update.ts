import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { extractExtension, isHazardFilename } from "../../lib/formats.generated.js";
import type { OutputFormat } from "../../lib/output.js";

function parseTags(tags: string | string[] | undefined): string[] | undefined {
	if (tags === undefined) return undefined;
	return (Array.isArray(tags) ? tags : tags.split(",")).map((t) => t.trim()).filter(Boolean);
}

const inputSchema = z.object({
	fileId: z.string().uuid().describe("File ID"),
	name: z.string().min(1).max(255).optional().describe("New file name"),
	description: z.string().max(2000).optional().describe("New description"),
	folder: z.string().uuid().optional().describe("New folder ID"),
	tags: z
		.union([z.string(), z.array(z.string().max(64)).max(20)])
		.optional()
		.describe("Replacement tags (comma-separated in CLI or string array in MCP)"),
});

type Input = z.infer<typeof inputSchema>;

export const filesUpdate: ElnoraCommand<Input> = {
	name: "files.update",
	group: "files",
	description: "Update a file's metadata (name, description, folder, or tags)",
	inputSchema,
	outputSchema: z.any(),
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },

	async execute(input, ctx) {
		const { fileId, ...fields } = input;
		if (fields.name && isHazardFilename(fields.name)) {
			throw new ValidationError(`File extension '${extractExtension(fields.name)}' is blocked by hazard policy.`);
		}
		const body: Record<string, unknown> = {};
		if (fields.name !== undefined) body.name = fields.name;
		if (fields.description !== undefined) body.description = fields.description;
		if (fields.folder !== undefined) body.folderId = fields.folder;
		const parsedTags = parseTags(fields.tags);
		if (parsedTags !== undefined) body.tags = parsedTags;
		if (Object.keys(body).length === 0) {
			throw new ValidationError(
				"At least one field (name, description, folder, tags) must be provided.",
				"Provide at least one field to update.",
			);
		}
		return ctx.client.put("file", body, {
			pathParams: { id: fileId },
		});
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
