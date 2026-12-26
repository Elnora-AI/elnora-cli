import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../../lib/formats.generated.js";
import { formatJson } from "../../lib/output.js";

const folderOnlyInput = z.object({ folderId: z.string().uuid().describe("Folder UUID") });

const treeInput = z.object({
	rootFolderId: z.string().uuid().optional().describe("Start from this folder UUID (omit for all roots)"),
	maxDepth: z.number().int().min(1).max(6).default(3).describe("Maximum recursion depth (1-6)"),
});

export const foldersTree: ElnoraCommand<z.infer<typeof treeInput>> = {
	name: "folders.tree",
	group: "folders",
	description: "Walk the Knowledge Base folder hierarchy up to --max-depth",
	inputSchema: treeInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		const MAX_NODES = 200;
		const CONCURRENCY = 6;
		let visited = 0;
		type Node = { id: string; name?: string; kind?: string; children?: Node[] };
		const mapConcurrent = async <T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> => {
			const results = new Array<R>(items.length);
			let next = 0;
			const worker = async () => {
				while (true) {
					const i = next++;
					if (i >= items.length) return;
					results[i] = await fn(items[i]);
				}
			};
			await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
			return results;
		};
		const walk = async (id: string, depth: number): Promise<Node[]> => {
			if (depth >= input.maxDepth || visited >= MAX_NODES) return [];
			const kids = (await ctx.client.get<Node[]>("folder_children", { pathParams: { id } })) ?? [];
			const slice = kids.slice(0, Math.max(0, MAX_NODES - visited));
			visited += slice.length;
			return mapConcurrent(slice, async (k) => {
				const sub = depth + 1 < input.maxDepth && visited < MAX_NODES ? await walk(k.id, depth + 1) : [];
				return { id: k.id, name: k.name, kind: k.kind, ...(sub.length > 0 ? { children: sub } : {}) };
			});
		};
		if (input.rootFolderId) {
			const root = await ctx.client.get<Node>("folder", { pathParams: { id: input.rootFolderId } });
			const children = await walk(input.rootFolderId, 0);
			return { ...root, children, truncated: visited >= MAX_NODES };
		}
		const roots = (await ctx.client.get<Node[]>("folder_roots")) ?? [];
		const rootSlice = roots.slice(0, MAX_NODES);
		visited += rootSlice.length;
		const tree = await mapConcurrent(rootSlice, async (r) => {
			const children = visited < MAX_NODES ? await walk(r.id, 0) : [];
			return { id: r.id, name: r.name, kind: r.kind, ...(children.length > 0 ? { children } : {}) };
		});
		return { roots: tree, truncated: visited >= MAX_NODES };
	},
	formatOutput: formatJson,
};

export const foldersFileCount: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.fileCount",
	group: "folders",
	description: "Count files inside a folder subtree",
	inputSchema: folderOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("folder_file_count", { pathParams: { id: input.folderId } });
	},
	formatOutput: formatJson,
};

const archivedInput = z.object({
	limit: z.number().int().min(1).max(100).default(50).describe("Max archived folders"),
});

export const foldersArchived: ElnoraCommand<z.infer<typeof archivedInput>> = {
	name: "folders.archived",
	group: "folders",
	description: "List archived Knowledge Base folders",
	inputSchema: archivedInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("folder_archived", { queryParams: { limit: input.limit } });
	},
	formatOutput: formatJson,
};

const copyFolderInput = z.object({
	folderId: z.string().uuid().describe("Source folder UUID"),
	destinationFolderId: z.string().uuid().describe("Destination folder UUID"),
});

export const foldersCopy: ElnoraCommand<z.infer<typeof copyFolderInput>> = {
	name: "folders.copy",
	group: "folders",
	description: "Copy a folder and its contents into a destination folder",
	inputSchema: copyFolderInput,
	annotations: { mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return ctx.client.post(
			"folder_copy",
			{ destinationFolderId: input.destinationFolderId },
			{ pathParams: { id: input.folderId } },
		);
	},
	formatOutput: formatJson,
};

export const foldersArchive: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.archive",
	group: "folders",
	description: "Archive a Knowledge Base folder",
	inputSchema: folderOnlyInput,
	annotations: { destructiveHint: true, idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		await ctx.client.post("folder_archive", {}, { pathParams: { id: input.folderId } });
		return { archived: true, folderId: input.folderId };
	},
	formatOutput: formatJson,
};

