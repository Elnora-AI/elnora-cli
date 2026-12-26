import { basename } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";
import { deliverFile, inlineLimit, outputFileInput } from "./_raw-output.js";

const inputSchema = z.object({
	fileId: z.string().uuid().describe("File ID to download"),
	outputFile: outputFileInput,
	encoding: z
		.enum(["auto", "utf8", "base64"])
		.default("auto")
		.describe("Content encoding in the JSON answer; on the command line utf8 and base64 also choose JSON"),
});

type Input = z.infer<typeof inputSchema>;

export const filesDownload: ElnoraCommand<Input> = {
	name: "files.download",
	group: "files",
	description:
		"Binary-safe download of any file format (raw bytes on stdout, --output-file to save, --json or MCP for UTF-8/base64 + SHA-256)",
	inputSchema,
	outputSchema: z.any(),
	rawFields: ["content"],
	annotations: { readOnlyHint: true, mcpScopes: ["files:read"] },

	async execute(input, ctx) {
		const file = await ctx.client.getBytes("file_download", {
			pathParams: { id: input.fileId },
			maxBytes: inlineLimit(ctx),
		});
		const match = file.contentDisposition?.match(/filename\*?=(?:UTF-8''|")?([^";\r\n"]+)/i);
		let fileName: string | undefined;
		if (match) {
			const rawName = match[1].replace(/"$/, "");
			try {
				fileName = basename(decodeURIComponent(rawName));
			} catch {
				fileName = basename(rawName);
			}
		}

		return deliverFile(
			ctx,
			{ fileId: input.fileId },
			{ ...file, fileName },
			{
				outputFile: input.outputFile,
				encoding: input.encoding,
				saveCommand: "elnora files download <fileId>",
			},
		);
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
