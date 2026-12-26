import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ElnoraError, ValidationError } from "../../lib/errors.js";
import { contentTypeFor, extensionOf, isRejectedFormat, MAX_UPLOAD_BYTES } from "../../lib/formats.generated.js";
import { readBoundedFileSync } from "../../lib/fs-safe.js";
import { bulkConcurrencyInput, bulkDryRunInput, formatBulkOutput, parseCsvValues, runBulk } from "./_shared.js";

const inputSchema = z.object({
	filePaths: z.string().optional().describe("Comma-separated local file paths to upload"),
	dir: z.string().min(1).optional().describe("Local directory to scan recursively for upload files"),
	folder: z.string().uuid().optional().describe("Destination Knowledge Base folder UUID"),
	task: z.string().uuid().optional().describe("Optional task UUID to attach uploads to"),
	concurrency: bulkConcurrencyInput,
	dryRun: bulkDryRunInput,
});

type Input = z.infer<typeof inputSchema>;

const IGNORED_DIR_NAMES = new Set(["node_modules", "__pycache__"]);

function collectDirectoryFiles(dir: string): string[] {
	const files: string[] = [];
	const visit = (current: string) => {
		for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			if (entry.name.startsWith(".") || entry.isSymbolicLink() || IGNORED_DIR_NAMES.has(entry.name)) continue;
			const path = join(current, entry.name);
			if (entry.isDirectory()) visit(path);
			else if (entry.isFile()) files.push(path);
		}
	};
	visit(dir);
	return files;
}

function assertUploadable(fileName: string): void {
	const rejection = isRejectedFormat(fileName);
	if (rejection.rejected) {
		throw new ValidationError(
			rejection.reason ?? `File extension '${extensionOf(fileName)}' is blocked by the platform hazard policy.`,
			"Archive or convert the file to a safe format before uploading.",
		);
	}
}

function filePlan(filePath: string): Record<string, unknown> {
	const fileName = basename(filePath);
	assertUploadable(fileName);
	const stat = statSync(filePath);
	if (!stat.isFile()) throw new ValidationError("Path is not a regular file.");
	if (stat.size === 0) throw new ValidationError("Cannot upload an empty 0-byte file.");
	if (stat.size > MAX_UPLOAD_BYTES) {
		throw new ValidationError(`File is ${stat.size} bytes; the platform upload maximum is ${MAX_UPLOAD_BYTES} bytes.`);
	}
	return { fileName, sizeBytes: stat.size };
}

export const bulkFilesUpload: ElnoraCommand<Input> = {
	name: "bulk.filesUpload",
	group: "bulk",
	description:
		"Upload many local files with bounded concurrency, recursive directory support, hazard checks, MIME detection, and upload confirmation",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		usesLocalFilesystem: true,
		hostedMcpExcluded: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/files/upload" },
		additionalApiRoutes: [
			{ method: "POST", path: "/folders/{id}/files/upload" },
			{ method: "POST", path: "/files/{id}/upload/confirm" },
		],
		sensitiveParams: ["filePaths"],
	},

	async execute(input, ctx) {
		const hasPaths = input.filePaths !== undefined;
		const hasDir = input.dir !== undefined;
		if (hasPaths === hasDir) {
			throw new ValidationError("Pass exactly one of --file-paths or --dir.");
		}
		const paths = hasPaths
			? parseCsvValues(input.filePaths ?? "", "file-paths")
			: collectDirectoryFiles(input.dir ?? "");
		if (paths.length === 0) {
			throw new ValidationError("The directory contains no regular files to upload.");
		}

		return runBulk({
			action: "bulk.filesUpload",
			items: paths,
			concurrency: input.concurrency,
			dryRun: input.dryRun,
			itemLabel: (filePath) => basename(filePath),
			plan: filePlan,
			operation: async (filePath) => {
				const fileName = basename(filePath);
				assertUploadable(fileName);
				const fileBuffer = readBoundedFileSync(filePath, MAX_UPLOAD_BYTES, {
					emptyMessage: "Cannot upload an empty 0-byte file.",
					tooLargeMessage: (size) => `File is ${size} bytes; the platform upload maximum is ${MAX_UPLOAD_BYTES} bytes.`,
				});
				const fileSize = fileBuffer.byteLength;
				const contentType = contentTypeFor(fileName);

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
					throw new ElnoraError(
						"Upload initiation returned an incomplete response (missing fileId/versionId/uploadUrl).",
					);
				}

				await ctx.client.putPresignedBytes(presignedUrl, fileBuffer, contentType);
				await ctx.client.post("file_upload_confirm", undefined, {
					pathParams: { id: fileId },
					queryParams: { versionId },
				});

				return {
					fileName,
					filePath,
					fileId,
					versionId,
					contentType,
					sizeBytes: fileSize,
					sha256: createHash("sha256").update(fileBuffer).digest("hex"),
				};
			},
		});
	},

	formatOutput: formatBulkOutput,
};
