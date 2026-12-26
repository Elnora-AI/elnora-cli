import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";
import { paginationInput } from "../_shared/pagination.js";

const inputSchema = z.object({
	status: z
		.enum(["active", "archived", "all"])
		.optional()
		.describe("Lifecycle filter: active (default), archived, or all"),
	ids: z.string().optional().describe("Optional comma-separated task UUIDs to fetch"),
	...paginationInput,
});

type Input = z.infer<typeof inputSchema>;

export const tasksList: ElnoraCommand<Input> = {
	name: "tasks.list",
	group: "tasks",
	description: "List tasks in your active organization, optionally filtered by lifecycle status or task IDs",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["tasks:read"],
		apiRoute: { method: "GET", path: "/tasks" },
		sensitiveParams: ["ids"],
	},

	async execute(input, ctx) {
		const queryParams: Record<string, string | number | undefined> = {
			page: input.page,
			pageSize: input.pageSize,
			status: input.status,
			ids: input.ids,
		};
		return ctx.client.get("tasks", { queryParams });
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
