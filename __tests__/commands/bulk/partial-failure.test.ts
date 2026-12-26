import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { bulkFilesArchive } from "../../../src/commands/bulk/file-actions.js";
import { filesUploadBatch } from "../../../src/commands/files/upload-batch.js";
import type { CommandContext } from "../../../src/core/command.js";
import { AuthError } from "../../../src/lib/errors.js";

const FILE_1 = "11111111-1111-4111-8111-111111111111";
const FILE_2 = "22222222-2222-4222-8222-222222222222";

function context(client: Record<string, unknown>): CommandContext {
	return {
		client: client as unknown as CommandContext["client"],
		profileName: "default",
		mode: "cli",
		output: { format: "json", compact: false },
	};
}

describe("a failed row names the exit code of its error", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "elnora-bulk-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	test("in a bulk command", async () => {
		const del = vi.fn().mockRejectedValueOnce(new AuthError("bad key")).mockRejectedValueOnce(new Error("broken"));
		const input = bulkFilesArchive.inputSchema.parse({ ids: `${FILE_1},${FILE_2}`, concurrency: 1 });
		const summary = await bulkFilesArchive.execute(input, context({ del }));
		expect(summary).toMatchObject({
			failedCount: 2,
			results: [
				{ item: FILE_1, success: false, error: "bad key", exitCode: 3 },
				{ item: FILE_2, success: false, error: "broken", exitCode: 1 },
			],
		});
	});

	test("in files upload-batch", async () => {
		const good = join(dir, "good.txt");
		const bad = join(dir, "bad.txt");
		writeFileSync(good, "good");
		writeFileSync(bad, "bad");
		const post = vi.fn(async (_endpoint: string, body?: { fileName?: string }) => {
			if (body?.fileName === "bad.txt") throw new AuthError("bad key");
			return { fileId: FILE_1, versionId: FILE_2, uploadUrl: "https://bucket.s3.amazonaws.com/up" };
		});
		const input = filesUploadBatch.inputSchema.parse({ filePaths: `${good},${bad}` });
		const rows = await filesUploadBatch.execute(input, context({ post, putPresignedBytes: vi.fn() }));
		expect(rows).toMatchObject([
			{ fileName: "good.txt", success: true },
			{ fileName: "bad.txt", success: false, error: "bad key", exitCode: 3 },
		]);
		expect((rows as object[])[0]).not.toHaveProperty("exitCode");
	});
});
