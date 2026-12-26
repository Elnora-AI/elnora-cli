import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../../lib/formats.generated.js";
import type { OutputFormat } from "../../lib/output.js";

const fmt = (output: unknown, format: OutputFormat): string =>
	format === "compact" ? JSON.stringify(output) : JSON.stringify(output, null, 2);

const folderOnlyInput = z.object({ folderId: z.string().uuid().describe("Folder UUID") });

const treeInput = z.object({
	rootFolder: z.string().uuid().optional().describe("Start from this folder UUID (omit for all roots)"),
	maxDepth: z.number().int().min(1).max(6).default(3).describe("Maximum recursion depth (1-6)"),
});

export const foldersTree: ElnoraCommand<z.infer<typeof treeInput>> = {
	name: "folders.tree",
	group: "folders",
	description: "Walk the Knowledge Base folder hierarchy up to --max-depth",
	inputSchema: treeInput,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/folders/roots" },
		additionalApiRoutes: [
			{ method: "GET", path: "/folders/{id}" },
			{ method: "GET", path: "/folders/{id}/children" },
		],
	},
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
		if (input.rootFolder) {
			const root = await ctx.client.get<Node>("folder", { pathParams: { id: input.rootFolder } });
			const children = await walk(input.rootFolder, 0);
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
	formatOutput: fmt,
};

export const foldersFileCount: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.fileCount",
	group: "folders",
	description: "Count files inside a folder subtree",
	inputSchema: folderOnlyInput,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/folders/{id}/file-count" },
	},
	async execute(input, ctx) {
		return ctx.client.get("folder_file_count", { pathParams: { id: input.folderId } });
	},
	formatOutput: fmt,
};

const archivedInput = z.object({
	limit: z.number().int().min(1).max(100).default(50).describe("Max archived folders"),
});

export const foldersArchived: ElnoraCommand<z.infer<typeof archivedInput>> = {
	name: "folders.archived",
	group: "folders",
	description: "List archived Knowledge Base folders",
	inputSchema: archivedInput,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/folders/archived" },
	},
	async execute(input, ctx) {
		return ctx.client.get("folder_archived", { queryParams: { limit: input.limit } });
	},
	formatOutput: fmt,
};

const copyFolderInput = z.object({
	folderId: z.string().uuid().describe("Source folder UUID"),
	destinationFolder: z.string().uuid().describe("Destination folder UUID"),
});

export const foldersCopy: ElnoraCommand<z.infer<typeof copyFolderInput>> = {
	name: "folders.copy",
	group: "folders",
	description: "Copy a folder and its contents into a destination folder",
	inputSchema: copyFolderInput,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"], apiRoute: { method: "POST", path: "/folders/{id}/copy" } },
	async execute(input, ctx) {
		return ctx.client.post(
			"folder_copy",
			{ destinationFolderId: input.destinationFolder },
			{ pathParams: { id: input.folderId } },
		);
	},
	formatOutput: fmt,
};

export const foldersArchive: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.archive",
	group: "folders",
	description: "Archive a Knowledge Base folder",
	inputSchema: folderOnlyInput,
	outputSchema: z.any(),
	annotations: {
		destructiveHint: true,
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/folders/{id}/archive" },
	},
	async execute(input, ctx) {
		await ctx.client.post("folder_archive", {}, { pathParams: { id: input.folderId } });
		return { archived: true, folderId: input.folderId };
	},
	formatOutput: fmt,
};

export const foldersRestore: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.restore",
	group: "folders",
	description: "Restore an archived Knowledge Base folder",
	inputSchema: folderOnlyInput,
	outputSchema: z.any(),
	annotations: {
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/folders/{id}/restore" },
	},
	async execute(input, ctx) {
		return (
			(await ctx.client.post("folder_restore", {}, { pathParams: { id: input.folderId } })) ?? {
				restored: true,
				folderId: input.folderId,
			}
		);
	},
	formatOutput: fmt,
};

export const foldersAccess: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.access",
	group: "folders",
	description: "Inspect effective ACL / permissions on a folder",
	inputSchema: folderOnlyInput,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/folders/{id}/access" },
	},
	async execute(input, ctx) {
		return ctx.client.get("folder_access", { pathParams: { id: input.folderId } });
	},
	formatOutput: fmt,
};

export const foldersBreakInheritance: ElnoraCommand<z.infer<typeof folderOnlyInput>> = {
	name: "folders.breakInheritance",
	group: "folders",
	description: "Break ACL inheritance on a folder so only explicit grants apply",
	inputSchema: folderOnlyInput,
	outputSchema: z.any(),
	annotations: {
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/folders/{id}/break-inheritance" },
	},
	async execute(input, ctx) {
		return (
			(await ctx.client.post("folder_break_inheritance", {}, { pathParams: { id: input.folderId } })) ?? {
				inheritanceBroken: true,
				folderId: input.folderId,
			}
		);
	},
	formatOutput: fmt,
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
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/folders/{id}/contained-overrides" },
	},
	async execute(input, ctx) {
		return ctx.client.get("folder_contained_overrides", {
			pathParams: { id: input.folderId },
			queryParams: input.narrowTo ? { narrowTo: input.narrowTo } : undefined,
		});
	},
	formatOutput: fmt,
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
	outputSchema: z.any(),
	annotations: {
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/folders/{id}/narrow-cascade" },
		sensitiveParams: ["fileIds"],
	},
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
	formatOutput: fmt,
};