export const foldersRestore: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.restore",
	group: "folders",
	description: "Restore an archived Knowledge Base folder",
	inputSchema: folderOnlyInput,
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return (
			(await ctx.client.post("folder_restore", {}, { pathParams: { id: input.folderId } })) ?? {
				restored: true,
				folderId: input.folderId,
			}
		);
	},
	formatOutput: formatJson,
};

export const foldersAccess: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.access",
	group: "folders",
	description: "Inspect effective ACL / permissions on a folder",
	inputSchema: folderOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("folder_access", { pathParams: { id: input.folderId } });
	},
	formatOutput: formatJson,
};

export const foldersBreakInheritance: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.breakInheritance",
	group: "folders",
	description: "Break ACL inheritance on a folder so only explicit grants apply",
	inputSchema: folderOnlyInput,
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return (
			(await ctx.client.post("folder_break_inheritance", {}, { pathParams: { id: input.folderId } })) ?? {
				inheritanceBroken: true,
				folderId: input.folderId,
			}
		);
	},
	formatOutput: formatJson,
};

const containedOverridesInput = z.object({
	folderId: z.string().uuid().describe("Folder UUID"),
	narrowTo: z.enum(["private", "people"]).optional().describe("Optional planned narrowing mode"),
});

export const foldersContainedOverrides: ElnoraCommand<z.infer<typeof containedOverridesInput>> = {
	name: "folders.containedOverrides",
	group: "folders",
	description: "List files inside a folder with direct share overrides wider than the folder",
	inputSchema: containedOverridesInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("folder_contained_overrides", {
			pathParams: { id: input.folderId },
			queryParams: input.narrowTo ? { narrowTo: input.narrowTo } : undefined,
		});
	},
	formatOutput: formatJson,
};

const narrowCascadeInput = z.object({
	folderId: z.string().uuid().describe("Folder UUID"),
	fileIds: z.string().min(1).describe("Comma-separated contained file UUIDs to narrow"),
	narrowTo: z.enum(["private", "people"]).optional().describe("Target narrowing mode"),
});

export const foldersNarrowCascade: ElnoraCommand<z.infer<typeof narrowCascadeInput>> = {
	name: "folders.narrowCascade",
	group: "folders",
	description: "Cascade folder sharing narrowing to listed contained files",
	inputSchema: narrowCascadeInput,
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		const ids = input.fileIds
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		return ctx.client.post(
			"folder_narrow_cascade",
			{ fileIds: ids, ...(input.narrowTo ? { narrowTo: input.narrowTo } : {}) },
			{ pathParams: { id: input.folderId } },
		);
	},
	formatOutput: formatJson,
};

export const foldersSharingDrift: ElnoraCommand<Record<string, never>> = {
	name: "folders.sharingDrift",
	group: "folders",
	description: "Check Knowledge Base sharing drift across your organization",
	inputSchema: z.object({}),
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(_input, ctx) {
		return ctx.client.get("folder_sharing_drift");
	},
	formatOutput: formatJson,
};

const folderUploadInitInput = z.object({
	folderId: z.string().uuid().describe("Folder UUID"),
	fileName: z.string().min(1).max(255).describe("Filename"),
	fileSizeBytes: z.number().int().min(1).max(104_857_600).describe("File size in bytes"),
	contentType: z.string().max(100).optional().describe("MIME type (auto-detected if omitted)"),
	taskId: z.string().uuid().optional().describe("Optional task UUID"),
});

export const foldersUpload: ElnoraCommand<z.infer<typeof folderUploadInitInput>> = {
	name: "folders.upload",
	group: "folders",
	description:
		"Initiate a presigned upload directly into a Knowledge Base folder. PUT the bytes with the header Content-Type set to the returned contentType, then use files confirm-upload",
	inputSchema: folderUploadInitInput,
	rawFields: ["uploadUrl"],
	annotations: { mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		if (isHazardFilename(input.fileName)) {
			throw new ValidationError(`Blocked hazard extension '${extractExtension(input.fileName)}'.`);
		}
		const contentType = input.contentType ?? guessMimeType(input.fileName);
		const started = await ctx.client.post<object>(
			"folder_upload",
			{
				fileName: input.fileName,
				fileSizeBytes: input.fileSizeBytes,
				contentType,
				...(input.taskId ? { taskId: input.taskId } : {}),
			},
			{ pathParams: { id: input.folderId } },
		);
		return { ...started, contentType };
	},
	formatOutput: formatJson,
};

