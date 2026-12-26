import { writeFileSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import type { CommandContext, ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import type { OutputFormat } from "../../lib/output.js";

function formatUnknown(output: unknown, format: OutputFormat): string {
	if (format === "compact") return (output as { id?: string })?.id ?? JSON.stringify(output);
	return JSON.stringify(output, null, 2);
}

function parseQueryJson(value: string): Record<string, unknown> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		throw new ValidationError("queryJson must be valid JSON.");
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new ValidationError("queryJson must be a JSON object.");
	}
	return parsed as Record<string, unknown>;
}

function csvFileName(contentDisposition: string | null): string | undefined {
	const match = contentDisposition?.match(/filename\*?=(?:UTF-8''|")?([^";\r\n"]+)/i);
	if (!match) return undefined;
	const raw = match[1].replace(/"$/, "");
	try {
		return basename(decodeURIComponent(raw));
	} catch {
		return basename(raw);
	}
}

async function fetchCsv(
	ctx: CommandContext,
	endpoint: string,
	queryParams: Record<string, string | number | boolean | undefined>,
	outputFile?: string,
): Promise<Record<string, unknown>> {
	const maxInlineMcpBytes = 2 * 1024 * 1024;
	const { bytes, contentType, contentDisposition, exceededLimit, sizeBytes } = await ctx.client.getBytes(endpoint, {
		queryParams,
		maxBytes: ctx.mode === "mcp" ? maxInlineMcpBytes : undefined,
	});
	const fileName = csvFileName(contentDisposition);
	if (exceededLimit || (ctx.mode === "mcp" && bytes.byteLength > maxInlineMcpBytes)) {
		return {
			fileName,
			contentType,
			sizeBytes: sizeBytes ?? bytes.byteLength,
			truncated: true,
			hint: "CSV exceeds 2 MB inline MCP cap; narrow the date range or save via CLI with --output-file.",
		};
	}
	if (outputFile && ctx.mode === "cli") {
		writeFileSync(outputFile, bytes);
		return { savedTo: outputFile, fileName, contentType, sizeBytes: bytes.byteLength };
	}
	return {
		fileName,
		contentType,
		sizeBytes: bytes.byteLength,
		encoding: "utf8",
		content: bytes.toString("utf8"),
	};
}

const usageRead = (action: string, path: string, extra?: Partial<NonNullable<ElnoraCommand["annotations"]>>) => ({
	readOnlyHint: true,
	mcpScopes: ["usage:read"] as const,
	mcpGroup: { tool: "elnora_credits_usage", action },
	apiRoute: { method: "GET" as const, path },
	...extra,
});
const usageWrite = (
	action: string,
	method: "POST" | "PUT" | "DELETE",
	path: string,
	extra?: Partial<NonNullable<ElnoraCommand["annotations"]>>,
) => ({
	mcpScopes: ["usage:write"] as const,
	mcpGroup: { tool: "elnora_credits_usage", action },
	apiRoute: { method, path },
	...extra,
});
const USAGE_CSV_MAX_CHARS = 8 * 1024 * 1024;

const windowShape = {
	from: z.string().optional().describe("UTC window start (inclusive, ISO date or date-time)"),
	to: z.string().optional().describe("UTC window end (exclusive, ISO date or date-time)"),
};

const usageFiltersShape = {
	...windowShape,
	range: z.string().optional().describe("Preset window (e.g. today, last_7_days, last_30_days, this_month)"),
	granularity: z.string().optional().describe("Time bucket granularity (auto, hour, day, week, month, none)"),
	by: z.string().optional().describe("Primary grouping dimension (model, service, member, category, task, etc.)"),
	groupBy: z.string().optional().describe("Alias for --by (dimension to group usage by)"),
	metric: z.string().optional().describe("Ranking metric (credits_used, calls, input_tokens, output_tokens, etc.)"),
	model: z.string().optional().describe("Model or service name filter"),
	provider: z.string().optional().describe("Provider filter"),
	category: z.string().optional().describe("Usage category filter"),
	userId: z.coerce.number().int().positive().optional().describe("Member user ID filter"),
};

type UsageFiltersInput = z.infer<z.ZodObject<typeof usageFiltersShape>>;

function usageFilterParams(input: UsageFiltersInput): Record<string, string | number | boolean | undefined> {
	return {
		range: input.range,
		from: input.from,
		to: input.to,
		granularity: input.granularity,
		by: input.by ?? input.groupBy,
		metric: input.metric,
		model: input.model,
		provider: input.provider,
		category: input.category,
		member: input.userId,
	};
}

const summaryInputSchema = z.object({
	...windowShape,
	granularity: z.string().optional().describe("Time bucket granularity"),
	groupBy: z.string().optional().describe("Dimension to group usage by"),
});

export const usageSummary: ElnoraCommand<z.infer<typeof summaryInputSchema>> = {
	name: "usage.summary",
	group: "usage",
	description: "Summarize organization credit usage by group and time bucket",
	inputSchema: summaryInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("summary", "/usage/summary"),

	async execute(input, ctx) {
		return ctx.client.get("usage_summary", {
			queryParams: { from: input.from, to: input.to, granularity: input.granularity, groupBy: input.groupBy },
		});
	},

	formatOutput: formatUnknown,
};

const eventsInputSchema = z.object({
	...windowShape,
	cursor: z.string().optional().describe("Opaque cursor for the next page"),
	limit: z.coerce.number().int().min(1).max(200).optional().describe("Maximum rows to return"),
});

export const usageEvents: ElnoraCommand<z.infer<typeof eventsInputSchema>> = {
	name: "usage.events",
	group: "usage",
	description: "List raw organization usage events, newest first",
	inputSchema: eventsInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("events", "/usage/events"),

	async execute(input, ctx) {
		return ctx.client.get("usage_events", {
			queryParams: { from: input.from, to: input.to, cursor: input.cursor, limit: input.limit },
		});
	},

	formatOutput: formatUnknown,
};

const eventsCsvInputSchema = z.object({
	...windowShape,
	outputFile: z.string().optional().describe("Local path to save the CSV"),
});

export const usageEventsCsv: ElnoraCommand<z.infer<typeof eventsCsvInputSchema>> = {
	name: "usage.eventsCsv",
	group: "usage",
	description: "Export raw organization usage events as CSV",
	inputSchema: eventsCsvInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("eventsCsv", "/usage/events.csv", { maxOutputChars: USAGE_CSV_MAX_CHARS }),

	async execute(input, ctx) {
		return fetchCsv(ctx, "usage_events_csv", { from: input.from, to: input.to }, input.outputFile);
	},

	formatOutput: formatUnknown,
};

const queryInputSchema = z.object(usageFiltersShape);

export const usageQuery: ElnoraCommand<z.infer<typeof queryInputSchema>> = {
	name: "usage.query",
	group: "usage",
	description: "Query grouped organization usage totals, series, and breakdowns",
	inputSchema: queryInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("query", "/usage/query"),

	async execute(input, ctx) {
		return ctx.client.get("usage_query", { queryParams: usageFilterParams(input) });
	},

	formatOutput: formatUnknown,
};

const queryCsvInputSchema = z.object({
	...usageFiltersShape,
	outputFile: z.string().optional().describe("Local path to save the CSV"),
});

export const usageQueryCsv: ElnoraCommand<z.infer<typeof queryCsvInputSchema>> = {
	name: "usage.queryCsv",
	group: "usage",
	description: "Export the grouped organization usage breakdown as CSV",
	inputSchema: queryCsvInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("queryCsv", "/usage/query.csv", { maxOutputChars: USAGE_CSV_MAX_CHARS }),

	async execute(input, ctx) {
		return fetchCsv(ctx, "usage_query_csv", usageFilterParams(input), input.outputFile);
	},

	formatOutput: formatUnknown,
};

const activityInputSchema = z.object({
	...usageFiltersShape,
	cursor: z.string().optional().describe("Opaque cursor for the next page"),
	limit: z.coerce.number().int().min(1).max(200).optional().describe("Maximum rows to return"),
});

export const usageActivity: ElnoraCommand<z.infer<typeof activityInputSchema>> = {
	name: "usage.activity",
	group: "usage",
	description: "List filtered organization usage activity rows, newest first",
	inputSchema: activityInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("activity", "/usage/activity"),

	async execute(input, ctx) {
		return ctx.client.get("usage_activity", {
			queryParams: { ...usageFilterParams(input), cursor: input.cursor, limit: input.limit },
		});
	},

	formatOutput: formatUnknown,
};

const activityCsvInputSchema = z.object({
	...usageFiltersShape,
	outputFile: z.string().optional().describe("Local path to save the CSV"),
});

export const usageActivityCsv: ElnoraCommand<z.infer<typeof activityCsvInputSchema>> = {
	name: "usage.activityCsv",
	group: "usage",
	description: "Export filtered organization usage activity rows as CSV",
	inputSchema: activityCsvInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("activityCsv", "/usage/activity.csv", { maxOutputChars: USAGE_CSV_MAX_CHARS }),

	async execute(input, ctx) {
		return fetchCsv(ctx, "usage_activity_csv", usageFilterParams(input), input.outputFile);
	},

	formatOutput: formatUnknown,
};

const rowInputSchema = z.object({
	rowId: z.string().uuid().describe("Usage activity row ID"),
});

type RowInput = z.infer<typeof rowInputSchema>;

export const usageActivityRow: ElnoraCommand<RowInput> = {
	name: "usage.activityRow",
	group: "usage",
	description: "Read one organization usage activity row in detail",
	inputSchema: rowInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("activityRow", "/usage/activity/{id}"),

	async execute(input, ctx) {
		return ctx.client.get("usage_activity_row", { pathParams: { id: input.rowId } });
	},

	formatOutput: formatUnknown,
};

export const usageMeQuery: ElnoraCommand<z.infer<typeof queryInputSchema>> = {
	name: "usage.meQuery",
	group: "usage",
	description: "Query grouped usage totals and breakdowns for the current caller",
	inputSchema: queryInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("myQuery", "/usage/me/query"),

	async execute(input, ctx) {
		return ctx.client.get("usage_me_query", { queryParams: usageFilterParams(input) });
	},

	formatOutput: formatUnknown,
};

export const usageMeQueryCsv: ElnoraCommand<z.infer<typeof queryCsvInputSchema>> = {
	name: "usage.meQueryCsv",
	group: "usage",
	description: "Export the current caller's grouped usage breakdown as CSV",
	inputSchema: queryCsvInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("myQueryCsv", "/usage/me/query.csv", { maxOutputChars: USAGE_CSV_MAX_CHARS }),

	async execute(input, ctx) {
		return fetchCsv(ctx, "usage_me_query_csv", usageFilterParams(input), input.outputFile);
	},

	formatOutput: formatUnknown,
};

export const usageMeActivity: ElnoraCommand<z.infer<typeof activityInputSchema>> = {
	name: "usage.meActivity",
	group: "usage",
	description: "List filtered usage activity rows for the current caller, newest first",
	inputSchema: activityInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("myActivity", "/usage/me/activity"),

	async execute(input, ctx) {
		return ctx.client.get("usage_me_activity", {
			queryParams: { ...usageFilterParams(input), cursor: input.cursor, limit: input.limit },
		});
	},

	formatOutput: formatUnknown,
};

export const usageMeActivityCsv: ElnoraCommand<z.infer<typeof activityCsvInputSchema>> = {
	name: "usage.meActivityCsv",
	group: "usage",
	description: "Export the current caller's filtered usage activity rows as CSV",
	inputSchema: activityCsvInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("myActivityCsv", "/usage/me/activity.csv", { maxOutputChars: USAGE_CSV_MAX_CHARS }),

	async execute(input, ctx) {
		return fetchCsv(ctx, "usage_me_activity_csv", usageFilterParams(input), input.outputFile);
	},

	formatOutput: formatUnknown,
};

export const usageMeActivityRow: ElnoraCommand<RowInput> = {
	name: "usage.meActivityRow",
	group: "usage",
	description: "Read one usage activity row belonging to the current caller",
	inputSchema: rowInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("myActivityRow", "/usage/me/activity/{id}"),

	async execute(input, ctx) {
		return ctx.client.get("usage_me_activity_row", { pathParams: { id: input.rowId } });
	},

	formatOutput: formatUnknown,
};

const emptyInputSchema = z.object({});

export const usageMoney: ElnoraCommand<z.infer<typeof emptyInputSchema>> = {
	name: "usage.money",
	group: "usage",
	description: "Read the organization credit money story: loaded, used, left, expired, and pace",
	inputSchema: emptyInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("money", "/usage/money"),

	async execute(_input, ctx) {
		return ctx.client.get("usage_money");
	},

	formatOutput: formatUnknown,
};

export const usageViews: ElnoraCommand<z.infer<typeof emptyInputSchema>> = {
	name: "usage.views",
	group: "usage",
	description: "List personal and shared saved usage views",
	inputSchema: emptyInputSchema,
	outputSchema: z.any(),
	annotations: usageRead("views", "/usage/views"),

	async execute(_input, ctx) {
		return ctx.client.get("usage_views");
	},

	formatOutput: formatUnknown,
};

const createViewInputSchema = z.object({
	name: z.string().min(1).describe("Saved view name"),
	queryJson: z.string().optional().describe("JSON object containing the usage query to save"),
	shared: z.boolean().optional().describe("Share the view with the organization"),
	position: z.coerce.number().int().optional().describe("Pinned display position"),
});

export const usageCreateView: ElnoraCommand<z.infer<typeof createViewInputSchema>> = {
	name: "usage.createView",
	group: "usage",
	description: "Save a usage view, personally or shared with the organization",
	inputSchema: createViewInputSchema,
	outputSchema: z.any(),
	annotations: usageWrite("createView", "POST", "/usage/views", { sensitiveParams: ["queryJson"] }),

	async execute(input, ctx) {
		return ctx.client.post("usage_views", {
			name: input.name,
			...(input.queryJson !== undefined ? { query: parseQueryJson(input.queryJson) } : {}),
			...(input.shared !== undefined ? { shared: input.shared } : {}),
			...(input.position !== undefined ? { position: input.position } : {}),
		});
	},

	formatOutput: formatUnknown,
};

const updateViewInputSchema = z.object({
	viewId: z.string().uuid().describe("Saved usage view ID"),
	name: z.string().min(1).optional().describe("New saved view name"),
	queryJson: z.string().optional().describe("Replacement JSON object containing the usage query"),
	shared: z.boolean().optional().describe("Whether the view is shared with the organization"),
	position: z.coerce.number().int().optional().describe("New pinned display position"),
});

export const usageUpdateView: ElnoraCommand<z.infer<typeof updateViewInputSchema>> = {
	name: "usage.updateView",
	group: "usage",
	description: "Update a saved usage view's name, query, sharing, or position",
	inputSchema: updateViewInputSchema,
	outputSchema: z.any(),
	annotations: usageWrite("updateView", "PUT", "/usage/views/{id}", { sensitiveParams: ["queryJson"] }),

	async execute(input, ctx) {
		const body: Record<string, unknown> = {};
		if (input.name !== undefined) body.name = input.name;
		if (input.queryJson !== undefined) body.query = parseQueryJson(input.queryJson);
		if (input.shared !== undefined) body.shared = input.shared;
		if (input.position !== undefined) body.position = input.position;
		if (Object.keys(body).length === 0) {
			throw new ValidationError("At least one usage view field must be provided.");
		}
		return ctx.client.put("usage_view", body, { pathParams: { id: input.viewId } });
	},

	formatOutput: formatUnknown,
};

const deleteViewInputSchema = z.object({
	viewId: z.string().uuid().describe("Saved usage view ID"),
});

export const usageDeleteView: ElnoraCommand<z.infer<typeof deleteViewInputSchema>> = {
	name: "usage.deleteView",
	group: "usage",
	description: "Delete a saved usage view",
	inputSchema: deleteViewInputSchema,
	outputSchema: z.any(),
	annotations: usageWrite("deleteView", "DELETE", "/usage/views/{id}", { destructiveHint: true }),

	async execute(input, ctx) {
		return ctx.client.del("usage_view", { pathParams: { id: input.viewId } });
	},

	formatOutput: formatUnknown,
};

export function registerUsageCommands(): ElnoraCommand[] {
	return [
		usageSummary,
		usageEvents,
		usageEventsCsv,
		usageQuery,
		usageQueryCsv,
		usageActivity,
		usageActivityCsv,
		usageActivityRow,
		usageMeQuery,
		usageMeQueryCsv,
		usageMeActivity,
		usageMeActivityCsv,
		usageMeActivityRow,
		usageMoney,
		usageViews,
		usageCreateView,
		usageUpdateView,
		usageDeleteView,
	];
}
