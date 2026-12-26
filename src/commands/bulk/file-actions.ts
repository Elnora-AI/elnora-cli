import { z } from "zod";
import type { CommandContext, ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import {
	bulkConcurrencyInput,
	bulkDryRunInput,
	bulkIdsInput,
	formatBulkOutput,
	isUuid,
	MAX_BULK_ITEMS,
	parseCsvIds,
	parseCsvValues,
	runBulk,
} from "./_shared.js";

const idsInput = {
	ids: bulkIdsInput,
	concurrency: bulkConcurrencyInput,
	dryRun: bulkDryRunInput,
};

const moveInputSchema = z.object({
	ids: bulkIdsInput,
	destinationFolderId: z.string().uuid().describe("Destination Knowledge Base folder UUID"),
	concurrency: bulkConcurrencyInput,
	dryRun: bulkDryRunInput,
});

type MoveInput = z.infer<typeof moveInputSchema>;

export const bulkFilesMove: ElnoraCommand<MoveInput> = {
	name: "bulk.filesMove",
	group: "bulk",
	description: "Move many files to one Knowledge Base folder with bounded concurrency and partial-failure reporting",
	inputSchema: moveInputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["files:write"],
		mcpGroup: { tool: "elnora_bulk", action: "filesMove" },
		apiRoute: { method: "PATCH", path: "/files/{id}/move" },
		sensitiveParams: ["ids"],
	},

	async execute(input, ctx) {
		return runBulk({
			action: "bulk.filesMove",
			items: parseCsvIds(input.ids),
			concurrency: input.concurrency,
			dryRun: input.dryRun,
			operation: async (fileId) => {
				await ctx.client.patch(
					"file_move",
					{ parentFolderId: input.destinationFolderId },
					{ pathParams: { id: fileId } },
				);
				return { fileId, destinationFolderId: input.destinationFolderId };
			},
		});
	},

	formatOutput: formatBulkOutput,
};

const simpleIdsInputSchema = z.object(idsInput);
type SimpleIdsInput = z.infer<typeof simpleIdsInputSchema>;

function simpleFileBulkCommand(
	name: string,
	description: string,
	operation: (fileId: string, ctx: CommandContext) => Promise<Record<string, unknown> | undefined>,
	annotations: ElnoraCommand["annotations"],
): ElnoraCommand<SimpleIdsInput> {
	return {
		name,
		group: "bulk",
		description,
		inputSchema: simpleIdsInputSchema,
		outputSchema: z.any(),
		annotations,

		async execute(input, ctx) {
			return runBulk({
				action: name,
				items: parseCsvIds(input.ids),
				concurrency: input.concurrency,
				dryRun: input.dryRun,
				operation: (fileId) => operation(fileId, ctx),
			});
		},

		formatOutput: formatBulkOutput,
	};
}

export const bulkFilesArchive = simpleFileBulkCommand(
	"bulk.filesArchive",
	"Archive many files with bounded concurrency and partial-failure reporting",
	async (fileId, ctx) => {
		await ctx.client.del("file", { pathParams: { id: fileId } });
		return { fileId, archived: true };
	},
	{
		destructiveHint: true,
		mcpScopes: ["files:write"],
		mcpGroup: { tool: "elnora_bulk", action: "filesArchive" },
		apiRoute: { method: "DELETE", path: "/files/{id}" },
		sensitiveParams: ["ids"],
	},
);

export const bulkFilesRestore = simpleFileBulkCommand(
	"bulk.filesRestore",
	"Restore many archived files with bounded concurrency and partial-failure reporting",
	async (fileId, ctx) => {
		await ctx.client.post("file_restore", undefined, { pathParams: { id: fileId } });
		return { fileId, restored: true };
	},
	{
		mcpScopes: ["files:write"],
		mcpGroup: { tool: "elnora_bulk", action: "filesRestore" },
		apiRoute: { method: "POST", path: "/files/{id}/restore" },
		sensitiveParams: ["ids"],
	},
);

const copyInputSchema = z.object({
	ids: bulkIdsInput,
	destinationFolderId: z.string().uuid().describe("Destination Knowledge Base folder UUID"),
	concurrency: bulkConcurrencyInput,
	dryRun: bulkDryRunInput,
});

export const bulkFilesCopy: ElnoraCommand<z.infer<typeof copyInputSchema>> = {
	name: "bulk.filesCopy",
	group: "bulk",
	description: "Copy many files into one Knowledge Base folder with bounded concurrency and partial-failure reporting",
	inputSchema: copyInputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["files:write"],
		mcpGroup: { tool: "elnora_bulk", action: "filesCopy" },
		apiRoute: { method: "POST", path: "/files/{id}/copy" },
		sensitiveParams: ["ids"],
	},

	async execute(input, ctx) {
		return runBulk({
			action: "bulk.filesCopy",
			items: parseCsvIds(input.ids),
			concurrency: input.concurrency,
			dryRun: input.dryRun,
			operation: async (fileId) => {
				const copied = await ctx.client.post(
					"file_copy",
					{ destinationFolderId: input.destinationFolderId },
					{ pathParams: { id: fileId } },
				);
				return { fileId, destinationFolderId: input.destinationFolderId, copied };
			},
		});
	},

	formatOutput: formatBulkOutput,
};

