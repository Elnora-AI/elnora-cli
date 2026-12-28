import { describe, expect, test, vi } from "vitest";
import { MAX_BULK_ITEMS } from "../../../src/commands/bulk/_shared.js";
import { bulkFilesUnshare, registerBulkCommands } from "../../../src/commands/bulk/index.js";
import type { CommandContext } from "../../../src/core/command.js";
import { ValidationError } from "../../../src/lib/errors.js";

const FILE_1 = "11111111-1111-4111-8111-111111111111";
const FILE_2 = "22222222-2222-4222-8222-222222222222";
const ACE_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACE_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function mockContext(delImpl?: ReturnType<typeof vi.fn>): CommandContext {
	return {
		client: {
			del: delImpl ?? vi.fn().mockResolvedValue(undefined),
		} as unknown as CommandContext["client"],
		profileName: "default",
		mode: "cli",
		output: { format: "json", compact: false },
	};
}

describe("bulk.filesUnshare", () => {
	test("is registered in bulk commands with files:write scope", () => {
		const names = registerBulkCommands().map((c) => c.name);
		expect(names).toContain("bulk.filesUnshare");
		expect(bulkFilesUnshare.annotations?.mcpScopes).toEqual(["files:write"]);
		expect(bulkFilesUnshare.annotations?.destructiveHint).toBe(true);
	});

	test("revokes comma-separated fileId:aceId pairs via DELETE file_share_ace", async () => {
		const ctx = mockContext();
		const summary = await bulkFilesUnshare.execute(
			{ pairs: `${FILE_1}:${ACE_1},${FILE_2}:${ACE_2}`, concurrency: 2, dryRun: false },
			ctx,
		);
		expect(ctx.client.del).toHaveBeenCalledTimes(2);
		expect(ctx.client.del).toHaveBeenCalledWith("file_share_ace", { pathParams: { id: FILE_1, aceId: ACE_1 } });
		expect(ctx.client.del).toHaveBeenCalledWith("file_share_ace", { pathParams: { id: FILE_2, aceId: ACE_2 } });
		expect(summary).toMatchObject({
			action: "bulk.filesUnshare",
			total: 2,
			succeededCount: 2,
			failedCount: 0,
		});
	});

	test("accepts JSON array of {fileId, aceId} pairs", async () => {
		const ctx = mockContext();
		const pairs = JSON.stringify([{ fileId: FILE_1, aceId: ACE_1 }]);
		const summary = await bulkFilesUnshare.execute({ pairs, concurrency: 5, dryRun: false }, ctx);
		expect(ctx.client.del).toHaveBeenCalledWith("file_share_ace", { pathParams: { id: FILE_1, aceId: ACE_1 } });
		expect(summary).toMatchObject({ total: 1, succeededCount: 1, failedCount: 0 });
	});

	test("reports partial failures without aborting remaining pairs", async () => {
		const del = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("share not found"));
		const ctx = mockContext(del);
		const summary = await bulkFilesUnshare.execute(
			{ pairs: `${FILE_1}:${ACE_1},${FILE_2}:${ACE_2}`, concurrency: 1, dryRun: false },
			ctx,
		);
		expect(summary).toMatchObject({ total: 2, succeededCount: 1, failedCount: 1 });
		expect(summary.results[1]).toMatchObject({ item: `${FILE_2}:${ACE_2}`, success: false, error: "share not found" });
	});

	test("rejects batches exceeding MAX_BULK_ITEMS (50)", async () => {
		const ctx = mockContext();
		const tooMany = Array.from({ length: MAX_BULK_ITEMS + 1 }, () => `${FILE_1}:${ACE_1}`).join(",");
		await expect(bulkFilesUnshare.execute({ pairs: tooMany, concurrency: 5, dryRun: false }, ctx)).rejects.toThrow(
			ValidationError,
		);
	});

	test("rejects malformed pairs and invalid UUIDs", async () => {
		const ctx = mockContext();
		await expect(bulkFilesUnshare.execute({ pairs: "not-a-pair", concurrency: 5, dryRun: false }, ctx)).rejects.toThrow(
			ValidationError,
		);
		await expect(
			bulkFilesUnshare.execute({ pairs: `not-a-uuid:${ACE_1}`, concurrency: 5, dryRun: false }, ctx),
		).rejects.toThrow(ValidationError);
	});
});
