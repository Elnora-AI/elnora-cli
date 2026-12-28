import { describe, expect, test, vi } from "vitest";
import { zodToCommanderOptions } from "../../../src/adapters/cli.js";
import { orgsBilling } from "../../../src/commands/orgs/billing.js";
import { orgsDirectory } from "../../../src/commands/orgs/directory.js";
import { orgsFiles } from "../../../src/commands/orgs/files.js";
import { orgsGet } from "../../../src/commands/orgs/get.js";
import { registerOrgCommands } from "../../../src/commands/orgs/index.js";
import { orgsInvitationInfo } from "../../../src/commands/orgs/invitation-info.js";
import { orgsInvitations } from "../../../src/commands/orgs/invitations.js";
import { orgsList } from "../../../src/commands/orgs/list.js";
import { orgsMembers } from "../../../src/commands/orgs/members.js";
import { orgsSetAutotidy } from "../../../src/commands/orgs/set-autotidy.js";
import { orgsSetDefault } from "../../../src/commands/orgs/set-default.js";
import { orgsUpdate } from "../../../src/commands/orgs/update.js";
import type { CommandContext } from "../../../src/core/command.js";

const ORG_ID = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const MEMBER_ID = "d5c4b3a2-f6e5-4b7a-9d8c-1f0e2a3b4c5d";

function mockContext(overrides?: {
	getResult?: unknown;
	postResult?: unknown;
	patchResult?: unknown;
	putResult?: unknown;
	delResult?: unknown;
}): CommandContext {
	return {
		client: {
			get: vi.fn().mockResolvedValue(overrides?.getResult ?? {}),
			post: vi.fn().mockResolvedValue(overrides?.postResult ?? {}),
			patch: vi.fn().mockResolvedValue(overrides?.patchResult ?? {}),
			put: vi.fn().mockResolvedValue(overrides?.putResult ?? {}),
			del: vi.fn().mockResolvedValue(overrides?.delResult ?? undefined),
		} as unknown as CommandContext["client"],
		profileName: "default",
		mode: "cli",
		output: { format: "json", compact: false },
	};
}

// ---------------------------------------------------------------------------
// orgs.list
// ---------------------------------------------------------------------------

