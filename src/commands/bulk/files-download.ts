import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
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

function safeBaseName(raw: string | undefined, fallback: string): string {
	const leaf = raw?.split(/[\\/]/).pop() ?? "";
	const cleaned = Array.from(leaf, (char) => {
		const code = char.charCodeAt(0);
		return code < 32 || code === 127 ? "_" : char;
	})
		.join("")
		.trim();
	return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : fallback;
}

function contentDispositionName(contentDisposition: string | null): string | undefined {
	const match = contentDisposition?.match(/filename\*?=(?:UTF-8''|")?([^";\r\n"]+)/i);
	if (!match) return undefined;
	try {
		return decodeURIComponent(match[1].replace(/"$/, ""));
	} catch {
		return match[1].replace(/"$/, "");
	}
}

function uniqueName(preferred: string, fileId: string, outDir: string, used: Set<string>): string {
	const ext = extname(preferred);
	const stem = ext ? preferred.slice(0, -ext.length) : preferred;
	let candidate = preferred;
	if (used.has(candidate.toLowerCase()) || existsSync(join(outDir, candidate))) {
		candidate = `${stem}-${fileId}${ext}`;
	}
	let counter = 2;
	while (used.has(candidate.toLowerCase()) || existsSync(join(outDir, candidate))) {
		candidate = `${stem}-${fileId}-${counter}${ext}`;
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
	annotations: {
		usesLocalFilesystem: true,
		hostedMcpExcluded: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/files/{id}/download" },
		sensitiveParams: ["fileIds"],
	},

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
				const preferred = safeBaseName(contentDispositionName(contentDisposition), fileId);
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
