import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../../lib/formats.generated.js";
import type { OutputFormat } from "../../lib/output.js";

function parseTags(tags: string | string[] | undefined): string[] | undefined {
	if (tags === undefined) return undefined;
	const list = (Array.isArray(tags) ? tags : tags.split(",")).map((t) => t.trim()).filter(Boolean);
	return list;
}

const inputSchema = z.object({
	name: z.string().min(1).max(255).describe("File name"),
	folder: z.string().uuid().optional().describe("Folder UUID"),
	type: z.string().min(1).default("document").describe("File type: document, protocol, or upload"),
	description: z.string().max(2000).optional().describe("Optional description"),
	contentType: z
		.string()
		.max(100)
		.optional()
		.describe("Optional MIME type (auto-detected from the 449-format catalog if omitted)"),
	content: z.string().optional().describe("Optional initial UTF-8 text content"),
	tags: z
		.union([z.string(), z.array(z.string().max(64)).max(20)])
		.optional()
		.describe("Optional tags (comma-separated in CLI or string array in MCP)"),
});

type Input = z.infer<typeof inputSchema>;

export const filesCreate: ElnoraCommand<Input> = {
	name: "files.create",
	group: "files",
	description: "Create a new workspace file (optionally with initial text content)",
	stdinField: "content",
	inputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"] },

	async execute(input, ctx) {
		if (isHazardFilename(input.name)) {
			throw new ValidationError(
				`File extension '${extractExtension(input.name)}' is blocked by the platform hazard policy.`,
			);
		}
		const body: Record<string, unknown> = {
			name: input.name,
			fileType: input.type,
			contentType: input.contentType ?? guessMimeType(input.name),
		};
		if (input.folder) body.folderId = input.folder;
		if (input.description !== undefined) body.description = input.description;
		if (input.content !== undefined) body.content = input.content;
		const parsedTags = parseTags(input.tags);
		if (parsedTags !== undefined) body.tags = parsedTags;
		return ctx.client.post("files", body);
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
