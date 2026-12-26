import { createHash } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../../lib/formats.generated.js";
import { readBoundedFileSync } from "../../lib/fs-safe.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	filePaths: z.string().min(1).describe("Comma-separated local file paths to upload (max 50)"),
	folder: z.string().uuid().optional().describe("Destination KB folder UUID"),
	task: z.string().uuid().optional().describe("Optional task UUID to link uploads to"),
	concurrency: z.number().int().min(1).max(10).default(5).describe("Parallel upload workers (1-10)"),
});

type Input = z.infer<typeof inputSchema>;

interface FileResult {
	fileName: string;
	success: boolean;
	fileId?: string;
	versionId?: string;
	sizeBytes?: number;
	sha256?: string;
	error?: string;
}

export const filesUploadBatch: ElnoraCommand<Input> = {
	name: "files.uploadBatch",
	group: "files",
	description:
		"Upload up to 50 files in parallel with 449-format MIME detection, hazard checks, and versionId confirmation",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		usesLocalFilesystem: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/files/upload/batch" },
		additionalApiRoutes: [
			{ method: "POST", path: "/files/upload" },
			{ method: "POST", path: "/folders/{id}/files/upload" },
			{ method: "POST", path: "/files/{id}/upload/confirm" },
		],
		sensitiveParams: ["filePaths"],
	},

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

		const results = new Array<FileResult>(paths.length);
		let next = 0;

		const worker = async () => {
			while (true) {
				const idx = next++;
				if (idx >= paths.length) return;
				const filePath = paths[idx];
				const fileName = basename(filePath);
				try {
					if (isHazardFilename(fileName)) {
						throw new ValidationError(`Blocked hazard extension '${extractExtension(fileName)}'`);
					}
					const fileBuffer = readBoundedFileSync(filePath, 104_857_600, {
						emptyMessage: "File is empty (0 bytes)",
						tooLargeMessage: () => "File exceeds 100 MB upload limit",
					});
					const fileSize = fileBuffer.byteLength;
					const contentType = guessMimeType(fileName);

					const endpoint = input.folder ? "folder_upload" : "file_upload";
					const uploadInfo = await ctx.client.post<Record<string, unknown>>(
						endpoint,
						{
							fileName,
							contentType,
							fileSizeBytes: fileSize,
							...(input.folder ? { folderId: input.folder } : {}),
							...(input.task ? { taskId: input.task } : {}),
						},
						input.folder ? { pathParams: { id: input.folder } } : undefined,
					);
					const presignedUrl = (uploadInfo.uploadUrl ?? uploadInfo.url) as string | undefined;
					const fileId = (uploadInfo.fileId ?? uploadInfo.id) as string | undefined;
					const versionId = uploadInfo.versionId as string | undefined;
					if (!presignedUrl || !fileId || !versionId) {
						throw new ValidationError("Incomplete upload initiation response from server");
					}

					await ctx.client.putPresignedBytes(presignedUrl, fileBuffer, contentType);
					await ctx.client.post("file_upload_confirm", undefined, {
						pathParams: { id: fileId },
						queryParams: { versionId },
					});

					results[idx] = {
						fileName,
						success: true,
						fileId,
						versionId,
						sizeBytes: fileSize,
						sha256: createHash("sha256").update(fileBuffer).digest("hex"),
					};
				} catch (err) {
					results[idx] = {
						fileName,
						success: false,
						error: err instanceof Error ? err.message : String(err),
					};
				}
			}
		};

		await Promise.all(Array.from({ length: Math.min(input.concurrency, paths.length) }, worker));
		return results;
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") {
			const results = output as FileResult[];
			return results.map((r) => `${r.fileName}: ${r.success ? "ok" : "FAILED"}`).join(", ");
		}
		return JSON.stringify(output, null, 2);
	},
};
