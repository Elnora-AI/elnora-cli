import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ENDPOINTS } from "../../lib/config.js";
import type { OutputFormat } from "../../lib/output.js";

function formatUnknown(output: unknown, format: OutputFormat): string {
	if (format === "compact") return JSON.stringify(output);
	return JSON.stringify(output, null, 2);
}

const emptyInputSchema = z.object({});

function metadataCommand(
	name: string,
	action: string,
	description: string,
	endpoint: string,
): ElnoraCommand<z.infer<typeof emptyInputSchema>> {
	return {
		name,
		group: "secrets",
		description,
		inputSchema: emptyInputSchema,
		outputSchema: z.any(),
		annotations: {
			readOnlyHint: true,
			idempotentHint: true,
			mcpScopes: ["secrets:read"],
			mcpGroup: {
				tool: "elnora_secrets",
				action,
				description:
					"List saved secret metadata (IDs, providers, status — NEVER secret values). Actions: listOrg, listMine (secrets:read).",
			},
			apiRoute: { method: "GET", path: ENDPOINTS[endpoint] },
		},

		async execute(_input, ctx) {
			return ctx.client.get(endpoint);
		},

		formatOutput: formatUnknown,
	};
}

export const secretsList = metadataCommand(
	"secrets.list",
	"listOrg",
	"List organization secret metadata only (labels, purposes, status, and last four characters at most)",
	"org_secrets",
);

export const secretsMine = metadataCommand(
	"secrets.mine",
	"listMine",
	"List your own secret metadata only, never secret values",
	"org_secrets_mine",
);

export function registerSecretCommands(): ElnoraCommand[] {
	return [secretsList, secretsMine];
}
