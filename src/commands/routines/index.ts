import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import type { OutputFormat } from "../../lib/output.js";

function formatUnknown(output: unknown, format: OutputFormat): string {
	if (format === "compact") return (output as { id?: string })?.id ?? JSON.stringify(output);
	return JSON.stringify(output, null, 2);
}

/** The hosted MCP server says the same sentence; "Save routine" is the button in the web app. */
const WAITS_FOR_OWNER = "It waits until its owner clicks Save routine in Elnora under Settings > Routines.";

const paginationSchema = {
	page: z.number().int().min(1).default(1).describe("Page number"),
	pageSize: z.number().int().min(1).max(100).default(25).describe("Results per page"),
};

const listInputSchema = z.object(paginationSchema);

export const routinesList: ElnoraCommand<z.infer<typeof listInputSchema>> = {
	name: "routines.list",
	group: "routines",
	description: "List your routines in the active organization",
	inputSchema: listInputSchema,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, mcpScopes: ["routines:read"] },

	async execute(input, ctx) {
		return ctx.client.get("routines", { queryParams: { page: input.page, pageSize: input.pageSize } });
	},

	formatOutput: formatUnknown,
};

const routineIdInputSchema = z.object({
	routineId: z.string().uuid().describe("Routine ID"),
});

type RoutineIdInput = z.infer<typeof routineIdInputSchema>;

export const routinesGet: ElnoraCommand<RoutineIdInput> = {
	name: "routines.get",
	group: "routines",
	description: "Get one routine, including its schedule and latest run state",
	inputSchema: routineIdInputSchema,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, mcpScopes: ["routines:read"] },

	async execute(input, ctx) {
		return ctx.client.get("routine", { pathParams: { id: input.routineId } });
	},

	formatOutput: formatUnknown,
};

const createInputSchema = z.object({
	name: z.string().min(1).max(120).describe("Routine name"),
	instructions: z.string().min(1).max(4000).describe("Instructions each run should follow"),
	triggerKind: z.string().max(20).optional().describe("Trigger kind, such as time or command"),
	cronExpression: z.string().max(100).optional().describe("Five-field cron expression for a time routine"),
	timezone: z.string().max(64).optional().describe("IANA timezone for the schedule"),
	commandName: z.string().max(64).optional().describe("Command name for a command routine"),
	commandHint: z.string().max(100).optional().describe("Short hint shown for a command routine"),
});

export const routinesCreate: ElnoraCommand<z.infer<typeof createInputSchema>> = {
	name: "routines.create",
	group: "routines",
	description: `Create a routine that runs unattended on a schedule or command. ${WAITS_FOR_OWNER}`,
	stdinField: "instructions",
	inputSchema: createInputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["routines:write"] },

	async execute(input, ctx) {
		return ctx.client.post("routines", {
			name: input.name,
			instructions: input.instructions,
			triggerKind: input.triggerKind,
			cronExpression: input.cronExpression,
			timezone: input.timezone,
			commandName: input.commandName,
			commandHint: input.commandHint,
		});
	},

	formatOutput: formatUnknown,
};

const updateInputSchema = z.object({
	routineId: z.string().uuid().describe("Routine ID"),
	name: z.string().min(1).max(120).optional().describe("New routine name"),
	instructions: z.string().min(1).max(4000).optional().describe("New run instructions"),
	cronExpression: z.string().max(100).optional().describe("New five-field cron expression"),
	timezone: z.string().max(64).optional().describe("New IANA timezone"),
	status: z.string().optional().describe("Routine status, such as active or paused"),
});

export const routinesUpdate: ElnoraCommand<z.infer<typeof updateInputSchema>> = {
	name: "routines.update",
	group: "routines",
	description: `Change a routine. An edit of its name, instructions or schedule does not apply at once. ${WAITS_FOR_OWNER} Pausing and resuming work at once.`,
	stdinField: "instructions",
	inputSchema: updateInputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["routines:read", "routines:write"] },

	async execute(input, ctx) {
		const { routineId, ...fields } = input;
		if (Object.values(fields).every((value) => value === undefined)) {
			throw new ValidationError("At least one routine field must be provided.");
		}
		return ctx.client.patch("routine", fields, { pathParams: { id: routineId } });
	},

	formatOutput: formatUnknown,
};

