import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ENDPOINTS } from "../../lib/config.js";
import {
	bulkConcurrencyInput,
	bulkDryRunInput,
	bulkIdsInput,
	formatBulkOutput,
	parseCsvIds,
	runBulk,
} from "./_shared.js";

const inputSchema = z.object({
	ids: bulkIdsInput,
	concurrency: bulkConcurrencyInput,
	dryRun: bulkDryRunInput,
});

type Input = z.infer<typeof inputSchema>;

function reviewBulkCommand(
	name: string,
	action: string,
	description: string,
	endpoint: string,
	verb: "approved" | "rejected",
): ElnoraCommand<Input> {
	return {
		name,
		group: "bulk",
		description,
		inputSchema,
		outputSchema: z.any(),
		annotations: {
			mcpScopes: ["files:write"],
			mcpGroup: { tool: "elnora_bulk", action },
			apiRoute: { method: "POST", path: ENDPOINTS[endpoint] },
			sensitiveParams: ["ids"],
		},

		async execute(input, ctx) {
			return runBulk({
				action: name,
				items: parseCsvIds(input.ids),
				concurrency: input.concurrency,
				dryRun: input.dryRun,
				operation: async (itemId) => {
					const result = await ctx.client.post(endpoint, {}, { pathParams: { id: itemId } });
					return { itemId, [verb]: true, result };
				},
			});
		},

		formatOutput: formatBulkOutput,
	};
}

export const bulkReviewApprove = reviewBulkCommand(
	"bulk.reviewApprove",
	"reviewApprove",
	"Approve many Knowledge Base review items with bounded concurrency and partial-failure reporting",
	"kb_review_approve",
	"approved",
);

export const bulkReviewReject = reviewBulkCommand(
	"bulk.reviewReject",
	"reviewReject",
	"Reject many Knowledge Base review items with bounded concurrency and partial-failure reporting",
	"kb_review_reject",
	"rejected",
);
