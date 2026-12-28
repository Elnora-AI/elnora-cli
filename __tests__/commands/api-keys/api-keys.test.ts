import { describe, expect, test, vi } from "vitest";
import { keysGetPolicy } from "../../../src/commands/api-keys/get-policy.js";
import { registerApiKeyCommands } from "../../../src/commands/api-keys/index.js";
import { keysList } from "../../../src/commands/api-keys/list.js";
import type { CommandContext } from "../../../src/core/command.js";

function mockContext(overrides?: {
	getResult?: unknown;
	postResult?: unknown;
	putResult?: unknown;
	delResult?: unknown;
}): CommandContext {
	return {
		client: {
			get: vi.fn().mockResolvedValue(overrides?.getResult ?? {}),
			post: vi.fn().mockResolvedValue(overrides?.postResult ?? {}),
			put: vi.fn().mockResolvedValue(overrides?.putResult ?? {}),
			del: vi.fn().mockResolvedValue(overrides?.delResult ?? undefined),
		} as unknown as CommandContext["client"],
		profileName: "default",
		mode: "cli",
		output: { format: "json", compact: false },
	};
}

// ---------------------------------------------------------------------------
// api-keys.list
// ---------------------------------------------------------------------------

describe("api-keys.list", () => {
	test("has correct name and group", () => {
		expect(keysList.name).toBe("api-keys.list");
		expect(keysList.group).toBe("api-keys");
	});

	test("has readOnlyHint annotation", () => {
		expect(keysList.annotations?.readOnlyHint).toBe(true);
	});

	test("calls GET api_keys", async () => {
		const ctx = mockContext({ getResult: [] });
		await keysList.execute({}, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("api_keys");
	});
});

// ---------------------------------------------------------------------------
// api-keys.getPolicy
// ---------------------------------------------------------------------------

describe("api-keys.getPolicy", () => {
	test("has correct name and group", () => {
		expect(keysGetPolicy.name).toBe("api-keys.getPolicy");
		expect(keysGetPolicy.group).toBe("api-keys");
	});

	test("has readOnlyHint annotation", () => {
		expect(keysGetPolicy.annotations?.readOnlyHint).toBe(true);
	});

	test("calls GET api_key_policy", async () => {
		const ctx = mockContext({ getResult: { policy: "all_members" } });
		await keysGetPolicy.execute({}, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("api_key_policy");
	});
});

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

describe("registerApiKeyCommands", () => {
	test("returns 2 read-only API-callable commands (mutations require an interactive session)", () => {
		expect(registerApiKeyCommands()).toHaveLength(2);
	});
});
