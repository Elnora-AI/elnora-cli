import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({});

type Input = z.infer<typeof inputSchema>;

export const keysList: ElnoraCommand<Input> = {
	name: "api-keys.list",
	group: "api-keys",
	description: "List all API keys",
	inputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["api-keys:read"],
		apiRoute: { method: "GET", path: "/api-keys" },
	},

	async execute(_input, ctx) {
		return ctx.client.get("api_keys");
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
