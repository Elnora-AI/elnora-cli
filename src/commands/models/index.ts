import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ENDPOINTS } from "../../lib/config.js";
import type { OutputFormat } from "../../lib/output.js";

function formatUnknown(output: unknown, format: OutputFormat): string {
	if (format === "compact") return (output as { id?: string })?.id ?? JSON.stringify(output);
	return JSON.stringify(output, null, 2);
}

const emptyInputSchema = z.object({});

function readCommand(
	name: string,
	action: string,
	description: string,
	endpoint: string,
): ElnoraCommand<z.infer<typeof emptyInputSchema>> {
	return {
		name,
		group: "models",
		description,
		inputSchema: emptyInputSchema,
		outputSchema: z.any(),
		annotations: {
			readOnlyHint: true,
			mcpScopes: ["models:read"],
			mcpGroup: { tool: "elnora_models", action },
			apiRoute: { method: "GET", path: ENDPOINTS[endpoint] },
		},

		async execute(_input, ctx) {
			return ctx.client.get(endpoint);
		},

		formatOutput: formatUnknown,
	};
}

export const modelsCatalogue = readCommand(
	"models.catalogue",
	"catalogue",
	"Read the organization model catalogue with rates and availability",
	"models_catalogue",
);

export const modelsPolicy = readCommand(
	"models.policy",
	"policy",
	"Read the organization model policy",
	"models_policy",
);

export const modelsZdrPreview = readCommand(
	"models.zdrPreview",
	"zdrPreview",
	"Preview which enabled models a zero-data-retention-only policy would disable",
	"models_zdr_preview",
);

export const modelsLogos = readCommand("models.logos", "logos", "Read model maker logos as data URIs", "models_logos");

export const modelsNotice = readCommand(
	"models.notice",
	"notice",
	"Read the member-facing model funding notice",
	"models_notice",
);

export const modelsRequests = readCommand(
	"models.requests",
	"requests",
	"List agent-raised model access requests (Owner or Admin only)",
	"models_requests",
);

export const modelsBudgetRequests = readCommand(
	"models.budgetRequests",
	"budgetRequests",
	"List pending big-job budget approval requests (Owner or Admin only)",
	"models_budget_requests",
);

const ownKeyGapsInputSchema = z.object({
	provider: z
		.enum(["anthropic", "openai", "xai", "google-vertex", "openrouter"])
		.optional()
		.describe("Model key provider to evaluate"),
});

export const modelsOwnKeyGaps: ElnoraCommand<z.infer<typeof ownKeyGapsInputSchema>> = {
	name: "models.ownKeyGaps",
	group: "models",
	description: "Preview what an organization-owned model key cannot satisfy under current model policy",
	inputSchema: ownKeyGapsInputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		mcpScopes: ["models:read"],
		mcpGroup: { tool: "elnora_models", action: "ownKeyGaps" },
		apiRoute: { method: "GET", path: "/model-settings/own-key-gaps" },
	},

	async execute(input, ctx) {
		return ctx.client.get("models_own_key_gaps", { queryParams: { provider: input.provider } });
	},

	formatOutput: formatUnknown,
};

const changesInputSchema = z.object({
	limit: z.number().int().min(1).max(50).default(20).describe("Maximum change events to return"),
});

export const modelsChanges: ElnoraCommand<z.infer<typeof changesInputSchema>> = {
	name: "models.changes",
	group: "models",
	description: "List recent model policy and secrets change events",
	inputSchema: changesInputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		mcpScopes: ["models:read"],
		mcpGroup: { tool: "elnora_models", action: "changes" },
		apiRoute: { method: "GET", path: "/model-settings/changes" },
	},

	async execute(input, ctx) {
		return ctx.client.get("models_changes", { queryParams: { limit: input.limit } });
	},

	formatOutput: formatUnknown,
};

const createBudgetRequestInputSchema = z.object({
	taskId: z.string().uuid().describe("Task ID whose big-job plan needs approval"),
	planId: z.string().min(1).max(128).describe("Budget plan hex ID from the task's big-job plan"),
});

export const modelsCreateBudgetRequest: ElnoraCommand<z.infer<typeof createBudgetRequestInputSchema>> = {
	name: "models.createBudgetRequest",
	group: "models",
	description: "Ask an Owner or Admin to approve a task's big-job budget plan",
	inputSchema: createBudgetRequestInputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["usage:write"],
		mcpGroup: { tool: "elnora_models", action: "createBudgetRequest" },
		apiRoute: { method: "POST", path: "/model-settings/budget-requests" },
	},

	async execute(input, ctx) {
		return ctx.client.post("models_budget_requests", {
			taskId: input.taskId,
			planId: input.planId,
		});
	},

	formatOutput: formatUnknown,
};

export function registerModelCommands(): ElnoraCommand[] {
	return [
		modelsCatalogue,
		modelsPolicy,
		modelsZdrPreview,
		modelsOwnKeyGaps,
		modelsLogos,
		modelsNotice,
		modelsChanges,
		modelsRequests,
		modelsBudgetRequests,
		modelsCreateBudgetRequest,
	];
}
