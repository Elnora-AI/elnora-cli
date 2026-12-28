import { createHash } from "node:crypto";
import { linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildProgram, zodToCommanderOptions } from "../../../src/adapters/cli.js";
import { bulkFilesDownload } from "../../../src/commands/bulk/files-download.js";
import { filesArchive } from "../../../src/commands/files/archive.js";
import { filesCommit } from "../../../src/commands/files/commit.js";
import { filesConfirmUpload } from "../../../src/commands/files/confirm-upload.js";
import { filesContent } from "../../../src/commands/files/content.js";
import { filesCopy } from "../../../src/commands/files/copy.js";
import { filesCreate } from "../../../src/commands/files/create.js";
import { filesCreateVersion } from "../../../src/commands/files/create-version.js";
import { filesDownload } from "../../../src/commands/files/download.js";
import { filesEdit } from "../../../src/commands/files/edit.js";
import { filesFork } from "../../../src/commands/files/fork.js";
import { filesGet } from "../../../src/commands/files/get.js";
import { registerFileCommands } from "../../../src/commands/files/index.js";
import { filesList } from "../../../src/commands/files/list.js";
import { filesMove } from "../../../src/commands/files/move.js";
import { filesOfficeText } from "../../../src/commands/files/office-text.js";
import { filesPromote } from "../../../src/commands/files/promote.js";
import { filesRestore } from "../../../src/commands/files/restore.js";
import { filesRun } from "../../../src/commands/files/run.js";
import { filesSearch, filesSearchAttachments } from "../../../src/commands/files/search.js";
import { filesSearchContent } from "../../../src/commands/files/search-content.js";
import { filesShare } from "../../../src/commands/files/share.js";
import { filesShares } from "../../../src/commands/files/shares.js";
import { filesUnshare } from "../../../src/commands/files/unshare.js";
import { filesUpdate } from "../../../src/commands/files/update.js";
import { filesUpload } from "../../../src/commands/files/upload.js";
import { filesUploadBatch } from "../../../src/commands/files/upload-batch.js";
import { filesUploadContent } from "../../../src/commands/files/upload-content.js";
import { filesVersionContent } from "../../../src/commands/files/version-content.js";
import { filesVersions } from "../../../src/commands/files/versions.js";
import { filesWorkingCopy } from "../../../src/commands/files/working-copy.js";
import type { CommandContext } from "../../../src/core/command.js";
import { CommandRegistry } from "../../../src/core/registry.js";
import { fileNameOf } from "../../../src/lib/client.js";
import { ValidationError } from "../../../src/lib/errors.js";
import { captureOutput, fakePlatform } from "../fake-platform.js";

const FILE_ID = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const VERSION_ID = "b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";
const FOLDER_ID = "c3d4e5f6-a7b8-4c9d-8e0f-2a3b4c5d6e7f";
const ACE_ID = "e5f6a7b8-c9d0-4e1f-9a2b-3c4d5e6f7a8b";
/** What the platform answers instead of the content: a signed link to the storage host. */
const LINK = "https://bucket.s3.amazonaws.com/stored-file?X-Amz-Credential=made-up&X-Amz-Signature=0123abcd";

function mockContext(overrides?: {
	getResult?: unknown;
	getHeaders?: Headers;
	getBytesResult?: { bytes: Buffer; contentType: string; contentDisposition: string | null };
	linkedBytes?: Buffer;
	postResult?: unknown;
	patchResult?: unknown;
	putResult?: unknown;
	delResult?: unknown;
}): CommandContext {
	return {
		client: {
			get: vi.fn().mockResolvedValue(overrides?.getResult ?? {}),
			getWithHeaders: vi
				.fn()
				.mockResolvedValue({ data: overrides?.getResult ?? [], headers: overrides?.getHeaders ?? new Headers() }),
			getBytes: vi.fn().mockResolvedValue(
				overrides?.getBytesResult ?? {
					bytes: Buffer.from("binary content"),
					contentType: "text/plain",
					contentDisposition: 'attachment; filename="test.txt"',
				},
			),
			getPresignedBytes: vi.fn().mockResolvedValue({
				bytes: overrides?.linkedBytes ?? Buffer.from("linked content"),
				contentType: "application/octet-stream",
				contentDisposition: "attachment",
			}),
			post: vi.fn().mockResolvedValue(overrides?.postResult ?? {}),
			patch: vi.fn().mockResolvedValue(overrides?.patchResult ?? {}),
			put: vi.fn().mockResolvedValue(overrides?.putResult ?? {}),
			del: vi.fn().mockResolvedValue(overrides?.delResult ?? undefined),
		} as unknown as CommandContext["client"],
		profileName: "default",
		mode: "cli",
		output: { format: "json", compact: false, explicit: true },
	};
}

// ---------------------------------------------------------------------------
// files.list
// ---------------------------------------------------------------------------

describe("files.list", () => {
	test("has correct name and group", () => {
		expect(filesList.name).toBe("files.list");
		expect(filesList.group).toBe("files");
	});

	test("has readOnlyHint annotation", () => {
		expect(filesList.annotations?.readOnlyHint).toBe(true);
	});

	test("defaults to page 1, pageSize 50 and validates folderId", () => {
		expect(filesList.inputSchema.parse({})).toMatchObject({ page: 1, pageSize: 50 });
		expect(() => filesList.inputSchema.parse({ folderId: "not-uuid" })).toThrow();
	});

	test("forwards q, folderId, and pagination to GET /folders/files with headers", async () => {
		const headers = new Headers({ "x-total-count": "12", "x-truncated": "false" });
		const ctx = mockContext({ getResult: [{ id: FILE_ID }], getHeaders: headers });
		const res = await filesList.execute({ q: "sample", folderId: FOLDER_ID, page: 1, pageSize: 50 }, ctx);
		expect(ctx.client.getWithHeaders).toHaveBeenCalledWith("folders_files", {
			queryParams: { q: "sample", folderId: FOLDER_ID, page: 1, pageSize: 50 },
		});
		expect(res).toMatchObject({ totalCount: 12, truncated: false, page: 1, pageSize: 50 });
	});

	test("the last page of a list the platform cut off has a hint, not a total", async () => {
		const headers = new Headers({ "x-total-count": "3", "x-truncated": "true" });
		const list = (pageSize: number) =>
			filesList.execute({ page: 1, pageSize }, mockContext({ getResult: [{ id: FILE_ID }], getHeaders: headers }));
		expect(await list(2)).toMatchObject({ totalCount: 3, truncated: true });
		const last = await list(50);
		expect(last).toMatchObject({ truncated: true, hint: expect.stringContaining("not all files") });
		expect(last).not.toHaveProperty("totalCount");
	});
});

