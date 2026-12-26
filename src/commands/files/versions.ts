import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	fileId: z.string().uuid().describe("File ID"),
	// Scripts from earlier versions pass these. The platform always returns the whole list.
	page: z.number().int().optional().describe("No effect: the list is always complete"),
	pageSize: z.number().int().optional().describe("No effect: the list is always complete"),
});

type Input = z.infer<typeof inputSchema>;

export const filesVersions: ElnoraCommand<Input> = {
	name: "files.versions",
	group: "files",
	description: "List versions of a file",
	inputSchema,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true },

	async execute(input, ctx) {
		return ctx.client.get("file_versions", { pathParams: { id: input.fileId } });
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
