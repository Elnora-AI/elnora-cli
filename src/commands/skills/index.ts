import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { formatIdOrJson } from "../../lib/output.js";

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
	annotations: { readOnlyHint: true, mcpScopes: ["skills:read"] },

	async execute(input, ctx) {
		return ctx.client.get("skills", { queryParams: { scope: input.scope } });
	},

	formatOutput: formatIdOrJson,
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
	annotations: { readOnlyHint: true, mcpScopes: ["skills:read"] },

	async execute(input, ctx) {
		return ctx.client.get("skill", { pathParams: { scope: input.scope, slug: input.slug } });
	},

	formatOutput: formatIdOrJson,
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
	annotations: { mcpScopes: ["skills:read", "skills:write"] },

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

	formatOutput: formatIdOrJson,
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
	annotations: { mcpScopes: ["skills:write"] },

	async execute(input, ctx) {
		return ctx.client.post(
			"skill_restore",
			{ version: input.version, note: input.note },
			{ pathParams: { scope: input.scope, slug: input.slug } },
		);
	},

	formatOutput: formatIdOrJson,
};

const publishInputSchema = z.object({
	slug: slugSchema,
});

export const skillsPublish: ElnoraCommand<z.infer<typeof publishInputSchema>> = {
	name: "skills.publish",
	group: "skills",
	description: "Publish one of your skills or workflows to the active organization",
	inputSchema: publishInputSchema,
	annotations: { mcpScopes: ["skills:write"] },

	async execute(input, ctx) {
		return ctx.client.post("skill_publish", undefined, { pathParams: { slug: input.slug } });
	},

	formatOutput: formatIdOrJson,
};

export const skillsDelete: ElnoraCommand<SkillInput> = {
	name: "skills.delete",
	group: "skills",
	description: "Delete a saved skill or workflow",
	inputSchema: skillInputSchema,
	annotations: { destructiveHint: true, mcpScopes: ["skills:write"] },

	async execute(input, ctx) {
		return ctx.client.del("skill", { pathParams: { scope: input.scope, slug: input.slug } });
	},

	formatOutput: formatIdOrJson,
};

const emptyInputSchema = z.object({});

export const skillsMembers: ElnoraCommand<z.infer<typeof emptyInputSchema>> = {
	name: "skills.members",
	group: "skills",
	description: "List each organization member's own skills and workflows (Owner or Admin only)",
	inputSchema: emptyInputSchema,
	annotations: { readOnlyHint: true, mcpScopes: ["skills:read"] },

	async execute(_input, ctx) {
		return ctx.client.get("skills_members");
	},

	formatOutput: formatIdOrJson,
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
	annotations: { readOnlyHint: true, mcpScopes: ["skills:read"] },

	async execute(input, ctx) {
		return ctx.client.get("skill_member", {
			pathParams: { userId: String(input.userId), slug: input.slug },
		});
	},

	formatOutput: formatIdOrJson,
};

export const skillsMemberPublish: ElnoraCommand<MemberSkillInput> = {
	name: "skills.memberPublish",
	group: "skills",
	description: "Publish a member's own skill or workflow to the organization (Owner or Admin only)",
	inputSchema: memberSkillInputSchema,
	annotations: { mcpScopes: ["skills:write"] },

	async execute(input, ctx) {
		return ctx.client.post("skill_member_publish", undefined, {
			pathParams: { userId: String(input.userId), slug: input.slug },
		});
	},

	formatOutput: formatIdOrJson,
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
