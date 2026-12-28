import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const orgOnlyInput = z.object({ orgId: z.string().uuid().describe("Organization UUID") });

export const orgsSso: ElnoraCommand<z.infer<typeof orgOnlyInput>> = {
	name: "orgs.sso",
	group: "orgs",
	description: "Read SSO configuration status for an organization",
	inputSchema: orgOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["orgs:read"] },
	async execute(input, ctx) {
		return ctx.client.get("org_sso", { pathParams: { orgId: input.orgId } });
	},
	formatOutput: formatJson,
};
