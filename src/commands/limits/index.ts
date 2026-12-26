import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ENDPOINTS } from "../../lib/config.js";
import type { OutputFormat } from "../../lib/output.js";

function formatUnknown(output: unknown, format: OutputFormat): string {
	if (format === "compact") return (output as { id?: string })?.id ?? JSON.stringify(output);
	return JSON.stringify(output, null, 2);
}

const emptyInputSchema = z.object({});

type EmptyInput = z.infer<typeof emptyInputSchema>;

function limitsReadCommand(
	name: string,
	action: string,
	description: string,
	endpoint: string,
): ElnoraCommand<EmptyInput> {
	return {
		name,
		group: "limits",
		description,
		inputSchema: emptyInputSchema,
		outputSchema: z.any(),
		annotations: {
			readOnlyHint: true,
			mcpScopes: ["usage:read"],
			mcpGroup: { tool: "elnora_credits_usage", action },
			apiRoute: { method: "GET", path: ENDPOINTS[endpoint] },
		},

		async execute(_input, ctx) {
			return ctx.client.get(endpoint);
		},

		formatOutput: formatUnknown,
	};
}

export const limitsGet = limitsReadCommand(
	"limits.get",
	"limits",
	"Read organization spending limits and current spend against them",
	"limits",
);

export const limitsMe = limitsReadCommand(
	"limits.me",
	"myLimits",
	"Read the spending limits that apply to the current caller",
	"limits_me",
);

export function registerLimitCommands(): ElnoraCommand[] {
	return [limitsGet, limitsMe];
}
