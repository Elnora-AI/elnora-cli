import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	folderId: z.string().uuid().describe("Folder ID"),
});

type Input = z.infer<typeof inputSchema>;

export const foldersShares: ElnoraCommand<Input> = {
	name: "folders.shares",
	group: "folders",
	description: "List the current shares on a folder",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/folders/{id}/shares" },
	},

	async execute(input, ctx) {
		return ctx.client.get("folder_shares", { pathParams: { id: input.folderId } });
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