const shareInputSchema = z.object({
	ids: bulkIdsInput,
	userId: z.number().int().positive().optional().describe("Organization member user ID to share with"),
	orgWide: z.boolean().default(false).describe("Share with everyone in the organization"),
	role: z.enum(["viewer", "editor", "admin"]).default("editor").describe("Access role to grant"),
	concurrency: bulkConcurrencyInput,
	dryRun: bulkDryRunInput,
});

export const bulkFilesShare: ElnoraCommand<z.infer<typeof shareInputSchema>> = {
	name: "bulk.filesShare",
	group: "bulk",
	description: "Share many files with one user or the whole organization with bounded concurrency",
	inputSchema: shareInputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["files:write"],
		mcpGroup: { tool: "elnora_bulk", action: "filesShare" },
		apiRoute: { method: "POST", path: "/files/{id}/share" },
		sensitiveParams: ["ids"],
	},

	async execute(input, ctx) {
		if (input.orgWide === (input.userId !== undefined)) {
			throw new ValidationError(
				"Specify exactly one recipient.",
				"Pass either --user-id <id> or --org-wide (not both, and not neither).",
			);
		}
		const body = input.orgWide ? { isOrgWide: true, role: input.role } : { userId: input.userId, role: input.role };
		return runBulk({
			action: "bulk.filesShare",
			items: parseCsvIds(input.ids),
			concurrency: input.concurrency,
			dryRun: input.dryRun,
			operation: async (fileId) => {
				const share = await ctx.client.post("file_share", body, { pathParams: { id: fileId } });
				return { fileId, share };
			},
		});
	},

	formatOutput: formatBulkOutput,
};

interface UnsharePair {
	fileId: string;
	aceId: string;
}

function parseUnsharePairs(raw: string): UnsharePair[] {
	const trimmed = raw.trim();
	if (!trimmed) {
		throw new ValidationError("No share pairs were provided in --pairs.");
	}
	if (trimmed.startsWith("[")) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			throw new ValidationError(
				"--pairs JSON must be a valid array.",
				'Pass a JSON array of {"fileId","aceId"} objects or comma-separated "<fileId>:<aceId>" pairs.',
			);
		}
		if (!Array.isArray(parsed) || parsed.length === 0) {
			throw new ValidationError("--pairs JSON must be a non-empty array of {fileId, aceId} objects.");
		}
		if (parsed.length > MAX_BULK_ITEMS) {
			throw new ValidationError(`--pairs accepts at most ${MAX_BULK_ITEMS} items per call (got ${parsed.length}).`);
		}
		return parsed.map((entry, idx) => {
			if (typeof entry !== "object" || entry === null) {
				throw new ValidationError(`Invalid entry at --pairs[${idx}]: expected an object with fileId and aceId.`);
			}
			const { fileId, aceId } = entry as Record<string, unknown>;
			if (typeof fileId !== "string" || !isUuid(fileId) || typeof aceId !== "string" || !isUuid(aceId)) {
				throw new ValidationError(`Invalid UUID pair at --pairs[${idx}]: both fileId and aceId must be UUIDs.`);
			}
			return { fileId, aceId };
		});
	}

	const entries = parseCsvValues(trimmed, "pairs", MAX_BULK_ITEMS);
	return entries.map((entry) => {
		const parts = entry.split(":");
		if (parts.length !== 2) {
			throw new ValidationError(
				`Invalid share pair '${entry}' in --pairs.`,
				'Use "<fileId>:<aceId>" UUID pairs separated by commas, or a JSON array of {"fileId","aceId"} objects.',
			);
		}
		const fileId = parts[0].trim();
		const aceId = parts[1].trim();
		if (!isUuid(fileId) || !isUuid(aceId)) {
			throw new ValidationError(`Invalid UUID in --pairs entry '${entry}': both fileId and aceId must be UUIDs.`);
		}
		return { fileId, aceId };
	});
}

const unshareInputSchema = z.object({
	pairs: z
		.string()
		.min(1)
		.describe('Comma-separated "<fileId>:<aceId>" UUID pairs, or a JSON array of {"fileId","aceId"} objects (max 50)'),
	concurrency: bulkConcurrencyInput,
	dryRun: bulkDryRunInput,
});

export const bulkFilesUnshare: ElnoraCommand<z.infer<typeof unshareInputSchema>> = {
	name: "bulk.filesUnshare",
	group: "bulk",
	description:
		"Revoke many file shares by file and ACE UUID pairs with bounded concurrency and partial-failure reporting",
	stdinField: "pairs",
	inputSchema: unshareInputSchema,
	outputSchema: z.any(),
	annotations: {
		destructiveHint: true,
		idempotentHint: true,
		mcpScopes: ["files:write"],
		mcpGroup: { tool: "elnora_bulk", action: "filesUnshare" },
		apiRoute: { method: "DELETE", path: "/files/{id}/share/{aceId}" },
		sensitiveParams: ["pairs"],
	},

	async execute(input, ctx) {
		return runBulk({
			action: "bulk.filesUnshare",
			items: parseUnsharePairs(input.pairs),
			concurrency: input.concurrency,
			dryRun: input.dryRun,
			itemLabel: ({ fileId, aceId }) => `${fileId}:${aceId}`,
			plan: ({ fileId, aceId }) => ({ fileId, aceId }),
			operation: async ({ fileId, aceId }) => {
				await ctx.client.del("file_share_ace", { pathParams: { id: fileId, aceId } });
				return { fileId, aceId, revoked: true };
			},
		});
	},

	formatOutput: formatBulkOutput,
};
