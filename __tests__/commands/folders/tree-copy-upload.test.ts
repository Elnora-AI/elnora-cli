import { afterEach, describe, expect, test, vi } from "vitest";
import { buildProgram } from "../../../src/adapters/cli.js";
import { foldersCopy } from "../../../src/commands/folders/copy.js";
import { foldersTree } from "../../../src/commands/folders/tree.js";
import { foldersUpload, foldersUploadBatch } from "../../../src/commands/folders/upload.js";
import { tasksRenderedUpload } from "../../../src/commands/tasks/rendered.js";
import { buildRegistry } from "../../../src/core/build-registry.js";
import type { CommandContext } from "../../../src/core/command.js";
import { captureOutput, fakePlatform } from "../fake-platform.js";

const FOLDER_ID = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const OTHER_FOLDER_ID = "b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";
const TASK_ID = "11111111-2222-4333-8444-555555555555";

function mockContext(getResult: unknown = {}): CommandContext {
	return {
		client: {
			get: vi.fn().mockResolvedValue(getResult),
			post: vi.fn().mockResolvedValue({}),
		} as unknown as CommandContext["client"],
		profileName: "default",
		mode: "cli",
		output: { format: "json", compact: false },
	};
}

describe("folder commands take the same field names as the hosted server", () => {
	test("tree starts from rootFolderId", async () => {
		const ctx = mockContext([]);
		await foldersTree.execute(foldersTree.inputSchema.parse({ rootFolderId: FOLDER_ID }), ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("folder", { pathParams: { id: FOLDER_ID } });
		expect(ctx.client.get).toHaveBeenCalledWith("folder_children", { pathParams: { id: FOLDER_ID } });
		expect(ctx.client.get).not.toHaveBeenCalledWith("folder_roots");
	});

	test("copy takes destinationFolderId", async () => {
		const ctx = mockContext();
		await foldersCopy.execute(
			foldersCopy.inputSchema.parse({ folderId: FOLDER_ID, destinationFolderId: OTHER_FOLDER_ID }),
			ctx,
		);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"folder_copy",
			{ destinationFolderId: OTHER_FOLDER_ID },
			{ pathParams: { id: FOLDER_ID } },
		);
	});

	test("upload takes taskId", async () => {
		const ctx = mockContext();
		await foldersUpload.execute(
			foldersUpload.inputSchema.parse({
				folderId: FOLDER_ID,
				fileName: "notes.md",
				fileSizeBytes: 12,
				contentType: "text/markdown",
				taskId: TASK_ID,
			}),
			ctx,
		);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"folder_upload",
			{ fileName: "notes.md", fileSizeBytes: 12, contentType: "text/markdown", taskId: TASK_ID },
			{ pathParams: { id: FOLDER_ID } },
		);
	});
});

describe("a command that starts an upload returns an address that works, and the type it is signed for", () => {
	const uploadUrl = "https://bucket.s3.amazonaws.com/new-file?X-Amz-Credential=made-up&X-Amz-Signature=0123abcd";
	const started = { fileId: "f1", versionId: "v1", uploadUrl };
	const failedItem = { status: "failed", fileName: "b.csv", error: "refused" };

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	test.each([
		[
			"folders upload",
			[FOLDER_ID, "--file-name", "notes.md", "--file-size-bytes", "12"],
			`POST /folders/${FOLDER_ID}/files/upload`,
			started,
			{ ...started, contentType: "text/markdown" },
		],
		[
			"folders upload-batch",
			[FOLDER_ID, "--items", '[{"fileName":"notes.md","fileSizeBytes":12},{"fileName":"b.csv","fileSizeBytes":12}]'],
			`POST /folders/${FOLDER_ID}/files/upload/batch`,
			{ items: [{ status: "success", data: started }, failedItem] },
			{ items: [{ status: "success", data: { ...started, contentType: "text/markdown" } }, failedItem] },
		],
		[
			"tasks rendered-upload",
			[TASK_ID, "--file-name", "notes.pdf"],
			`POST /tasks/${TASK_ID}/files/rendered`,
			started,
			{ ...started, contentType: "application/pdf" },
		],
	])("%s", async (command, args, route, answer, printed) => {
		const platform = fakePlatform({ [route]: answer });
		const output = captureOutput();
		try {
			const argv = ["node", "elnora", ...command.split(" "), ...args, "--compact"];
			await buildProgram(buildRegistry()).parseAsync(argv);
		} finally {
			output.restore();
		}
		expect(JSON.parse(output.text.out)).toEqual(printed);
		const [{ body }] = platform.requests;
		const { contentType } = ((body.items as object[] | undefined)?.[0] ?? body) as { contentType?: string };
		expect(contentType).toBe(command === "tasks rendered-upload" ? "application/pdf" : "text/markdown");
	});

	test("the descriptions name the header the storage checks", () => {
		for (const command of [foldersUpload, foldersUploadBatch, tasksRenderedUpload]) {
			expect(command.description).toContain("with the header Content-Type set to the returned contentType");
		}
	});
});
