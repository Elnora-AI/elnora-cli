import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { isBinaryFilename } from "../../lib/formats.generated.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	fileId: z.string().uuid().describe("File ID to download"),
	outputFile: z.string().optional().describe("Local path to save downloaded bytes (binary-safe)"),
	encoding: z
		.enum(["auto", "utf8", "base64"])
		.default("auto")
		.describe("Stdout encoding when --output-file is omitted"),
});

type Input = z.infer<typeof inputSchema>;

export const filesDownload: ElnoraCommand<Input> = {
	name: "files.download",
	group: "files",
	description: "Binary-safe download of any file format (save with --output-file or return UTF-8/base64 + SHA-256)",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/files/{id}/download" },
		maxOutputChars: 8 * 1024 * 1024,
	},

	async execute(input, ctx) {
		const maxInlineMcpBytes = 2 * 1024 * 1024;
		const { bytes, contentType, contentDisposition, exceededLimit, sizeBytes } = await ctx.client.getBytes(
			"file_download",
			{
				pathParams: { id: input.fileId },
				maxBytes: ctx.mode === "mcp" ? maxInlineMcpBytes : undefined,
			},
		);
		const match = contentDisposition?.match(/filename\*?=(?:UTF-8''|")?([^";\r\n"]+)/i);
		let fileName: string | undefined;
		if (match) {
			const rawName = match[1].replace(/"$/, "");
			try {
				fileName = basename(decodeURIComponent(rawName));
			} catch {
				fileName = basename(rawName);
			}
		}

		if (exceededLimit || (ctx.mode === "mcp" && bytes.byteLength > maxInlineMcpBytes)) {
			return {
				fileId: input.fileId,
				fileName,
				contentType,
				sizeBytes: sizeBytes ?? bytes.byteLength,
				truncated: true,
				hint: "File exceeds 2 MB inline MCP cap; run 'elnora files download <fileId> --output-file <path>' via CLI.",
			};
		}

		const sha256 = createHash("sha256").update(bytes).digest("hex");

		if (input.outputFile && ctx.mode === "cli") {
			writeFileSync(input.outputFile, bytes);
			return {
				fileId: input.fileId,
				fileName,
				savedTo: input.outputFile,
				contentType,
				sizeBytes: bytes.byteLength,
				sha256,
			};
		}

		const looksText =
			input.encoding === "utf8" ||
			(input.encoding === "auto" &&
				!bytes.subarray(0, Math.min(bytes.length, 8192)).includes(0) &&
				(contentType.startsWith("text/") ||
					contentType.includes("json") ||
					contentType.includes("xml") ||
					contentType.includes("yaml") ||
					(fileName !== undefined && !isBinaryFilename(fileName))));

		const chosen = looksText ? "utf8" : "base64";
		return {
			fileId: input.fileId,
			fileName,
			contentType,
			sizeBytes: bytes.byteLength,
			sha256,
			encoding: chosen,
			content: bytes.toString(chosen),
		};
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		const rec = output as Record<string, unknown>;
		if (format === "compact") return JSON.stringify(output);
		if (rec && !rec.savedTo && rec.encoding === "utf8" && typeof rec.content === "string" && format === "markdown") {
			return rec.content;
		}
		return JSON.stringify(output, null, 2);
	},
};
