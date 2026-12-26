import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";
import { deliverFile, fetchLinkedFile, outputFileInput } from "./_raw-output.js";

const inputSchema = z.object({
	fileId: z.string().uuid().describe("File ID"),
	versionId: z.string().uuid().describe("Version ID"),
	outputFile: outputFileInput,
});

type Input = z.infer<typeof inputSchema>;

export const filesVersionContent: ElnoraCommand<Input> = {
	name: "files.versionContent",
	group: "files",
	description: "Get the raw content of a specific file version",
	inputSchema,
	outputSchema: z.any(),
	rawFields: ["content"],
	annotations: { readOnlyHint: true },

	async execute(input, ctx) {
		const answer = await ctx.client.get("file_version_content", {
			pathParams: { id: input.fileId, vid: input.versionId },
		});
		return deliverFile(ctx, { fileId: input.fileId, versionId: input.versionId }, await fetchLinkedFile(ctx, answer), {
			outputFile: input.outputFile,
			saveCommand: "elnora files version-content <fileId> <versionId>",
		});
	},

	formatOutput(output: unknown, _format: OutputFormat): string {
		if (typeof output === "string") return output;
		return JSON.stringify(output, null, 2);
	},
};
