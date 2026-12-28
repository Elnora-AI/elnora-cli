import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const emptyInputSchema = z.object({});

function metadataCommand(
	name: string,
	description: string,
	endpoint: string,
): ElnoraCommand<z.infer<typeof emptyInputSchema>> {
	return {
		name,
		group: "secrets",
		description,
		inputSchema: emptyInputSchema,
		annotations: { readOnlyHint: true, mcpScopes: ["secrets:read"] },

		async execute(_input, ctx) {
			return ctx.client.get(endpoint);
		},

		formatOutput: formatJson,
	};
}

export const secretsList = metadataCommand(
	"secrets.list",
	"List organization secret metadata only (labels, purposes, status, and last four characters at most)",
	"org_secrets",
);

export const secretsMine = metadataCommand(
	"secrets.mine",
	"List your own secret metadata only, never secret values",
	"org_secrets_mine",
);

export function registerSecretCommands(): ElnoraCommand[] {
	return [secretsList, secretsMine];
}
