import { createHash } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../../lib/formats.generated.js";
import { readBoundedFileSync } from "../../lib/fs-safe.js";
import type { OutputFormat } from "../../lib/output.js";
import { confirmUpload, sendUpload } from "../_shared/upload.js";
import { runBulk } from "../bulk/_shared.js";

const inputSchema = z.object({
	filePaths: z.string().min(1).describe("Comma-separated local file paths to upload (max 50)"),
	folderId: z.string().uuid().optional().describe("Destination KB folder UUID"),
	taskId: z.string().uuid().optional().describe("Optional task UUID to link uploads to"),
	concurrency: z.number().int().min(1).max(10).default(5).describe("Parallel upload workers (1-10)"),
});

type Input = z.infer<typeof inputSchema>;

export const filesUploadBatch: ElnoraCommand<Input> = {
	name: "files.uploadBatch",
	group: "files",
	description:
		"Upload up to 50 files in parallel with 449-format MIME detection, hazard checks, and versionId confirmation",
	inputSchema,
	annotations: { usesLocalFilesystem: true, mcpScopes: ["files:write"] },

	async execute(input, ctx) {
		const paths = input.filePaths
			.split(",")
			.map((p) => p.trim())
			.filter(Boolean);
		if (paths.length === 0) {
			throw new ValidationError("No file paths provided.", "Provide comma-separated file paths.");
		}
		if (paths.length > 50) {
			throw new ValidationError(
				`Too many files (${paths.length}). Maximum is 50.`,
				"Split into batches of 50 or fewer.",
			);
		}

		const { results } = await runBulk({
			action: "files.uploadBatch",
			items: paths,
			concurrency: input.concurrency,
			dryRun: false,
			itemLabel: (filePath) => basename(filePath),
			operation: async (filePath) => {
				const fileName = basename(filePath);
				if (isHazardFilename(fileName)) {
					throw new ValidationError(`Blocked hazard extension '${extractExtension(fileName)}'`);
				}
				const bytes = readBoundedFileSync(filePath, 104_857_600, {
					emptyMessage: "File is empty (0 bytes)",
					tooLargeMessage: () => "File exceeds 100 MB upload limit",
				});
				const { fileId, versionId } = await sendUpload(ctx.client, {
					fileName,
					bytes,
					contentType: guessMimeType(fileName),
					folderId: input.folderId,
					taskId: input.taskId,
				});
				await confirmUpload(ctx, fileId, versionId);
				return {
					fileId,
					versionId,
					sizeBytes: bytes.byteLength,
					sha256: createHash("sha256").update(bytes).digest("hex"),
				};
			},
		});
		return results.map(({ item, ...result }) => ({ fileName: item, ...result }));
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") {
			const results = output as { fileName: string; success: boolean }[];
			return results.map((r) => `${r.fileName}: ${r.success ? "ok" : "FAILED"}`).join(", ");
		}
		return JSON.stringify(output, null, 2);
	},
};