export const foldersSharingDrift: ElnoraCommand<Record<string, never>> = {
	name: "folders.sharingDrift",
	group: "folders",
	description: "Check Knowledge Base sharing drift across your organization",
	inputSchema: z.object({}),
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/folders/sharing-drift" },
	},
	async execute(_input, ctx) {
		return ctx.client.get("folder_sharing_drift");
	},
	formatOutput: fmt,
};

const folderUploadInitInput = z.object({
	folderId: z.string().uuid().describe("Folder UUID"),
	fileName: z.string().min(1).max(255).describe("Filename"),
	fileSizeBytes: z.number().int().min(1).max(104_857_600).describe("File size in bytes"),
	contentType: z.string().max(100).optional().describe("MIME type (auto-detected if omitted)"),
	task: z.string().uuid().optional().describe("Optional task UUID"),
});

export const foldersUpload: ElnoraCommand<z.infer<typeof folderUploadInitInput>> = {
	name: "folders.upload",
	group: "folders",
	description: "Initiate a presigned upload directly into a Knowledge Base folder",
	inputSchema: folderUploadInitInput,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"], apiRoute: { method: "POST", path: "/folders/{id}/files/upload" } },
	async execute(input, ctx) {
		if (isHazardFilename(input.fileName)) {
			throw new ValidationError(`Blocked hazard extension '${extractExtension(input.fileName)}'.`);
		}
		return ctx.client.post(
			"folder_upload",
			{
				fileName: input.fileName,
				fileSizeBytes: input.fileSizeBytes,
				contentType: input.contentType ?? guessMimeType(input.fileName),
				...(input.task ? { taskId: input.task } : {}),
			},
			{ pathParams: { id: input.folderId } },
		);
	},
	formatOutput: fmt,
};

const folderUploadBatchInitInput = z.object({
	folderId: z.string().uuid().describe("Folder UUID"),
	itemsJson: z.string().min(2).describe("JSON array of {fileName, fileSizeBytes, contentType?, taskId?} items"),
});

export const foldersUploadBatch: ElnoraCommand<z.infer<typeof folderUploadBatchInitInput>> = {
	name: "folders.uploadBatch",
	group: "folders",
	description: "Batch-initiate presigned uploads directly into a Knowledge Base folder",
	stdinField: "itemsJson",
	inputSchema: folderUploadBatchInitInput,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/folders/{id}/files/upload/batch" },
		sensitiveParams: ["itemsJson"],
	},
	async execute(input, ctx) {
		let raw: unknown;
		try {
			raw = JSON.parse(input.itemsJson);
		} catch {
			throw new ValidationError("itemsJson must be a valid JSON array.");
		}
		if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("itemsJson must be a non-empty JSON array.");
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
		return ctx.client.post("folder_upload_batch", { items }, { pathParams: { id: input.folderId } });
	},
	formatOutput: fmt,
};

export const foldersEnsureDrafts: ElnoraCommand<Record<string, never>> = {
	name: "folders.ensureDrafts",
	group: "folders",
	description: "Ensure the caller's personal drafts folder exists",
	inputSchema: z.object({}),
	outputSchema: z.any(),
	annotations: {
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/folders/drafts-user" },
	},
	async execute(_input, ctx) {
		return ctx.client.post("folder_drafts_user", {});
	},
	formatOutput: fmt,
};

const ensureKbInput = z.object({
	displayName: z.string().max(120).optional().describe("Optional display name for personal KB folder"),
});

export const foldersEnsureKb: ElnoraCommand<z.infer<typeof ensureKbInput>> = {
	name: "folders.ensureKb",
	group: "folders",
	description: "Ensure the caller's personal Knowledge Base landing folder exists",
	inputSchema: ensureKbInput,
	outputSchema: z.any(),
	annotations: {
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/folders/ensure-user-kb-folder" },
		sensitiveParams: ["displayName"],
	},
	async execute(input, ctx) {
		return ctx.client.post("folder_ensure_user_kb", input.displayName ? { displayName: input.displayName } : {});
	},
	formatOutput: fmt,
};

const ensureTaskUploadsInput = z.object({
	taskId: z.string().uuid().describe("Task UUID"),
});

export const foldersEnsureTaskUploads: ElnoraCommand<z.infer<typeof ensureTaskUploadsInput>> = {
	name: "folders.ensureTaskUploads",
	group: "folders",
	description: "Ensure the uploads folder for a specific task exists",
	inputSchema: ensureTaskUploadsInput,
	outputSchema: z.any(),
	annotations: {
		idempotentHint: true,
		mcpScopes: ["files:write"],
		apiRoute: { method: "POST", path: "/folders/uploads-task/{taskId}" },
	},
	async execute(input, ctx) {
		return ctx.client.post("folder_uploads_task", {}, { pathParams: { taskId: input.taskId } });
	},
	formatOutput: fmt,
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
