import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import type { OutputFormat } from "../../lib/output.js";

function formatUnknown(output: unknown, format: OutputFormat): string {
	if (format === "compact") return (output as { id?: string })?.id ?? JSON.stringify(output);
	return JSON.stringify(output, null, 2);
}

function parseJson(value: string, label: string): unknown {
	try {
		return JSON.parse(value);
	} catch {
		throw new ValidationError(`${label} must be valid JSON.`);
	}
}

function parseJsonObject(value: string, label: string): Record<string, unknown> {
	const parsed = parseJson(value, label);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new ValidationError(`${label} must be a JSON object.`);
	}
	return parsed as Record<string, unknown>;
}

function parseJsonArray(value: string, label: string): unknown[] {
	const parsed = parseJson(value, label);
	if (!Array.isArray(parsed)) {
		throw new ValidationError(`${label} must be a JSON array.`);
	}
	return parsed;
}

const scopeSchema = z.enum(["user", "org"]).describe("Skill scope: user or org");
const slugSchema = z.string().min(1).max(64).describe("Skill slug");

const listInputSchema = z.object({
	scope: scopeSchema.default("user"),
});

export const skillsList: ElnoraCommand<z.infer<typeof listInputSchema>> = {
	name: "skills.list",
	group: "skills",
	description: "List saved skills and workflows for the user or organization scope",
	inputSchema: listInputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		mcpScopes: ["skills:read"],
		mcpGroup: {
			tool: "elnora_skills",
			action: "list",
			description:
				"Manage personal and organization skills/workflows. Actions: list, get, members, memberGet (skills:read); update, restore, publish, memberPublish, delete (skills:write).",
		},
		apiRoute: { method: "GET", path: "/skills" },
	},

	async execute(input, ctx) {
		return ctx.client.get("skills", { queryParams: { scope: input.scope } });
	},

	formatOutput: formatUnknown,
};

const skillInputSchema = z.object({
	scope: scopeSchema,
	slug: slugSchema,
});

type SkillInput = z.infer<typeof skillInputSchema>;

export const skillsGet: ElnoraCommand<SkillInput> = {
	name: "skills.get",
	group: "skills",
	description: "Get one saved skill or workflow",
	inputSchema: skillInputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		mcpScopes: ["skills:read"],
		mcpGroup: { tool: "elnora_skills", action: "get" },
		apiRoute: { method: "GET", path: "/skills/{scope}/{slug}" },
	},

	async execute(input, ctx) {
		return ctx.client.get("skill", { pathParams: { scope: input.scope, slug: input.slug } });
	},

	formatOutput: formatUnknown,
};

const updateInputSchema = z.object({
	scope: scopeSchema,
	slug: slugSchema,
	name: z.string().min(1).max(64).optional().describe("New skill name"),
	description: z.string().max(250).optional().describe("New description"),
	instructions: z.string().min(1).max(20000).optional().describe("New instructions"),
	note: z.string().max(200).optional().describe("Version note for this change"),
	paramsJson: z.string().optional().describe("JSON object of replacement parameter defaults"),
	checksJson: z.string().optional().describe("JSON array of replacement workflow checks"),
});

export const skillsUpdate: ElnoraCommand<z.infer<typeof updateInputSchema>> = {
	name: "skills.update",
	group: "skills",
	description: "Update a saved skill or workflow, creating a new version when its behavior changes",
	stdinField: "instructions",
	inputSchema: updateInputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["skills:write"],
		mcpGroup: { tool: "elnora_skills", action: "update" },
		apiRoute: { method: "PATCH", path: "/skills/{scope}/{slug}" },
		sensitiveParams: ["description", "instructions", "note", "paramsJson", "checksJson"],
	},

	async execute(input, ctx) {
		const body: Record<string, unknown> = {};
		if (input.name !== undefined) body.name = input.name;
		if (input.description !== undefined) body.description = input.description;
		if (input.instructions !== undefined) body.instructions = input.instructions;
		if (input.note !== undefined) body.note = input.note;
		if (input.paramsJson !== undefined) body.params = parseJsonObject(input.paramsJson, "paramsJson");
		if (input.checksJson !== undefined) body.checks = parseJsonArray(input.checksJson, "checksJson");
		if (Object.keys(body).length === 0) {
			throw new ValidationError("At least one skill field must be provided.");
		}
		return ctx.client.patch("skill", body, { pathParams: { scope: input.scope, slug: input.slug } });
	},

	formatOutput: formatUnknown,
};

const restoreInputSchema = z.object({
	scope: scopeSchema,
	slug: slugSchema,
	version: z.coerce.number().int().min(1).describe("Version number to restore"),
	note: z.string().max(200).optional().describe("Version note for the restore"),
});

