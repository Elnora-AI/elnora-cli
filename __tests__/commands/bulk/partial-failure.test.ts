import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { bulkFilesArchive } from "../../../src/commands/bulk/file-actions.js";
import { bulkFilesUpload } from "../../../src/commands/bulk/files-upload.js";
import { filesUpload } from "../../../src/commands/files/upload.js";
import { filesUploadBatch } from "../../../src/commands/files/upload-batch.js";
import { filesUploadContent } from "../../../src/commands/files/upload-content.js";
import type { CommandContext } from "../../../src/core/command.js";
import { AuthError, getExitCode, ServerError } from "../../../src/lib/errors.js";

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

describe("an upload whose last step fails names the file and version", () => {
	const dir = mkdtempSync(join(tmpdir(), "elnora-confirm-"));
	const path = join(dir, "plate.csv");
	writeFileSync(path, "a,b");
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	test.each([
		["files upload", () => filesUpload.execute({ filePath: path }, failing())],
		[
			"files upload-content",
			() =>
				filesUploadContent.execute(filesUploadContent.inputSchema.parse({ fileName: "a.md", content: "x" }), failing()),
		],
		[
			"files upload-batch",
			() => filesUploadBatch.execute(filesUploadBatch.inputSchema.parse({ filePaths: path }), failing()),
		],
		[
			"bulk files-upload",
			() => bulkFilesUpload.execute(bulkFilesUpload.inputSchema.parse({ filePaths: path }), failing()),
		],
	])("%s", async (_name, upload) => {
		const result = await upload().catch((err: Error) => ({ error: err.message, exitCode: getExitCode(err) }));
		const text = JSON.stringify(result);
		expect(text).toContain(`Try files confirm-upload ${FILE_1} ${FILE_2}.`);
		expect(text).toContain('"exitCode":6');
	});

	function failing(): CommandContext {
		const post = vi.fn(async (endpoint: string) => {
			if (endpoint === "file_upload_confirm") throw new ServerError("HTTP 503");
			return { fileId: FILE_1, versionId: FILE_2, uploadUrl: "https://bucket.s3.amazonaws.com/up" };
		});
		return context({ post, putPresignedBytes: vi.fn() });
	}
});
