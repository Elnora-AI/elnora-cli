import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { contentTypeFor, extensionOf, isRejectedFormat, MAX_UPLOAD_BYTES } from "../../lib/formats.js";
import { readBoundedFileSync } from "../../lib/fs-safe.js";
import { stripControlChars } from "../../lib/tty.js";
import { collectFilesFromDir, type SkipReason } from "../../lib/workdir-files.js";
import { confirmUpload, sendUpload } from "../_shared/upload.js";
import { bulkConcurrencyInput, bulkDryRunInput, formatBulkOutput, parseCsvValues, runBulk } from "./_shared.js";

const inputSchema = z.object({
	filePaths: z.string().optional().describe("Comma-separated local file paths to upload"),
	dir: z
		.string()
		.min(1)
		.optional()
		.describe(
			"Local directory to upload with its subdirectories. Hidden files, links and names that look like a secret stay out",
		),
	folder: z.string().uuid().optional().describe("Destination Knowledge Base folder UUID"),
	task: z.string().uuid().optional().describe("Optional task UUID to attach uploads to"),
	concurrency: bulkConcurrencyInput,
	dryRun: bulkDryRunInput,
});

type Input = z.infer<typeof inputSchema>;

interface SkippedFile {
	path: string;
	reason: SkipReason;
}

/** One command per folder, but not a whole disk by mistake. */
const MAX_DIR_FILES = 1000;

/** `hidden` is not reported: almost every folder has a .git or a .DS_Store. */
const SKIP_TEXT: Partial<Record<SkipReason, string>> = {
	secret: "the name looks like a secret",
	hardlink: "the file has hard links",
	symlink: "it is a symbolic link",
};

/** The files of a directory. Its secrets stay out, by the rules of `run --workdir`; `filePlan` checks the size. */
function collectDirectoryFiles(dir: string): { files: string[]; skipped: SkippedFile[] } {
	const skipped: SkippedFile[] = [];
	const files = collectFilesFromDir(dir, {
		label: "--dir",
		maxFiles: MAX_DIR_FILES,
		maxFileBytes: Number.POSITIVE_INFINITY,
		maxTotalBytes: Number.POSITIVE_INFINITY,
		onSkip: (path, reason) => skipped.push({ path, reason }),
	});
	// Elnora refuses these, so they are uploads that fail, as with --file-paths.
	const isRefused = ({ reason }: SkippedFile) => reason === "empty" || reason === "blocked";
	const refused = skipped.filter(isRefused).map(({ path }) => join(realpathSync(dir), path));
	return {
		files: [...files, ...refused].sort(),
		skipped: skipped.filter((file) => !isRefused(file)).sort((a, b) => a.path.localeCompare(b.path)),
	};
}

function reportSkipped(skipped: SkippedFile[]): void {
	for (const [reason, why] of Object.entries(SKIP_TEXT)) {
		const names = skipped.filter((file) => file.reason === reason).map(({ path }) => path);
		if (names.length === 0) continue;
		process.stderr.write(`Not uploaded from --dir, because ${why}: ${stripControlChars(names.join(", "))}.\n`);
	}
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
		"Upload many local files with bounded concurrency, recursive directory support (secret files stay out), hazard checks, MIME detection, and upload confirmation",
	inputSchema,
	annotations: { usesLocalFilesystem: true, mcpScopes: ["files:write"] },

	async execute(input, ctx) {
		const hasPaths = input.filePaths !== undefined;
		const hasDir = input.dir !== undefined;
		if (hasPaths === hasDir) {
			throw new ValidationError("Pass exactly one of --file-paths or --dir.");
		}
		const { files: paths, skipped } = hasPaths
			? { files: parseCsvValues(input.filePaths ?? "", "file-paths"), skipped: [] }
			: collectDirectoryFiles(input.dir ?? "");
		if (paths.length === 0) {
			const left = skipped.map(({ path, reason }) => `${path} (${reason})`).join(", ");
			throw new ValidationError(
				`The directory has no files to upload.${left ? ` Left out: ${left}.` : ""}`,
				left ? "Use --file-paths for a file that is safe to send." : undefined,
			);
		}

		reportSkipped(skipped);
		// Folders can hold files with the same name.
		const root = input.dir ? realpathSync(input.dir) : undefined;

		const summary = await runBulk({
			action: "bulk.filesUpload",
			items: paths,
			...(hasDir ? { maxItems: MAX_DIR_FILES } : {}),
			concurrency: input.concurrency,
			dryRun: input.dryRun,
			itemLabel: (filePath) => (root ? relative(root, filePath) : basename(filePath)),
			plan: filePlan,
			operation: async (filePath) => {
				const fileName = basename(filePath);
				assertUploadable(fileName);
				const fileBuffer = readBoundedFileSync(filePath, MAX_UPLOAD_BYTES, {
					// The scan refused links: refuse a file that was swapped for one since.
					...(hasDir ? { rejectSymlinks: true, rejectHardlinks: true, label: "--dir" } : {}),
					emptyMessage: "Cannot upload an empty 0-byte file.",
					tooLargeMessage: (size) => `File is ${size} bytes; the platform upload maximum is ${MAX_UPLOAD_BYTES} bytes.`,
				});
				const contentType = contentTypeFor(fileName);

				const { fileId, versionId } = await sendUpload(ctx.client, {
					fileName,
					bytes: fileBuffer,
					contentType,
					folderId: input.folder,
					taskId: input.task,
				});
				await confirmUpload(ctx, fileId, versionId);

				return {
					fileName,
					filePath,
					fileId,
					versionId,
					contentType,
					sizeBytes: fileBuffer.byteLength,
					sha256: createHash("sha256").update(fileBuffer).digest("hex"),
				};
			},
		});
		return skipped.length > 0 ? { ...summary, skipped } : summary;
	},

	formatOutput: formatBulkOutput,
};