export const skillsRestore: ElnoraCommand<z.infer<typeof restoreInputSchema>> = {
	name: "skills.restore",
	group: "skills",
	description: "Restore an earlier version of a skill or workflow as the newest version",
	inputSchema: restoreInputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["skills:write"],
		mcpGroup: { tool: "elnora_skills", action: "restore" },
		apiRoute: { method: "POST", path: "/skills/{scope}/{slug}/restore" },
		sensitiveParams: ["note"],
	},

	async execute(input, ctx) {
		return ctx.client.post(
			"skill_restore",
			{ version: input.version, note: input.note },
			{ pathParams: { scope: input.scope, slug: input.slug } },
		);
	},

	formatOutput: formatUnknown,
};

const publishInputSchema = z.object({
	slug: slugSchema,
});

export const skillsPublish: ElnoraCommand<z.infer<typeof publishInputSchema>> = {
	name: "skills.publish",
	group: "skills",
	description: "Publish one of your skills or workflows to the active organization",
	inputSchema: publishInputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["skills:write"],
		mcpGroup: { tool: "elnora_skills", action: "publish" },
		apiRoute: { method: "POST", path: "/skills/user/{slug}/publish" },
	},

	async execute(input, ctx) {
		return ctx.client.post("skill_publish", undefined, { pathParams: { slug: input.slug } });
	},

	formatOutput: formatUnknown,
};

export const skillsDelete: ElnoraCommand<SkillInput> = {
	name: "skills.delete",
	group: "skills",
	description: "Delete a saved skill or workflow",
	inputSchema: skillInputSchema,
	outputSchema: z.any(),
	annotations: {
		destructiveHint: true,
		mcpScopes: ["skills:write"],
		mcpGroup: { tool: "elnora_skills", action: "delete" },
		apiRoute: { method: "DELETE", path: "/skills/{scope}/{slug}" },
	},

	async execute(input, ctx) {
		return ctx.client.del("skill", { pathParams: { scope: input.scope, slug: input.slug } });
	},

	formatOutput: formatUnknown,
};

const emptyInputSchema = z.object({});

export const skillsMembers: ElnoraCommand<z.infer<typeof emptyInputSchema>> = {
	name: "skills.members",
	group: "skills",
	description: "List each organization member's own skills and workflows (Owner or Admin only)",
	inputSchema: emptyInputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		mcpScopes: ["skills:read"],
		mcpGroup: { tool: "elnora_skills", action: "members" },
		apiRoute: { method: "GET", path: "/skills/members" },
	},

	async execute(_input, ctx) {
		return ctx.client.get("skills_members");
	},

	formatOutput: formatUnknown,
};

const memberSkillInputSchema = z.object({
	userId: z.coerce.number().int().positive().describe("Member user ID"),
	slug: slugSchema,
});

type MemberSkillInput = z.infer<typeof memberSkillInputSchema>;

export const skillsMemberGet: ElnoraCommand<MemberSkillInput> = {
	name: "skills.memberGet",
	group: "skills",
	description: "Get a member's own skill or workflow (Owner or Admin only)",
	inputSchema: memberSkillInputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		mcpScopes: ["skills:read"],
		mcpGroup: { tool: "elnora_skills", action: "memberGet" },
		apiRoute: { method: "GET", path: "/skills/members/{userId}/{slug}" },
	},

	async execute(input, ctx) {
		return ctx.client.get("skill_member", {
			pathParams: { userId: String(input.userId), slug: input.slug },
		});
	},

	formatOutput: formatUnknown,
};

export const skillsMemberPublish: ElnoraCommand<MemberSkillInput> = {
	name: "skills.memberPublish",
	group: "skills",
	description: "Publish a member's own skill or workflow to the organization (Owner or Admin only)",
	inputSchema: memberSkillInputSchema,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["skills:write"],
		mcpGroup: { tool: "elnora_skills", action: "memberPublish" },
		apiRoute: { method: "POST", path: "/skills/members/{userId}/{slug}/publish" },
	},

	async execute(input, ctx) {
		return ctx.client.post("skill_member_publish", undefined, {
			pathParams: { userId: String(input.userId), slug: input.slug },
		});
	},

	formatOutput: formatUnknown,
};

export function registerSkillCommands(): ElnoraCommand[] {
	return [
		skillsList,
		skillsGet,
		skillsUpdate,
		skillsRestore,
		skillsPublish,
		skillsDelete,
		skillsMembers,
		skillsMemberGet,
		skillsMemberPublish,
	];
}
