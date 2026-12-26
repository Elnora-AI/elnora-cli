import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	name: z.string().min(1).max(255).describe("Folder name"),
	parentId: z.string().uuid().optional().describe("Parent folder UUID for nesting"),
});

type Input = z.infer<typeof inputSchema>;

export const foldersCreate: ElnoraCommand<Input> = {
	name: "folders.create",
	group: "folders",
	description: "Create a Knowledge Base folder inside a parent folder (--parent-id required for KB folders).",
	inputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"] },

	async execute(input, ctx) {
		const body: Record<string, unknown> = { name: input.name };
		if (input.parentId) body.parentFolderId = input.parentId;
		return ctx.client.post("folder_create", body);
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
