import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	orgId: z.string().uuid().describe("Organization ID"),
	query: z.string().min(2).max(200).optional().describe("Name or email substring to match (minimum 2 characters)"),
	q: z.string().min(2).max(200).optional().describe("Alias for query"),
});

type Input = z.infer<typeof inputSchema>;

export const orgsDirectory: ElnoraCommand<Input> = {
	name: "orgs.directory",
	group: "orgs",
	description: "Search organization members by name or email (Share-modal typeahead)",
	inputSchema,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, mcpScopes: ["orgs:read"] },

	async execute(input, ctx) {
		const term = input.query ?? input.q;
		if (!term) {
			throw new ValidationError(
				"A search query (--query or --q) of at least 2 characters is required.",
				"Pass --query <name-or-email> (minimum 2 characters).",
			);
		}
		return ctx.client.get("org_member_directory", {
			pathParams: { orgId: input.orgId },
			queryParams: { q: term },
		});
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
