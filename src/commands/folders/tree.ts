import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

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
