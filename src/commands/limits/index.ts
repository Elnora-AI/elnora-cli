import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

function formatUnknown(output: unknown, format: OutputFormat): string {
	if (format === "compact") return (output as { id?: string })?.id ?? JSON.stringify(output);
	return JSON.stringify(output, null, 2);
}

const emptyInputSchema = z.object({});

type EmptyInput = z.infer<typeof emptyInputSchema>;

function limitsReadCommand(name: string, description: string, endpoint: string): ElnoraCommand<EmptyInput> {
	return {
		name,
		group: "limits",
		description,
		inputSchema: emptyInputSchema,
		outputSchema: z.any(),
		annotations: { readOnlyHint: true, mcpScopes: ["usage:read"] },

		async execute(_input, ctx) {
			return ctx.client.get(endpoint);
		},

		formatOutput: formatUnknown,
	};
}

export const limitsGet = limitsReadCommand(
	"limits.get",
	"Read organization spending limits and current spend against them",
	"limits",
);

export const limitsMe = limitsReadCommand(
	"limits.me",
	"Read the spending limits that apply to the current caller",
	"limits_me",
);

export function registerLimitCommands(): ElnoraCommand[] {
	return [limitsGet, limitsMe];
}
