import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	orgId: z.string().uuid().describe("Organization ID"),
});

type Input = z.infer<typeof inputSchema>;

export const orgsInvitations: ElnoraCommand<Input> = {
	name: "orgs.invitations",
	group: "orgs",
	description: "List pending invitations for an organization",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["orgs:read"],
		apiRoute: { method: "GET", path: "/organizations/{orgId}/invitations" },
	},

	async execute(input, ctx) {
		return ctx.client.get("org_invitations", {
			pathParams: { orgId: input.orgId },
		});
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