const folderUploadBatchItemSchema = z.object({
	fileName: z.string().min(1).max(255),
	fileSizeBytes: z.number().int().min(1).max(104_857_600),
	contentType: z.string().max(100).optional(),
	taskId: z.string().uuid().optional(),
});

const folderUploadBatchInitInput = z.object({
	folderId: z.string().uuid().describe("Folder UUID"),
	items: z
		.union([z.string().min(2), z.array(folderUploadBatchItemSchema).min(1).max(50)])
		.describe(
			"Upload items (JSON array string in CLI or array of {fileName, fileSizeBytes, contentType?, taskId?} in MCP)",
		),
});

export const foldersUploadBatch: ElnoraCommand<z.infer<typeof folderUploadBatchInitInput>> = {
	name: "folders.uploadBatch",
	group: "folders",
	description:
		"Batch-initiate presigned uploads directly into a Knowledge Base folder. For each item, PUT the bytes with the header Content-Type set to the returned contentType, then use files confirm-upload",
	stdinField: "items",
	inputSchema: folderUploadBatchInitInput,
	rawFields: ["uploadUrl"],
	annotations: { mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		let raw: unknown = input.items;
		if (typeof raw === "string") {
			try {
				raw = JSON.parse(raw);
			} catch {
				throw new ValidationError("items must be a valid JSON array.");
			}
		}
		if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("items must be a non-empty JSON array.");
		const items = raw.map((it: Record<string, unknown>) => {
			const fileName = String(it.fileName ?? "");
			if (isHazardFilename(fileName)) throw new ValidationError(`Blocked hazard extension on '${fileName}'.`);
			return {
				fileName,
				fileSizeBytes: Number(it.fileSizeBytes),
				contentType: typeof it.contentType === "string" ? it.contentType : guessMimeType(fileName),
				...(it.taskId ? { taskId: it.taskId } : {}),
			};
		});
		const answer = await ctx.client.post<{ items: { data?: object }[] }>(
			"folder_upload_batch",
			{ items },
			{ pathParams: { id: input.folderId } },
		);
		// A failed item has no data.
		const started = answer.items.map((item, i) =>
			item.data ? { ...item, data: { ...item.data, contentType: items[i].contentType } } : item,
		);
		return { ...answer, items: started };
	},
	formatOutput: formatJson,
};

export const foldersEnsureDrafts: ElnoraCommand<Record<string, never>> = {
	name: "folders.ensureDrafts",
	group: "folders",
	description: "Ensure the caller's personal drafts folder exists",
	inputSchema: z.object({}),
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(_input, ctx) {
		return ctx.client.post("folder_drafts_user", {});
	},
	formatOutput: formatJson,
};

const ensureKbInput = z.object({
	displayName: z.string().max(120).optional().describe("Optional display name for personal KB folder"),
});

export const foldersEnsureKb: ElnoraCommand<z.infer<typeof ensureKbInput>> = {
	name: "folders.ensureKb",
	group: "folders",
	description: "Ensure the caller's personal Knowledge Base landing folder exists",
	inputSchema: ensureKbInput,
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return ctx.client.post("folder_ensure_user_kb", input.displayName ? { displayName: input.displayName } : {});
	},
	formatOutput: formatJson,
};

const ensureTaskUploadsInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
});

export const foldersEnsureTaskUploads: ElnoraCommand<z.infer<typeof ensureTaskUploadsInput>> = {
	name: "folders.ensureTaskUploads",
	group: "folders",
	description: "Ensure the uploads folder for a specific task exists",
	inputSchema: ensureTaskUploadsInput,
	annotations: { idempotentHint: true, mcpScopes: ["files:write"] },
	async execute(input, ctx) {
		return ctx.client.post("folder_uploads_task", {}, { pathParams: { taskId: input.taskId } });
	},
	formatOutput: formatJson,
};

export const folderParityCommands: ElnoraCommand[] = [
	foldersTree,
	foldersFileCount,
	foldersArchived,
	foldersCopy,
	foldersArchive,
	foldersRestore,
	foldersAccess,
	foldersBreakInheritance,
	foldersContainedOverrides,
	foldersNarrowCascade,
	foldersSharingDrift,
	foldersUpload,
	foldersUploadBatch,
	foldersEnsureDrafts,
	foldersEnsureKb,
	foldersEnsureTaskUploads,
];