describe("orgs.list", () => {
	test("has correct name and group", () => {
		expect(orgsList.name).toBe("orgs.list");
		expect(orgsList.group).toBe("orgs");
	});

	test("has readOnlyHint annotation", () => {
		expect(orgsList.annotations?.readOnlyHint).toBe(true);
	});

	test("calls GET /organizations", async () => {
		const ctx = mockContext({ getResult: [{ id: ORG_ID }] });
		const result = await orgsList.execute({}, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("organizations");
		expect(result).toEqual([{ id: ORG_ID }]);
	});
});

// ---------------------------------------------------------------------------
// orgs.get
// ---------------------------------------------------------------------------

describe("orgs.get", () => {
	test("has correct name and group", () => {
		expect(orgsGet.name).toBe("orgs.get");
		expect(orgsGet.group).toBe("orgs");
	});

	test("requires a valid UUID orgId", () => {
		expect(() => orgsGet.inputSchema.parse({})).toThrow();
		expect(() => orgsGet.inputSchema.parse({ orgId: "not-uuid" })).toThrow();
		expect(orgsGet.inputSchema.parse({ orgId: ORG_ID })).toEqual({ orgId: ORG_ID });
	});

	test("calls GET /organizations/{id}", async () => {
		const ctx = mockContext({ getResult: { id: ORG_ID, name: "Test Org" } });
		const result = await orgsGet.execute({ orgId: ORG_ID }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("organization", {
			pathParams: { id: ORG_ID },
		});
		expect(result).toEqual({ id: ORG_ID, name: "Test Org" });
	});
});

// ---------------------------------------------------------------------------
// orgs.update
// ---------------------------------------------------------------------------

describe("orgs.update", () => {
	test("has correct name and group", () => {
		expect(orgsUpdate.name).toBe("orgs.update");
		expect(orgsUpdate.group).toBe("orgs");
	});

	test("orgs update needs a name and offers no description", () => {
		expect(orgsUpdate.inputSchema.safeParse({ orgId: ORG_ID }).success).toBe(false);
		expect(orgsUpdate.inputSchema.safeParse({ orgId: ORG_ID, name: "" }).success).toBe(false);
		expect(zodToCommanderOptions(orgsUpdate.inputSchema).map((o) => o.flags)).toEqual(["<org-id>", "--name <value>"]);
	});

	test("calls PUT /organizations/{id} with fields", async () => {
		const ctx = mockContext({ putResult: { id: ORG_ID, name: "Updated" } });
		const result = await orgsUpdate.execute({ orgId: ORG_ID, name: "Updated" }, ctx);
		expect(ctx.client.put).toHaveBeenCalledWith("organization", { name: "Updated" }, { pathParams: { id: ORG_ID } });
		expect(result).toEqual({ id: ORG_ID, name: "Updated" });
	});
});

// ---------------------------------------------------------------------------
// orgs.members
// ---------------------------------------------------------------------------

describe("orgs.members", () => {
	test("has correct name and group", () => {
		expect(orgsMembers.name).toBe("orgs.members");
		expect(orgsMembers.group).toBe("orgs");
	});

	test("has readOnlyHint annotation", () => {
		expect(orgsMembers.annotations?.readOnlyHint).toBe(true);
	});

	test("calls GET /organizations/{id}/members", async () => {
		const members = [{ id: MEMBER_ID, role: "Admin" }];
		const ctx = mockContext({ getResult: members });
		const result = await orgsMembers.execute({ orgId: ORG_ID }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("organization_members", {
			pathParams: { id: ORG_ID },
		});
		expect(result).toEqual(members);
	});
});

// ---------------------------------------------------------------------------
// orgs.billing
// ---------------------------------------------------------------------------

describe("orgs.billing", () => {
	test("has correct name and group", () => {
		expect(orgsBilling.name).toBe("orgs.billing");
		expect(orgsBilling.group).toBe("orgs");
	});

	test("has readOnlyHint annotation", () => {
		expect(orgsBilling.annotations?.readOnlyHint).toBe(true);
	});

	test("calls GET /organizations/{id}/billing-status", async () => {
		const billing = { plan: "pro", status: "active" };
		const ctx = mockContext({ getResult: billing });
		const result = await orgsBilling.execute({ orgId: ORG_ID }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("organization_billing", {
			pathParams: { id: ORG_ID },
		});
		expect(result).toEqual(billing);
	});
});

// ---------------------------------------------------------------------------
// orgs.setDefault
// ---------------------------------------------------------------------------

describe("orgs.setDefault", () => {
	test("has correct name and group", () => {
		expect(orgsSetDefault.name).toBe("orgs.setDefault");
		expect(orgsSetDefault.group).toBe("orgs");
	});

	test("calls PUT /organizations/{id}/set-default", async () => {
		const ctx = mockContext({ putResult: { id: ORG_ID } });
		const result = await orgsSetDefault.execute({ orgId: ORG_ID }, ctx);
		expect(ctx.client.put).toHaveBeenCalledWith("organization_set_default", undefined, { pathParams: { id: ORG_ID } });
		expect(result).toEqual({ id: ORG_ID });
	});
});

// ---------------------------------------------------------------------------
// orgs.invitations
// ---------------------------------------------------------------------------

describe("orgs.invitations", () => {
	test("has correct name and group", () => {
		expect(orgsInvitations.name).toBe("orgs.invitations");
		expect(orgsInvitations.group).toBe("orgs");
	});

	test("has readOnlyHint annotation", () => {
		expect(orgsInvitations.annotations?.readOnlyHint).toBe(true);
	});

	test("calls GET /organizations/{orgId}/invitations", async () => {
		const ctx = mockContext({ getResult: [] });
		await orgsInvitations.execute({ orgId: ORG_ID }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("org_invitations", {
			pathParams: { orgId: ORG_ID },
		});
	});
});

// ---------------------------------------------------------------------------
// orgs.invitationInfo
// ---------------------------------------------------------------------------

describe("orgs.invitationInfo", () => {
	test("has correct name and group", () => {
		expect(orgsInvitationInfo.name).toBe("orgs.invitationInfo");
		expect(orgsInvitationInfo.group).toBe("orgs");
	});

	test("has readOnlyHint annotation", () => {
		expect(orgsInvitationInfo.annotations?.readOnlyHint).toBe(true);
	});

	test("accepts non-UUID token string", () => {
		const parsed = orgsInvitationInfo.inputSchema.parse({ token: "abc123-token-value" });
		expect(parsed.token).toBe("abc123-token-value");
	});

	test("calls GET /invitations/{token}", async () => {
		const ctx = mockContext({ getResult: { orgName: "Test Org" } });
		const result = await orgsInvitationInfo.execute({ token: "my-token" }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("invitation_info", {
			pathParams: { token: "my-token" },
		});
		expect(result).toEqual({ orgName: "Test Org" });
	});
});

// ---------------------------------------------------------------------------
// orgs.files
// ---------------------------------------------------------------------------

describe("orgs.files", () => {
	test("has correct name and group", () => {
		expect(orgsFiles.name).toBe("orgs.files");
		expect(orgsFiles.group).toBe("orgs");
	});

	test("has readOnlyHint annotation", () => {
		expect(orgsFiles.annotations?.readOnlyHint).toBe(true);
	});

	test("uses default pagination values", () => {
		const parsed = orgsFiles.inputSchema.parse({ orgId: ORG_ID });
		expect(parsed.page).toBe(1);
		expect(parsed.pageSize).toBe(25);
	});

	test("calls GET /organizations/{orgId}/files with pagination", async () => {
		const ctx = mockContext({ getResult: { items: [], total: 0 } });
		const result = await orgsFiles.execute({ orgId: ORG_ID, page: 2, pageSize: 10 }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("org_files", {
			pathParams: { orgId: ORG_ID },
			queryParams: { page: 2, pageSize: 10 },
		});
		expect(result).toEqual({ items: [], total: 0 });
	});
});

// ---------------------------------------------------------------------------
// orgs.directory (Share-modal member typeahead)
// ---------------------------------------------------------------------------

describe("orgs.directory", () => {
	test("is read-only and GETs the member directory with q", async () => {
		const ctx = mockContext({ getResult: [] });
		expect(orgsDirectory.annotations?.readOnlyHint).toBe(true);
		await orgsDirectory.execute({ orgId: ORG_ID, query: "ada" }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("org_member_directory", {
			pathParams: { orgId: ORG_ID },
			queryParams: { q: "ada" },
		});
	});

	test("requires a query of at least 2 characters", () => {
		expect(() => orgsDirectory.inputSchema.parse({ orgId: ORG_ID, query: "a" })).toThrow();
		expect(orgsDirectory.inputSchema.parse({ orgId: ORG_ID, query: "ab" })).toEqual({
			orgId: ORG_ID,
			query: "ab",
		});
	});
});

// ---------------------------------------------------------------------------
// orgs.setAutotidy
// ---------------------------------------------------------------------------

describe("orgs.setAutotidy", () => {
	test("PATCHes kb-autotidy with enabled true", async () => {
		const ctx = mockContext({ patchResult: { kbAutotidyEnabled: true } });
		await orgsSetAutotidy.execute({ orgId: ORG_ID, enabled: true }, ctx);
		expect(ctx.client.patch).toHaveBeenCalledWith(
			"org_kb_autotidy",
			{ enabled: true },
			{ pathParams: { orgId: ORG_ID } },
		);
	});

	test("PATCHes kb-autotidy with enabled false", async () => {
		const ctx = mockContext({ patchResult: { kbAutotidyEnabled: false } });
		await orgsSetAutotidy.execute({ orgId: ORG_ID, enabled: false }, ctx);
		expect(ctx.client.patch).toHaveBeenCalledWith(
			"org_kb_autotidy",
			{ enabled: false },
			{ pathParams: { orgId: ORG_ID } },
		);
	});
});

// ---------------------------------------------------------------------------
// registerOrgCommands
// ---------------------------------------------------------------------------

describe("registerOrgCommands", () => {
	test("returns 15 API-callable org commands (excludes lifecycle and membership mutations)", () => {
		const commands = registerOrgCommands();
		expect(commands).toHaveLength(15);
		const names = commands.map((c) => c.name);
		for (const excluded of [
			"orgs.invite",
			"orgs.updateRole",
			"orgs.removeMember",
			"orgs.cancelInvite",
			"orgs.resendInvite",
			"orgs.acceptInvite",
		]) {
			expect(names).not.toContain(excluded);
		}
	});

	test("all commands belong to orgs group", () => {
		const commands = registerOrgCommands();
		for (const cmd of commands) {
			expect(cmd.group).toBe("orgs");
		}
	});

	test("all command names start with orgs.", () => {
		const commands = registerOrgCommands();
		for (const cmd of commands) {
			expect(cmd.name).toMatch(/^orgs\./);
		}
	});

	test("command names are unique", () => {
		const commands = registerOrgCommands();
		const names = commands.map((c) => c.name);
		expect(new Set(names).size).toBe(names.length);
	});
});
