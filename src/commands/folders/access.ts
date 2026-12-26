import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const folderOnlyInput = z.object({ folderId: z.string().uuid().describe("Folder UUID") });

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
