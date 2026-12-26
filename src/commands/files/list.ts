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
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["files:read"],
		apiRoute: { method: "GET", path: "/folders/files" },
		sensitiveParams: ["q"],
	},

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
			return {
				items: data,
				page: input.page,
				pageSize: input.pageSize,
				totalCount: totalHeader ? Number(totalHeader) : Array.isArray(data) ? data.length : undefined,
				truncated: truncatedHeader === "true",
			};
		}
		return data;
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
