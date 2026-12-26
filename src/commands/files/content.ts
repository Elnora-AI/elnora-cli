import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";
import { deliverFile, fetchLinkedFile, outputFileInput } from "./_raw-output.js";

const inputSchema = z.object({
	fileId: z.string().uuid().describe("File ID"),
	outputFile: outputFileInput,
});

type Input = z.infer<typeof inputSchema>;

export const filesContent: ElnoraCommand<Input> = {
	name: "files.content",
	group: "files",
	description: "Get the raw content of a file",
	inputSchema,
	outputSchema: z.any(),
	rawFields: ["content"],
	annotations: { readOnlyHint: true },

	async execute(input, ctx) {
		const answer = await ctx.client.get<{ versionId?: string }>("file_content", {
			pathParams: { id: input.fileId },
		});
		return deliverFile(
			ctx,
			{ fileId: input.fileId, versionId: answer?.versionId },
			await fetchLinkedFile(ctx, answer),
			{ outputFile: input.outputFile, saveCommand: "elnora files content <fileId>" },
		);
	},

	formatOutput(output: unknown, _format: OutputFormat): string {
		if (typeof output === "string") return output;
		return JSON.stringify(output, null, 2);
	},
};