export const routinesDelete: ElnoraCommand<RoutineIdInput> = {
	name: "routines.delete",
	group: "routines",
	description: "Delete a routine while keeping its past runs",
	inputSchema: routineIdInputSchema,
	outputSchema: z.any(),
	annotations: { destructiveHint: true, mcpScopes: ["routines:write"] },

	async execute(input, ctx) {
		return ctx.client.del("routine", { pathParams: { id: input.routineId } });
	},

	formatOutput: formatUnknown,
};

export const routinesRunNow: ElnoraCommand<RoutineIdInput> = {
	name: "routines.runNow",
	group: "routines",
	description: "Start a routine run immediately",
	inputSchema: routineIdInputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["routines:write"] },

	async execute(input, ctx) {
		return ctx.client.post("routine_run_now", undefined, { pathParams: { id: input.routineId } });
	},

	formatOutput: formatUnknown,
};

const versionsInputSchema = z.object({
	routineId: z.string().uuid().describe("Routine ID"),
	version: z.coerce.number().int().min(1).optional().describe("Version number (latest when omitted)"),
});

export const routinesVersions: ElnoraCommand<z.infer<typeof versionsInputSchema>> = {
	name: "routines.versions",
	group: "routines",
	description: "Read a routine version and its checks",
	inputSchema: versionsInputSchema,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, mcpScopes: ["routines:read"] },

	async execute(input, ctx) {
		return ctx.client.get("routine_versions", {
			pathParams: { id: input.routineId },
			queryParams: { version: input.version },
		});
	},

	formatOutput: formatUnknown,
};

const orgListInputSchema = z.object(paginationSchema);

export const routinesOrgList: ElnoraCommand<z.infer<typeof orgListInputSchema>> = {
	name: "routines.orgList",
	group: "routines",
	description: "List every routine in the active organization (Owner or Admin only)",
	inputSchema: orgListInputSchema,
	outputSchema: z.any(),
	annotations: { readOnlyHint: true, mcpScopes: ["routines:read"] },

	async execute(input, ctx) {
		return ctx.client.get("routines_org", { queryParams: { page: input.page, pageSize: input.pageSize } });
	},

	formatOutput: formatUnknown,
};

const orgSetEnabledInputSchema = z.object({
	enabled: z.boolean().describe("Enable organization routines. Pass --enabled or --no-enabled."),
});

export const routinesOrgSetEnabled: ElnoraCommand<z.infer<typeof orgSetEnabledInputSchema>> = {
	name: "routines.orgSetEnabled",
	group: "routines",
	description: "Enable or disable every routine in the active organization (Owner or Admin only)",
	inputSchema: orgSetEnabledInputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["routines:write"] },

	async execute(input, ctx) {
		return ctx.client.put("routines_org", { enabled: input.enabled });
	},

	formatOutput: formatUnknown,
};

export const routinesTakeOver: ElnoraCommand<RoutineIdInput> = {
	name: "routines.takeOver",
	group: "routines",
	description: "Take over a routine whose owner left the organization (Owner or Admin only)",
	inputSchema: routineIdInputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["routines:read", "routines:write"] },

	async execute(input, ctx) {
		return ctx.client.post("routine_take_over", undefined, { pathParams: { id: input.routineId } });
	},

	formatOutput: formatUnknown,
};

export function registerRoutineCommands(): ElnoraCommand[] {
	return [
		routinesList,
		routinesGet,
		routinesCreate,
		routinesUpdate,
		routinesDelete,
		routinesRunNow,
		routinesVersions,
		routinesOrgList,
		routinesOrgSetEnabled,
		routinesTakeOver,
	];
}