// ---------------------------------------------------------------------------
// files.get
// ---------------------------------------------------------------------------

describe("files.get", () => {
	test("has correct name and group", () => {
		expect(filesGet.name).toBe("files.get");
		expect(filesGet.group).toBe("files");
	});

	test("requires a valid UUID fileId", () => {
		expect(() => filesGet.inputSchema.parse({})).toThrow();
		expect(() => filesGet.inputSchema.parse({ fileId: "not-uuid" })).toThrow();
		expect(filesGet.inputSchema.parse({ fileId: FILE_ID })).toEqual({ fileId: FILE_ID });
	});

	test("calls GET /files/{id}", async () => {
		const ctx = mockContext({ getResult: { id: FILE_ID, name: "test.txt" } });
		const result = await filesGet.execute({ fileId: FILE_ID }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("file", {
			pathParams: { id: FILE_ID },
		});
		expect(result).toEqual({ id: FILE_ID, name: "test.txt" });
	});
});

// ---------------------------------------------------------------------------
// files.content
// ---------------------------------------------------------------------------

describe("files.content", () => {
	test("has correct name and group", () => {
		expect(filesContent.name).toBe("files.content");
		expect(filesContent.group).toBe("files");
	});

	test("calls GET /files/{id}/content and follows the link", async () => {
		const ctx = mockContext({
			getResult: { downloadUrl: LINK, versionId: VERSION_ID },
			linkedBytes: Buffer.from("file content here"),
		});
		const result = await filesContent.execute({ fileId: FILE_ID }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("file_content", {
			pathParams: { id: FILE_ID },
		});
		expect(ctx.client.getPresignedBytes).toHaveBeenCalledWith(LINK, { maxBytes: undefined });
		expect(result).toMatchObject({
			fileId: FILE_ID,
			versionId: VERSION_ID,
			encoding: "utf8",
			content: "file content here",
		});
	});

	test("uses an answer that is the content itself", async () => {
		const ctx = mockContext({ getResult: "file content here" });
		expect(await filesContent.execute({ fileId: FILE_ID }, ctx)).toMatchObject({ content: "file content here" });
		expect(ctx.client.getPresignedBytes).not.toHaveBeenCalled();
	});

	test("in the MCP server it returns the content and writes nothing to stdout", async () => {
		const ctx = mockContext({ getResult: { downloadUrl: LINK, versionId: VERSION_ID } });
		const output = captureOutput();
		try {
			const mcp: CommandContext = { ...ctx, mode: "mcp", output: { format: "json", compact: true } };
			expect(await filesContent.execute({ fileId: FILE_ID }, mcp)).toMatchObject({ content: "linked content" });
		} finally {
			output.restore();
		}
		expect(output.text.out).toBe("");
	});

	test("over the MCP cap it returns sizes and a hint", async () => {
		const ctx = mockContext({ getResult: { downloadUrl: LINK, versionId: VERSION_ID } });
		vi.mocked(ctx.client.getPresignedBytes).mockResolvedValue({
			bytes: Buffer.alloc(0),
			contentType: "text/plain",
			contentDisposition: null,
			headers: new Headers(),
			exceededLimit: true,
			sizeBytes: 5_000_000,
		});
		const result = await filesContent.execute({ fileId: FILE_ID }, { ...ctx, mode: "mcp" });
		expect(ctx.client.getPresignedBytes).toHaveBeenCalledWith(LINK, { maxBytes: 2 * 1024 * 1024 });
		expect(result).toMatchObject({ truncated: true, sizeBytes: 5_000_000 });
		expect(result).not.toHaveProperty("content");
		expect(JSON.stringify(result)).not.toContain("amazonaws.com");
	});

	test("formatOutput returns raw string", () => {
		expect(filesContent.formatOutput("raw text", "json")).toBe("raw text");
	});
});

// ---------------------------------------------------------------------------
// files.create
// ---------------------------------------------------------------------------

describe("files.create", () => {
	test("has correct name and group", () => {
		expect(filesCreate.name).toBe("files.create");
		expect(filesCreate.group).toBe("files");
	});

	test("requires name and defaults type to document", () => {
		expect(() => filesCreate.inputSchema.parse({})).toThrow();
		expect(filesCreate.inputSchema.parse({ name: "f.txt" })).toEqual({
			name: "f.txt",
			type: "document",
		});
		expect(filesCreate.inputSchema.parse({ name: "f.txt", type: "protocol" })).toEqual({
			name: "f.txt",
			type: "protocol",
		});
	});

	test("calls POST /files with fileType, auto-detected contentType, and optional metadata", async () => {
		const ctx = mockContext({ postResult: { id: FILE_ID } });
		const result = await filesCreate.execute(
			{
				name: "f.txt",
				type: "document",
				folder: FOLDER_ID,
				description: "Sample notes",
				content: "hello",
				tags: "assay,v1",
			},
			ctx,
		);
		expect(ctx.client.post).toHaveBeenCalledWith("files", {
			name: "f.txt",
			fileType: "document",
			contentType: "text/plain",
			folderId: FOLDER_ID,
			description: "Sample notes",
			content: "hello",
			tags: ["assay", "v1"],
		});
		expect(result).toEqual({ id: FILE_ID });
	});

	test("rejects blocked hazard extensions", async () => {
		const ctx = mockContext();
		await expect(filesCreate.execute({ name: "payload.exe", type: "upload" }, ctx)).rejects.toThrow(ValidationError);
	});
});

// ---------------------------------------------------------------------------
// files.upload (three-stage)
// ---------------------------------------------------------------------------

describe("files.upload", () => {
	test("has correct name and group", () => {
		expect(filesUpload.name).toBe("files.upload");
		expect(filesUpload.group).toBe("files");
	});

	test("filePath is required; folderId and taskId are optional", () => {
		expect(() => filesUpload.inputSchema.parse({})).toThrow();
		expect(filesUpload.inputSchema.parse({ filePath: "/tmp/file.txt" })).toMatchObject({
			filePath: "/tmp/file.txt",
		});
		expect(filesUpload.inputSchema.parse({ folderId: FOLDER_ID, filePath: "/tmp/file.txt" })).toMatchObject({
			folderId: FOLDER_ID,
			filePath: "/tmp/file.txt",
		});
	});

	test("uploads a file that has hard links", async () => {
		const dir = mkdtempSync(join(tmpdir(), "elnora-upload-"));
		try {
			const filePath = join(dir, "plate.csv");
			writeFileSync(filePath, "a,b");
			linkSync(filePath, join(dir, "copy.csv"));
			const ctx = mockContext({
				postResult: { fileId: FILE_ID, versionId: VERSION_ID, uploadUrl: "https://bucket.s3.amazonaws.com/up" },
			});
			Object.assign(ctx.client, { putPresignedBytes: vi.fn() });
			expect(await filesUpload.execute({ filePath }, ctx)).toMatchObject({ fileId: FILE_ID, sizeBytes: 3 });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

// ---------------------------------------------------------------------------
// files.uploadBatch
// ---------------------------------------------------------------------------

describe("files.uploadBatch", () => {
	test("has correct name and group", () => {
		expect(filesUploadBatch.name).toBe("files.uploadBatch");
		expect(filesUploadBatch.group).toBe("files");
	});

	test("filePaths is required; folderId is optional", () => {
		expect(() => filesUploadBatch.inputSchema.parse({})).toThrow();
		expect(filesUploadBatch.inputSchema.parse({ filePaths: "/tmp/a.txt" })).toMatchObject({
			filePaths: "/tmp/a.txt",
		});
		expect(
			filesUploadBatch.inputSchema.parse({ folderId: FOLDER_ID, filePaths: "/tmp/a.txt,/tmp/b.txt" }),
		).toMatchObject({
			folderId: FOLDER_ID,
			filePaths: "/tmp/a.txt,/tmp/b.txt",
		});
	});
});

// ---------------------------------------------------------------------------
// files.uploadContent and the file name searches
// ---------------------------------------------------------------------------

describe("files.uploadContent", () => {
	async function upload(content: string) {
		const ctx = mockContext({
			postResult: { fileId: FILE_ID, versionId: VERSION_ID, uploadUrl: "https://bucket.s3.amazonaws.com/up" },
		});
		const put = vi.fn();
		Object.assign(ctx.client, { putPresignedBytes: put });
		const input = filesUploadContent.inputSchema.parse({ fileName: "a.pdf", content, encoding: "base64" });
		await filesUploadContent.execute(input, ctx);
		return String(put.mock.calls[0][1]);
	}

	test.each([
		["plain", "JVBERi0xLjQ="],
		["with line breaks", "JVBE\n  Ri0x\r\nLjQ=\n"],
		["as a data: address", "data:application/pdf;base64,JVBERi0xLjQ="],
	])("stores base64 %s", async (_name, content) => {
		expect(await upload(content)).toBe("%PDF-1.4");
	});

	test.each(["This is not base64, it is text!", "hello world this is my protocol", "JVBERi0xL"])(
		"refuses %s",
		async (content) => {
			await expect(upload(content)).rejects.toThrow("not valid base64");
		},
	);
});

test("both file name searches take at most the 50 results the platform gives", () => {
	for (const command of [filesSearch, filesSearchAttachments]) {
		expect([50, 51].map((limit) => command.inputSchema.safeParse({ limit }).success)).toEqual([true, false]);
	}
});

// ---------------------------------------------------------------------------
// files.confirmUpload
// ---------------------------------------------------------------------------

describe("files.confirmUpload", () => {
	test("has correct name and group", () => {
		expect(filesConfirmUpload.name).toBe("files.confirmUpload");
		expect(filesConfirmUpload.group).toBe("files");
	});

	test("calls POST /files/{id}/upload/confirm with ?versionId=", async () => {
		const ctx = mockContext({ postResult: { confirmed: true } });
		const result = await filesConfirmUpload.execute({ fileId: FILE_ID, versionId: VERSION_ID }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith("file_upload_confirm", undefined, {
			pathParams: { id: FILE_ID },
			queryParams: { versionId: VERSION_ID },
		});
		expect(result).toEqual({ confirmed: true });
	});
});

// ---------------------------------------------------------------------------
// files.download
// ---------------------------------------------------------------------------

describe("files.download", () => {
	test("has correct name and group", () => {
		expect(filesDownload.name).toBe("files.download");
		expect(filesDownload.group).toBe("files");
	});

	test("has readOnlyHint annotation", () => {
		expect(filesDownload.annotations?.readOnlyHint).toBe(true);
	});

	test("calls binary-safe getBytes on GET /files/{id}/download", async () => {
		const ctx = mockContext();
		const result = await filesDownload.execute({ fileId: FILE_ID, encoding: "auto" }, ctx);
		expect(ctx.client.getBytes).toHaveBeenCalledWith("file_download", {
			pathParams: { id: FILE_ID },
		});
		expect(result).toMatchObject({
			fileId: FILE_ID,
			fileName: "test.txt",
			encoding: "utf8",
			content: "binary content",
			sizeBytes: 14,
		});
	});

	test("encodes binary bytes with NUL bytes as base64 without corruption", async () => {
		const raw = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
		const ctx = mockContext({
			getBytesResult: {
				bytes: raw,
				contentType: "image/png",
				contentDisposition: 'attachment; filename="plot.png"',
			},
		});
		const result = await filesDownload.execute({ fileId: FILE_ID, encoding: "auto" }, ctx);
		expect(result).toMatchObject({
			fileName: "plot.png",
			encoding: "base64",
			content: raw.toString("base64"),
			sizeBytes: raw.byteLength,
		});
	});
});

describe("the file name of a download", () => {
	// The first header is what ASP.NET sends for "β-actin 10µM.csv".
	test.each([
		[`attachment; filename="_-actin 10_M.csv"; filename*=UTF-8''%CE%B2-actin%2010%C2%B5M.csv`, "β-actin 10µM.csv"],
		[`attachment; filename="a;b.csv"; filename*=UTF-8''a%3Bb.csv`, "a;b.csv"],
		['attachment; filename="a;b.csv"', "a;b.csv"],
		['attachment; filename="say \\"hi\\".txt"', 'say "hi".txt'],
		['attachment; filename="50%.csv"', "50%.csv"],
		["attachment; filename=plain.txt; size=3", "plain.txt"],
		[`attachment; filename*=UTF-8''%E0%A4%A; filename="fallback.txt"`, "fallback.txt"],
		["attachment", undefined],
		[null, undefined],
	])("%s", (header, name) => {
		expect(fileNameOf(header)).toBe(name);
	});

	test("bulk files-download saves two Greek names under their own names", async () => {
		const outDir = mkdtempSync(join(tmpdir(), "elnora-names-"));
		try {
			const names = ["α.txt", "β.txt"];
			const getBytes = vi.fn(async () => {
				const name = names.shift() ?? "";
				const contentDisposition = `attachment; filename="_.txt"; filename*=UTF-8''${encodeURIComponent(name)}`;
				return { bytes: Buffer.from(name), contentType: "text/plain", contentDisposition };
			});
			const input = bulkFilesDownload.inputSchema.parse({
				fileIds: `${FILE_ID},22222222-2222-4222-8222-222222222222`,
				outDir,
				concurrency: 1,
			});
			const ctx = mockContext({});
			await bulkFilesDownload.execute(input, { ...ctx, client: { ...ctx.client, getBytes } as never });
			expect(readdirSync(outDir).sort()).toEqual(["α.txt", "β.txt"]);
		} finally {
			rmSync(outDir, { recursive: true, force: true });
		}
	});

	test("bulk files-download cuts a name that is too long for Linux, also with the file id behind it", async () => {
		const outDir = mkdtempSync(join(tmpdir(), "elnora-names-"));
		try {
			const contentDisposition = `attachment; filename*=UTF-8''${encodeURIComponent(`${"中".repeat(96)}.docx`)}`;
			const getBytes = vi.fn().mockResolvedValue({ bytes: Buffer.from("x"), contentType: "x/y", contentDisposition });
			const second = "22222222-2222-4222-8222-222222222222";
			const input = bulkFilesDownload.inputSchema.parse({ fileIds: `${FILE_ID},${second}`, outDir, concurrency: 1 });
			const ctx = mockContext({});
			await bulkFilesDownload.execute(input, { ...ctx, client: { ...ctx.client, getBytes } as never });
			expect(readdirSync(outDir).sort()).toEqual([`${"中".repeat(71)}-${second}.docx`, `${"中".repeat(83)}.docx`]);
		} finally {
			rmSync(outDir, { recursive: true, force: true });
		}
	});

	test("download gives the real file name, not the one with underscores", async () => {
		const contentDisposition = `attachment; filename="_-actin.csv"; filename*=UTF-8''%CE%B2-actin.csv`;
		const ctx = mockContext({
			getBytesResult: { bytes: Buffer.from("a"), contentType: "text/csv", contentDisposition },
		});
		const input = filesDownload.inputSchema.parse({ fileId: FILE_ID });
		expect(await filesDownload.execute(input, { ...ctx, mode: "mcp" })).toMatchObject({ fileName: "β-actin.csv" });
	});
});

// ---------------------------------------------------------------------------
// File bytes on the command line
// ---------------------------------------------------------------------------

describe("file bytes on the command line", () => {
	const exitCodeBefore = process.exitCode;
	const allBytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));

	beforeEach(() => {
		process.exitCode = undefined;
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		process.exitCode = exitCodeBefore;
	});

	/** Run `elnora <args>`. `bytes` is stdout exactly as a pipe or a redirected file gets it. */
	async function run(args: string[], options: { terminal?: boolean } = {}) {
		const registry = new CommandRegistry();
		for (const command of registerFileCommands()) registry.register(command);
		const output = captureOutput(options.terminal);
		try {
			await buildProgram(registry).parseAsync(["node", "elnora", ...args]);
			const { calls } = vi.mocked(process.stdout.write).mock;
			const bytes = Buffer.concat(calls.map(([chunk]) => Buffer.from(chunk as Uint8Array)));
			return { bytes, err: output.text.err, exitCode: process.exitCode };
		} finally {
			output.restore();
		}
	}

	const serveDownload = (bytes: Buffer, name: string, type: string) =>
		fakePlatform({
			[`GET /files/${FILE_ID}/download`]: new Response(new Uint8Array(bytes), {
				headers: { "content-type": type, "content-disposition": `attachment; filename="${name}"` },
			}),
		});

	test("a piped download writes the exact bytes", async () => {
		serveDownload(allBytes, "raw.bin", "application/octet-stream");
		const { bytes, exitCode } = await run(["files", "download", FILE_ID]);
		expect(bytes.equals(allBytes)).toBe(true);
		expect(exitCode).toBeUndefined();
	});

	test("a piped text download gets no extra newline", async () => {
		serveDownload(Buffer.from("# Protocol"), "protocol.md", "text/markdown");
		expect((await run(["files", "download", FILE_ID])).bytes.toString()).toBe("# Protocol");
	});

	test.each("--json --compact --output=json --encoding=utf8".split(" "))(
		"a piped download with %s keeps the JSON wrapper",
		async (flag) => {
			serveDownload(Buffer.from("# Protocol"), "protocol.md", "text/markdown");
			const { bytes } = await run(["files", "download", FILE_ID, flag]);
			expect(JSON.parse(bytes.toString())).toMatchObject({
				fileId: FILE_ID,
				fileName: "protocol.md",
				encoding: "utf8",
				content: "# Protocol",
			});
		},
	);

	test.each(["--compact", "--fields=content,sha256", "--json"])(
		"a file that holds a password comes out as it is, so that it matches its sha256 (%s)",
		async (flag) => {
			const text = "password: example-1\n";
			serveDownload(Buffer.from(text), "notes.txt", "text/plain");
			const { bytes } = await run(["files", "download", FILE_ID, flag]);
			expect(JSON.parse(bytes.toString())).toMatchObject({
				content: text,
				sha256: createHash("sha256").update(text).digest("hex"),
			});
		},
	);

	test.each(["content", "version-content"])("files %s --compact does not change the text either", async (command) => {
		const args = command === "content" ? [FILE_ID] : [FILE_ID, VERSION_ID];
		const route = command === "content" ? "content" : `versions/${VERSION_ID}/content`;
		fakePlatform({
			[`GET /files/${FILE_ID}/${route}`]: { downloadUrl: "https://bucket.s3.amazonaws.com/stored-file" },
			"GET /stored-file": new Response("password: example-1\n"),
		});
		const { bytes } = await run(["files", command, ...args, "--compact"]);
		expect(JSON.parse(bytes.toString()).content).toBe("password: example-1\n");
	});

	test("a binary file is not printed on a terminal", async () => {
		serveDownload(allBytes, "raw.bin", "application/octet-stream");
		const { bytes, err, exitCode } = await run(["files", "download", FILE_ID], { terminal: true });
		expect(bytes.byteLength).toBe(0);
		expect(err).toContain("--output-file");
		expect(exitCode).toBe(2);
	});

	test("a text file is printed on a terminal without escape codes", async () => {
		serveDownload(Buffer.from("a\tb\n\x1b[31mred\x07\n"), "notes.txt", "text/plain");
		const { bytes } = await run(["files", "download", FILE_ID], { terminal: true });
		expect(bytes.toString()).toBe("a\tb\n[31mred\n");
	});

	test("--output-file saves the exact bytes and prints where", async () => {
		const dir = mkdtempSync(join(tmpdir(), "elnora-files-"));
		try {
			const path = join(dir, "out.bin");
			serveDownload(allBytes, "raw.bin", "application/octet-stream");
			const { bytes } = await run(["files", "download", FILE_ID, "--output-file", path]);
			expect(readFileSync(path).equals(allBytes)).toBe(true);
			expect(JSON.parse(bytes.toString())).toMatchObject({ savedTo: path, sizeBytes: 256 });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("text that is not UTF-8 stays exact in the JSON wrapper", async () => {
		const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
		serveDownload(latin1, "names.csv", "text/csv");
		const { bytes } = await run(["files", "download", FILE_ID, "--json"]);
		expect(JSON.parse(bytes.toString())).toMatchObject({ encoding: "base64", content: latin1.toString("base64") });
	});

	describe.each([
		["content", [FILE_ID], `GET /files/${FILE_ID}/content`, { versionId: VERSION_ID }],
		["version-content", [FILE_ID, VERSION_ID], `GET /files/${FILE_ID}/versions/${VERSION_ID}/content`, {}],
	])("files %s", (command, ids, route, answer) => {
		const args = ["files", command, ...ids];
		/** The storage host names neither the file nor a useful type for most text formats. */
		const serveLink = (response: Response) =>
			fakePlatform({ [route]: { downloadUrl: LINK, ...answer }, "GET /stored-file": response });

		test(`files ${command} prints the file, not the link`, async () => {
			serveLink(new Response(new Uint8Array(allBytes), { headers: { "content-type": "application/octet-stream" } }));
			const { bytes, exitCode } = await run(args);
			expect(bytes.equals(allBytes)).toBe(true);
			expect(exitCode).toBeUndefined();
		});

		const markdown = () =>
			new Response("# Protocol\n", {
				headers: { "content-type": "application/octet-stream", "content-disposition": "attachment" },
			});

		test("text without a name or a text type is printed on a terminal", async () => {
			serveLink(markdown());
			expect((await run(args, { terminal: true })).bytes.toString()).toBe("# Protocol\n");
		});

		test("--json wraps the text and has no link", async () => {
			serveLink(markdown());
			const json = (await run([...args, "--json"])).bytes.toString();
			expect(JSON.parse(json)).toMatchObject({ versionId: VERSION_ID, encoding: "utf8", content: "# Protocol\n" });
			expect(json).not.toContain("amazonaws.com");
		});

		test("--output-file saves the file", async () => {
			const dir = mkdtempSync(join(tmpdir(), "elnora-files-"));
			try {
				const path = join(dir, "out.bin");
				serveLink(new Response(new Uint8Array(allBytes)));
				await run([...args, "--output-file", path]);
				expect(readFileSync(path).equals(allBytes)).toBe(true);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});

		test("an error while fetching does not show the link", async () => {
			serveLink(new Response(`<Error>Request has expired: ${LINK}</Error>`, { status: 403 }));
			const { bytes, err, exitCode } = await run(args);
			expect(bytes.byteLength).toBe(0);
			expect(err).toContain("HTTP 403");
			expect(err).not.toMatch(/X-Amz|made-up|0123abcd/);
			expect(exitCode).toBe(1);
		});
	});
});

// ---------------------------------------------------------------------------
// files.update
// ---------------------------------------------------------------------------

describe("files.update", () => {
	test("has correct name and group", () => {
		expect(filesUpdate.name).toBe("files.update");
		expect(filesUpdate.group).toBe("files");
	});

	test("throws ValidationError when no fields provided", async () => {
		const ctx = mockContext();
		await expect(filesUpdate.execute({ fileId: FILE_ID }, ctx)).rejects.toThrow(ValidationError);
	});

	test("calls PUT /files/{id} with name, description, and tags", async () => {
		const ctx = mockContext({ putResult: { id: FILE_ID, name: "renamed.txt" } });
		const result = await filesUpdate.execute(
			{ fileId: FILE_ID, name: "renamed.txt", description: "Updated", tags: ["pcr", "qc"] },
			ctx,
		);
		expect(ctx.client.put).toHaveBeenCalledWith(
			"file",
			{ name: "renamed.txt", description: "Updated", tags: ["pcr", "qc"] },
			{ pathParams: { id: FILE_ID } },
		);
		expect(result).toEqual({ id: FILE_ID, name: "renamed.txt" });
	});
});

// ---------------------------------------------------------------------------
// files.archive
// ---------------------------------------------------------------------------

describe("files.archive", () => {
	test("has correct name and group", () => {
		expect(filesArchive.name).toBe("files.archive");
		expect(filesArchive.group).toBe("files");
	});

	test("has destructiveHint annotation", () => {
		expect(filesArchive.annotations?.destructiveHint).toBe(true);
	});

	test("calls DELETE /files/{id} and returns archived result", async () => {
		const ctx = mockContext();
		const result = await filesArchive.execute({ fileId: FILE_ID }, ctx);
		expect(ctx.client.del).toHaveBeenCalledWith("file", {
			pathParams: { id: FILE_ID },
		});
		expect(result).toEqual({ archived: true, fileId: FILE_ID });
	});

	test("formatOutput compact returns fileId", () => {
		expect(filesArchive.formatOutput({ archived: true, fileId: FILE_ID }, "compact")).toBe(FILE_ID);
	});
});

// ---------------------------------------------------------------------------
// files.versions
// ---------------------------------------------------------------------------

describe("files.versions", () => {
	test("has correct name and group", () => {
		expect(filesVersions.name).toBe("files.versions");
		expect(filesVersions.group).toBe("files");
	});

	test("has readOnlyHint annotation", () => {
		expect(filesVersions.annotations?.readOnlyHint).toBe(true);
	});

	test("calls GET /files/{id}/versions, which has no pages", async () => {
		const ctx = mockContext({ getResult: [{ id: VERSION_ID }] });
		// The page options of earlier versions are still accepted.
		const input = filesVersions.inputSchema.parse({ fileId: FILE_ID, page: 2, pageSize: 10 });
		const result = await filesVersions.execute(input, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("file_versions", { pathParams: { id: FILE_ID } });
		expect(result).toEqual([{ id: VERSION_ID }]);
	});
});

// ---------------------------------------------------------------------------
// files.versionContent
// ---------------------------------------------------------------------------

describe("files.versionContent", () => {
	test("has correct name and group", () => {
		expect(filesVersionContent.name).toBe("files.versionContent");
		expect(filesVersionContent.group).toBe("files");
	});

	test("requires fileId and versionId", () => {
		expect(() => filesVersionContent.inputSchema.parse({})).toThrow();
		expect(() => filesVersionContent.inputSchema.parse({ fileId: FILE_ID })).toThrow();
		expect(filesVersionContent.inputSchema.parse({ fileId: FILE_ID, versionId: VERSION_ID })).toEqual({
			fileId: FILE_ID,
			versionId: VERSION_ID,
		});
	});

	test("calls GET /files/{id}/versions/{vid}/content", async () => {
		const ctx = mockContext({ getResult: { downloadUrl: LINK }, linkedBytes: Buffer.from("version content") });
		const result = await filesVersionContent.execute({ fileId: FILE_ID, versionId: VERSION_ID }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("file_version_content", {
			pathParams: { id: FILE_ID, vid: VERSION_ID },
		});
		expect(result).toMatchObject({ fileId: FILE_ID, versionId: VERSION_ID, content: "version content" });
	});
});

// ---------------------------------------------------------------------------
// files.createVersion
// ---------------------------------------------------------------------------

describe("files.createVersion", () => {
	test("has correct name and group", () => {
		expect(filesCreateVersion.name).toBe("files.createVersion");
		expect(filesCreateVersion.group).toBe("files");
	});

	test("calls POST /files/{id}/versions", async () => {
		const ctx = mockContext({ postResult: { id: VERSION_ID } });
		const result = await filesCreateVersion.execute({ fileId: FILE_ID, content: "new content" }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"file_versions",
			{ content: "new content" },
			{ pathParams: { id: FILE_ID } },
		);
		expect(result).toEqual({ id: VERSION_ID });
	});

	test("sends empty body when no content provided", async () => {
		const ctx = mockContext({ postResult: { id: VERSION_ID } });
		await filesCreateVersion.execute({ fileId: FILE_ID }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith("file_versions", {}, { pathParams: { id: FILE_ID } });
	});
});

// ---------------------------------------------------------------------------
// files.restore
// ---------------------------------------------------------------------------

describe("files.restore", () => {
	test("has correct name and group", () => {
		expect(filesRestore.name).toBe("files.restore");
		expect(filesRestore.group).toBe("files");
	});

	test("calls POST /files/{id}/versions/{vid}/restore", async () => {
		const ctx = mockContext({ postResult: { restored: true } });
		const result = await filesRestore.execute({ fileId: FILE_ID, versionId: VERSION_ID }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith("file_version_restore", undefined, {
			pathParams: { id: FILE_ID, vid: VERSION_ID },
		});
		expect(result).toEqual({ restored: true });
	});
});

// ---------------------------------------------------------------------------
// files.promote
// ---------------------------------------------------------------------------

describe("files.promote", () => {
	test("has correct name and group", () => {
		expect(filesPromote.name).toBe("files.promote");
		expect(filesPromote.group).toBe("files");
	});

	test("calls POST /files/{id}/promote", async () => {
		const ctx = mockContext({ postResult: { promoted: true } });
		const result = await filesPromote.execute({ fileId: FILE_ID, visibility: "public" }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"file_promote",
			{ visibility: "public" },
			{ pathParams: { id: FILE_ID } },
		);
		expect(result).toEqual({ promoted: true });
	});
});

// ---------------------------------------------------------------------------
// files.fork
// ---------------------------------------------------------------------------

describe("files.fork", () => {
	test("has correct name and group", () => {
		expect(filesFork.name).toBe("files.fork");
		expect(filesFork.group).toBe("files");
	});

	test("requires a valid UUID fileId", () => {
		expect(() => filesFork.inputSchema.parse({})).toThrow();
		expect(filesFork.inputSchema.parse({ fileId: FILE_ID })).toEqual({ fileId: FILE_ID });
	});

	test("forks into the workspace with an empty body", async () => {
		const ctx = mockContext({ postResult: { id: "new-file-id" } });
		const result = await filesFork.execute({ fileId: FILE_ID }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith("file_fork", {}, { pathParams: { id: FILE_ID } });
		expect(result).toEqual({ id: "new-file-id" });
	});
});

// ---------------------------------------------------------------------------
// files.workingCopy
// ---------------------------------------------------------------------------

describe("files.workingCopy", () => {
	test("has correct name and group", () => {
		expect(filesWorkingCopy.name).toBe("files.workingCopy");
		expect(filesWorkingCopy.group).toBe("files");
	});

	test("calls POST /files/{id}/working-copy with ?taskId= query parameter", async () => {
		const taskId = "c3d4e5f6-a7b8-4c9d-0e1f-2a3b4c5d6e7f";
		const ctx = mockContext({ postResult: { id: "wc-id" } });
		const result = await filesWorkingCopy.execute({ fileId: FILE_ID, taskId }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith("file_working_copy", undefined, {
			pathParams: { id: FILE_ID },
			queryParams: { taskId },
		});
		expect(result).toEqual({ id: "wc-id" });
	});
});

// ---------------------------------------------------------------------------
// files.commit
// ---------------------------------------------------------------------------

describe("files.commit", () => {
	test("has correct name and group", () => {
		expect(filesCommit.name).toBe("files.commit");
		expect(filesCommit.group).toBe("files");
	});

	test("calls POST /files/{id}/commit", async () => {
		const ctx = mockContext({ postResult: { committed: true } });
		const result = await filesCommit.execute({ fileId: FILE_ID }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith("file_commit", undefined, {
			pathParams: { id: FILE_ID },
		});
		expect(result).toEqual({ committed: true });
	});
});

// ---------------------------------------------------------------------------
// files.searchContent
// ---------------------------------------------------------------------------

describe("files.searchContent", () => {
	test("has correct name and group", () => {
		expect(filesSearchContent.name).toBe("files.searchContent");
		expect(filesSearchContent.group).toBe("files");
	});

	test("has readOnlyHint annotation", () => {
		expect(filesSearchContent.annotations?.readOnlyHint).toBe(true);
	});

	test("requires query", () => {
		expect(() => filesSearchContent.inputSchema.parse({})).toThrow();
		expect(filesSearchContent.inputSchema.parse({ query: "test" })).toEqual({
			query: "test",
			page: 1,
			pageSize: 25,
		});
	});

	test("calls GET /search/file-content with query params", async () => {
		const ctx = mockContext({ getResult: { items: [], total: 0 } });
		const result = await filesSearchContent.execute({ query: "PCR", page: 1, pageSize: 25 }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("search_file_content", {
			queryParams: { q: "PCR", page: 1, pageSize: 25 },
		});
		expect(result).toEqual({ items: [], total: 0 });
	});
});

// ---------------------------------------------------------------------------
// files.move / share / unshare / shares (KB Access V2)
// ---------------------------------------------------------------------------

describe("files.move", () => {
	test("has correct name and group", () => {
		expect(filesMove.name).toBe("files.move");
		expect(filesMove.group).toBe("files");
	});

	test("PATCHes file_move with parentFolderId", async () => {
		const ctx = mockContext({ patchResult: { id: FILE_ID } });
		await filesMove.execute({ fileId: FILE_ID, parentFolderId: FOLDER_ID }, ctx);
		expect(ctx.client.patch).toHaveBeenCalledWith(
			"file_move",
			{ parentFolderId: FOLDER_ID },
			{ pathParams: { id: FILE_ID } },
		);
	});
});

describe("files.share", () => {
	test("shares with a specific user (POST file_share)", async () => {
		const ctx = mockContext({ postResult: { id: ACE_ID } });
		await filesShare.execute({ fileId: FILE_ID, userId: 42, orgWide: false, role: "editor" }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"file_share",
			{ userId: 42, role: "editor" },
			{ pathParams: { id: FILE_ID } },
		);
	});

	test("shares org-wide", async () => {
		const ctx = mockContext({ postResult: { id: ACE_ID } });
		await filesShare.execute({ fileId: FILE_ID, orgWide: true, role: "viewer" }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"file_share",
			{ isOrgWide: true, role: "viewer" },
			{ pathParams: { id: FILE_ID } },
		);
	});

	test("rejects both user and org-wide", async () => {
		const ctx = mockContext();
		await expect(
			filesShare.execute({ fileId: FILE_ID, userId: 42, orgWide: true, role: "editor" }, ctx),
		).rejects.toThrow(ValidationError);
	});

	test("rejects neither user nor org-wide", async () => {
		const ctx = mockContext();
		await expect(filesShare.execute({ fileId: FILE_ID, orgWide: false, role: "editor" }, ctx)).rejects.toThrow(
			ValidationError,
		);
	});
});

describe("files.unshare", () => {
	test("DELETEs file_share_ace and returns revoked", async () => {
		const ctx = mockContext();
		const result = await filesUnshare.execute({ fileId: FILE_ID, aceId: ACE_ID }, ctx);
		expect(ctx.client.del).toHaveBeenCalledWith("file_share_ace", {
			pathParams: { id: FILE_ID, aceId: ACE_ID },
		});
		expect(result).toEqual({ revoked: true, fileId: FILE_ID, aceId: ACE_ID });
	});
});

describe("files.shares", () => {
	test("is read-only and GETs file_shares", async () => {
		const ctx = mockContext({ getResult: [] });
		expect(filesShares.annotations?.readOnlyHint).toBe(true);
		await filesShares.execute({ fileId: FILE_ID }, ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("file_shares", { pathParams: { id: FILE_ID } });
	});
});

// ---------------------------------------------------------------------------
// files.run
// ---------------------------------------------------------------------------

describe("files.run", () => {
	const TASK_ID = "f6a7b8c9-d0e1-4f2a-8b3c-4d5e6f7a8b9c";

	test("says that it uses credits", () => {
		expect(filesRun.description).toContain("Uses credits");
	});

	test("documents supported script languages", () => {
		expect(filesRun.inputSchema.shape.language.description).toBe("Script language (Python, R, or Shell)");
	});

	test.each([
		["python", "Python"],
		["PY", "Python"],
		["Python", "Python"],
		["r", "R"],
		["R", "R"],
		["bash", "Shell"],
		["sh", "Shell"],
		["SHELL", "Shell"],
	])("normalizes language %s -> %s before posting to file_run", async (raw, expected) => {
		const ctx = mockContext({ postResult: { exitCode: 0 } });
		await filesRun.execute({ fileId: FILE_ID, taskId: TASK_ID, language: raw }, ctx);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"file_run",
			{ taskId: TASK_ID, language: expected },
			{ pathParams: { id: FILE_ID } },
		);
	});
});

// ---------------------------------------------------------------------------
// Field names shared with the hosted MCP server
// ---------------------------------------------------------------------------

describe("file commands take the same field names as the hosted server", () => {
	const TASK_ID = "f6a7b8c9-d0e1-4f2a-8b3c-4d5e6f7a8b9c";

	test("files copy takes the destination folder id", async () => {
		const ctx = mockContext();
		await filesCopy.execute(filesCopy.inputSchema.parse({ fileId: FILE_ID, destinationFolderId: FOLDER_ID }), ctx);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"file_copy",
			{ destinationFolderId: FOLDER_ID },
			{ pathParams: { id: FILE_ID } },
		);
	});

	test.each([
		["copy", filesCopy, ["<file-id>", "<destination-folder-id>"]],
		["edit", filesEdit, ["<file-id>", "<base-version-id>"]],
		["run", filesRun, ["<file-id>", "<task-id>"]],
	])("files %s takes its required ids as arguments", (_name, command, expected) => {
		const args = zodToCommanderOptions(command.inputSchema).filter((option) => option.isArgument);
		expect(args.map((option) => option.flags)).toEqual(expected);
	});

	test("files run takes versionId", async () => {
		const ctx = mockContext();
		await filesRun.execute(
			filesRun.inputSchema.parse({ fileId: FILE_ID, taskId: TASK_ID, language: "r", versionId: VERSION_ID }),
			ctx,
		);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"file_run",
			{ taskId: TASK_ID, language: "R", versionId: VERSION_ID },
			{ pathParams: { id: FILE_ID } },
		);
	});

	test("files edit takes baseVersionId and sessionId", async () => {
		const ctx = mockContext();
		await filesEdit.execute(
			filesEdit.inputSchema.parse({ fileId: FILE_ID, baseVersionId: VERSION_ID, ops: "[]", sessionId: "s1" }),
			ctx,
		);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"file_edits",
			{ baseVersionId: VERSION_ID, ops: [], sessionId: "s1" },
			{ pathParams: { id: FILE_ID } },
		);
	});

	test("files office-text takes versionId", async () => {
		const ctx = mockContext();
		await filesOfficeText.execute(filesOfficeText.inputSchema.parse({ fileId: FILE_ID, versionId: VERSION_ID }), ctx);
		expect(ctx.client.get).toHaveBeenCalledWith("file_office_text", {
			pathParams: { id: FILE_ID },
			queryParams: { versionId: VERSION_ID },
		});
	});

	test("files upload-content takes folderId and taskId", async () => {
		const ctx = mockContext({
			postResult: { fileId: FILE_ID, versionId: VERSION_ID, uploadUrl: "https://bucket.s3.amazonaws.com/up" },
		});
		Object.assign(ctx.client, { putPresignedBytes: vi.fn() });
		await filesUploadContent.execute(
			filesUploadContent.inputSchema.parse({ fileName: "a.txt", content: "a", folderId: FOLDER_ID, taskId: TASK_ID }),
			ctx,
		);
		expect(ctx.client.post).toHaveBeenCalledWith(
			"folder_upload",
			{ fileName: "a.txt", contentType: "text/plain", fileSizeBytes: 1, folderId: FOLDER_ID, taskId: TASK_ID },
			{ pathParams: { id: FOLDER_ID } },
		);
	});
});

// ---------------------------------------------------------------------------
// registerFileCommands
// ---------------------------------------------------------------------------

describe("registerFileCommands", () => {
	test("returns all 36 file commands", () => {
		const commands = registerFileCommands();
		expect(commands).toHaveLength(36);
	});

	test("all commands belong to files group", () => {
		const commands = registerFileCommands();
		for (const cmd of commands) {
			expect(cmd.group).toBe("files");
		}
	});

	test("all command names start with files.", () => {
		const commands = registerFileCommands();
		for (const cmd of commands) {
			expect(cmd.name).toMatch(/^files\./);
		}
	});

	test("command names are unique", () => {
		const commands = registerFileCommands();
		const names = commands.map((c) => c.name);
		expect(new Set(names).size).toBe(names.length);
	});
});
