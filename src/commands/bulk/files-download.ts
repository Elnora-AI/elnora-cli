import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { fileNameOf } from "../../lib/client.js";
import { DANGEROUS_OUTPUT_NAMES, UNICODE_BIDI_RE, WINDOWS_RESERVED_NAME_RE } from "../run.js";
import {
	bulkConcurrencyInput,
	bulkDryRunInput,
	bulkIdsInput,
	formatBulkOutput,
	parseCsvIds,
	runBulk,
} from "./_shared.js";

const inputSchema = z.object({
	fileIds: bulkIdsInput.describe("Comma-separated file UUIDs to download"),
	outDir: z.string().min(1).describe("Local output directory (created when missing)"),
	concurrency: bulkConcurrencyInput,
	dryRun: bulkDryRunInput,
});

type Input = z.infer<typeof inputSchema>;

/** The name that the platform sent, changed where a system would refuse it, hide it or run it. */
function safeBaseName(raw: string | undefined, fallback: string): string {
	const leaf = raw?.split(/[\\/]/).pop() ?? "";
	const cleaned = Array.from(leaf, (char) => {
		const code = char.charCodeAt(0);
		return code < 32 || (code >= 127 && code <= 159) || '<>:"|?*'.includes(char) || UNICODE_BIDI_RE.test(char)
			? "_"
			: char;
	})
		.join("")
		.trim()
		.replace(/[. ]+$/, "");
	if (!cleaned) return fallback;
	const special = cleaned.startsWith(".") || WINDOWS_RESERVED_NAME_RE.test(cleaned);
	return special || DANGEROUS_OUTPUT_NAMES.has(cleaned.toLowerCase()) ? `_${cleaned}` : cleaned;
}

const MAX_FILENAME_BYTES = 255;
const MAX_EXTENSION_BYTES = 64;

function truncateUtf8Bytes(value: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(value) <= maxBytes) return value;
	let end = Math.min(value.length, maxBytes);
	while (end > 0 && Buffer.byteLength(value.slice(0, end)) > maxBytes) {
		end--;
	}
	if (end > 0 && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) {
		end--;
	}
	return value.slice(0, end);
}

function uniqueName(preferred: string, fileId: string, outDir: string, used: Set<string>): string {
	const rawExt = extname(preferred);
	const ext = Buffer.byteLength(rawExt) <= MAX_EXTENSION_BYTES ? rawExt : "";
	const stem = ext ? preferred.slice(0, -ext.length) : preferred;
	/** Linux allows 255 bytes for a name, so both stem and oversized extensions are bounded safely. */
	const nameWith = (suffix: string) => {
		const maxExtBytes = Math.max(0, MAX_FILENAME_BYTES - Buffer.byteLength(suffix) - (stem ? 1 : 0));
		const safeExt = truncateUtf8Bytes(ext, maxExtBytes);
		const end = `${suffix}${safeExt}`;
		const kept = truncateUtf8Bytes(stem, MAX_FILENAME_BYTES - Buffer.byteLength(end));
		// The cut can end on a dot or a space, which Windows drops.
		const combined = `${kept}${end}`.replace(/[. ]+$/, "");
		return combined || truncateUtf8Bytes(fileId, MAX_FILENAME_BYTES);
	};
	let candidate = nameWith("");
	if (used.has(candidate.toLowerCase()) || existsSync(join(outDir, candidate))) {
		candidate = nameWith(`-${fileId}`);
	}
	let counter = 2;
	while (used.has(candidate.toLowerCase()) || existsSync(join(outDir, candidate))) {
		candidate = nameWith(`-${fileId}-${counter}`);
		counter++;
	}
	used.add(candidate.toLowerCase());
	return candidate;
}

export const bulkFilesDownload: ElnoraCommand<Input> = {
	name: "bulk.filesDownload",
	group: "bulk",
	description: "Download many files with bounded concurrency, collision-safe local filenames, and SHA-256 verification",
	inputSchema,
	outputSchema: z.any(),
	annotations: { usesLocalFilesystem: true, mcpScopes: ["files:read"] },

	async execute(input, ctx) {
		const fileIds = parseCsvIds(input.fileIds, "file-ids");
		if (!input.dryRun) mkdirSync(input.outDir, { recursive: true });
		const usedNames = new Set<string>();

		return runBulk({
			action: "bulk.filesDownload",
			items: fileIds,
			concurrency: input.concurrency,
			dryRun: input.dryRun,
			operation: async (fileId) => {
				const { bytes, contentType, contentDisposition } = await ctx.client.getBytes("file_download", {
					pathParams: { id: fileId },
				});
				const preferred = safeBaseName(fileNameOf(contentDisposition), fileId);
				const fileName = uniqueName(preferred, fileId, input.outDir, usedNames);
				const savedTo = join(input.outDir, fileName);
				writeFileSync(savedTo, bytes, { flag: "wx" });
				return {
					fileId,
					fileName,
					savedTo,
					contentType,
					sizeBytes: bytes.byteLength,
					sha256: createHash("sha256").update(bytes).digest("hex"),
				};
			},
		});
	},

	formatOutput: formatBulkOutput,
};
