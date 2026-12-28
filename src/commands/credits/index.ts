import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatIdOrJson } from "../../lib/output.js";

const emptyInputSchema = z.object({});

type EmptyInput = z.infer<typeof emptyInputSchema>;

function creditsReadCommand(name: string, description: string, endpoint: string): ElnoraCommand<EmptyInput> {
	return {
		name,
		group: "credits",
		description,
		inputSchema: emptyInputSchema,
		annotations: { readOnlyHint: true, mcpScopes: ["usage:read"] },

		async execute(_input, ctx) {
			return ctx.client.get(endpoint);
		},

		formatOutput: formatIdOrJson,
	};
}

export const creditsBalance = creditsReadCommand(
	"credits.balance",
	"Read the active organization's current credit balance",
	"credits_balance",
);

export const creditsNotice = creditsReadCommand(
	"credits.notice",
	"Read the active credit warning for the current caller",
	"credits_notice",
);

export const creditsTopUpOptions = creditsReadCommand(
	"credits.topUpOptions",
	"Read whether credit top-ups are enabled and their amount bounds",
	"credits_top_up_options",
);

export const creditsBillingDetails = creditsReadCommand(
	"credits.billingDetails",
	"Read the active organization's billing details",
	"credits_billing_details",
);

export const creditsAutoTopUp = creditsReadCommand(
	"credits.autoTopUp",
	"Read the active organization's automatic top-up settings",
	"credits_auto_top_up",
);

const ordersInputSchema = z.object({
	limit: z.number().int().min(1).max(100).default(25).describe("Maximum orders to return"),
});

export const creditsOrders: ElnoraCommand<z.infer<typeof ordersInputSchema>> = {
	name: "credits.orders",
	group: "credits",
	description: "List recent credit purchase orders, newest first",
	inputSchema: ordersInputSchema,
	annotations: { readOnlyHint: true, mcpScopes: ["usage:read"] },

	async execute(input, ctx) {
		return ctx.client.get("credits_orders", { queryParams: { limit: input.limit } });
	},

	formatOutput: formatIdOrJson,
};

export function registerCreditCommands(): ElnoraCommand[] {
	return [creditsBalance, creditsNotice, creditsOrders, creditsTopUpOptions, creditsBillingDetails, creditsAutoTopUp];
}
