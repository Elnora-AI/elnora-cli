import { describe, expect, test, vi } from "vitest";
import { foldersCopy, foldersTree, foldersUpload } from "../../../src/commands/folders/parity.js";
import type { CommandContext } from "../../../src/core/command.js";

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
