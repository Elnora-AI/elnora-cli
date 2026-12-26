import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	itemId: z.string().uuid().describe("Review item ID"),
});

type Input = z.infer<typeof inputSchema>;

export const reviewApprove: ElnoraCommand<Input> = {
	name: "review.approve",
	group: "review",
	description: "Approve a Knowledge Base review item, applying its proposed change",
	inputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"], apiRoute: { method: "POST", path: "/kb-review-items/{id}/approve" } },

	async execute(input, ctx) {
		return ctx.client.post("kb_review_approve", {}, { pathParams: { id: input.itemId } });
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
