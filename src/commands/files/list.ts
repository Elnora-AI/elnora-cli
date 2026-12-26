import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	q: z.string().max(255).optional().describe("Case-insensitive filename substring filter"),
	folderId: z.string().uuid().optional().describe("Filter to files placed directly in this folder UUID"),
	page: z.number().int().min(1).default(1).describe("Page number"),
	pageSize: z.number().int().min(1).max(200).default(50).describe("Results per page (max 200)"),
});

type Input = z.infer<typeof inputSchema>;

export const filesList: ElnoraCommand<Input> = {
	name: "files.list",
	group: "files",
	description: "List accessible workspace files with optional name, folder, and pagination filters",
	inputSchema,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, mcpScopes: ["files:read"] },

	async execute(input, ctx) {
		const { data, headers } = await ctx.client.getWithHeaders<unknown>("folders_files", {
			queryParams: {
				q: input.q,
				folderId: input.folderId,
				page: input.page,
				pageSize: input.pageSize,
			},
		});
		const totalHeader = headers.get("x-total-count");
		const truncatedHeader = headers.get("x-truncated");
		if (totalHeader !== null || truncatedHeader !== null) {
			const totalCount = totalHeader ? Number(totalHeader) : Array.isArray(data) ? data.length : 0;
			const truncated = truncatedHeader === "true";
			// Truncated on the last page: older files were never looked at, so there is no total.
			const capped = truncated && input.page * input.pageSize >= totalCount;
			return {
				items: data,
				page: input.page,
				pageSize: input.pageSize,
				...(capped
					? {
							hint: "Last page, but not all files: only the most recently changed ones were looked at. Narrow with q or folder-id, or use folders files.",
						}
					: { totalCount }),
				truncated,
			};
		}
		return data;
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
