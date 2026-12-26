import { describe, expect, test, vi } from "vitest";
import { accountAcceptTerms } from "../../../src/commands/account/accept-terms.js";
import { accountAgreements } from "../../../src/commands/account/agreements.js";
import { accountGet } from "../../../src/commands/account/get.js";
import { registerAccountCommands } from "../../../src/commands/account/index.js";
import { accountUpdate } from "../../../src/commands/account/update.js";
import type { CommandContext } from "../../../src/core/command.js";
import { ValidationError } from "../../../src/lib/errors.js";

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
// account.get
// ---------------------------------------------------------------------------

describe("account.get", () => {
	test("has correct name and group", () => {
		expect(accountGet.name).toBe("account.get");
		expect(accountGet.group).toBe("account");
	});

	test("has readOnlyHint annotation", () => {
		expect(accountGet.annotations?.readOnlyHint).toBe(true);
	});

	test("accepts string userId (not UUID-validated)", () => {
		expect(accountGet.inputSchema.parse({ userId: "123" })).toEqual({ userId: "123" });
		expect(accountGet.inputSchema.parse({ userId: "abc" })).toEqual({ userId: "abc" });
	});

	test("calls GET account_user", async () => {
		const ctx = mockContext({ getResult: { id: "123", firstName: "Test" } });
		const result = await accountGet.execute({ userId: "123" }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("account_user", {
			pathParams: { id: "123" },
		});
		expect(result).toEqual({ id: "123", firstName: "Test" });
	});
});

// ---------------------------------------------------------------------------
// account.update
// ---------------------------------------------------------------------------

describe("account.update", () => {
	test("has correct name and group", () => {
		expect(accountUpdate.name).toBe("account.update");
		expect(accountUpdate.group).toBe("account");
	});

	test("throws ValidationError when no fields provided", async () => {
		const ctx = mockContext();
		await expect(accountUpdate.execute({ userId: "123" }, ctx)).rejects.toThrow(ValidationError);
		await expect(accountUpdate.execute({ userId: "123" }, ctx)).rejects.toThrow("--first-name or --last-name");
	});

	test("calls PUT account_user with firstName (backend is PUT-only, not PATCH)", async () => {
		const ctx = mockContext({ putResult: {} });
		await accountUpdate.execute({ userId: "123", firstName: "Jane" }, ctx);
		expect(ctx.client.put).toHaveBeenCalledWith(
			"account_user",
			{ firstName: "Jane" },
			{
				pathParams: { id: "123" },
			},
		);
		expect(ctx.client.patch).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// account.agreements
// ---------------------------------------------------------------------------

describe("account.agreements", () => {
	test("has correct name and group", () => {
		expect(accountAgreements.name).toBe("account.agreements");
		expect(accountAgreements.group).toBe("account");
	});

	test("has readOnlyHint annotation", () => {
		expect(accountAgreements.annotations?.readOnlyHint).toBe(true);
	});

	test("calls GET user_agreements", async () => {
		const ctx = mockContext({ getResult: [] });
		await accountAgreements.execute({}, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("user_agreements");
	});
});

// ---------------------------------------------------------------------------
// account.acceptTerms
// ---------------------------------------------------------------------------

describe("account.acceptTerms", () => {
	test("has correct name and group", () => {
		expect(accountAcceptTerms.name).toBe("account.acceptTerms");
		expect(accountAcceptTerms.group).toBe("account");
	});

	test("calls POST user_agreement", async () => {
		const ctx = mockContext({ postResult: {} });
		await accountAcceptTerms.execute({ documentVersionId: "v1" }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith("user_agreement", { documentVersionId: "v1" });
	});
});

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

describe("registerAccountCommands", () => {
	test("returns 4 API-callable commands (excludes admin-only and interactive-only routes)", () => {
		expect(registerAccountCommands()).toHaveLength(4);
	});
});
