import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildProgram } from "../../src/adapters/cli.js";
import { registerBulkCommands } from "../../src/commands/bulk/index.js";
import { registerFileCommands } from "../../src/commands/files/index.js";
import { addRunCommand } from "../../src/commands/run.js";
import { CommandRegistry } from "../../src/core/registry.js";
import { ElnoraApiClient } from "../../src/lib/client.js";
import { captureOutput, fakePlatform, saved, sse, TASK_ID } from "./fake-platform.js";

const FOLDER_ID = "c3d4e5f6-a7b8-4c9d-8e0f-2a3b4c5d6e7f";
const UPLOAD_URL = "https://bucket.s3.amazonaws.com/up";
const START = "POST /files/upload";
const START_IN_FOLDER = `POST /folders/${FOLDER_ID}/files/upload`;
const CONFIRM = "POST /files/f1/upload/confirm";

describe("every command that uploads a file", () => {
	const exitCodeBefore = process.exitCode;
	let dir: string;

	beforeEach(() => {
		process.exitCode = undefined;
		dir = mkdtempSync(join(tmpdir(), "elnora-uploads-"));
		mkdirSync(join(dir, "in"));
		writeFileSync(join(dir, "in", "plate.csv"), "a,b\n");
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		process.exitCode = exitCodeBefore;
		rmSync(dir, { recursive: true, force: true });
	});

	const inFolder = ["--folder-id", FOLDER_ID, "--task-id", TASK_ID];
	const inBulkFolder = ["--folder", FOLDER_ID, "--task", TASK_ID];
	/** Command, its options for the destination, and whether that destination includes the task. */
	const commands: [string, (file: string) => string[], string[], boolean][] = [
		["files upload", (file) => ["files", "upload", "--file-path", file], inFolder, true],
		[
			"files upload-content",
			() => ["files", "upload-content", "--file-name", "plate.csv", "--content", "a,b\n"],
			inFolder,
			true,
		],
		["files upload-batch", (file) => ["files", "upload-batch", "--file-paths", file], inFolder, true],
		["bulk files-upload --file-paths", (file) => ["bulk", "files-upload", "--file-paths", file], inBulkFolder, true],
		["bulk files-upload --dir", () => ["bulk", "files-upload", "--dir", join(dir, "in")], inBulkFolder, true],
		["run --attach", (file) => ["run", "Do it", "--no-stream", "--attach", file], ["--folder", FOLDER_ID], false],
	];

	async function upload(args: string[], started: Record<string, unknown>) {
		const platform = fakePlatform({
			[START]: started,
			[START_IN_FOLDER]: started,
			[CONFIRM]: {},
			[`GET /tasks/${TASK_ID}/stream`]: sse({ type: "completed" }),
			[`GET /tasks/${TASK_ID}/messages`]: saved("Done."),
		});
		const put = vi.spyOn(ElnoraApiClient.prototype, "putPresignedBytes").mockResolvedValue();
		const registry = new CommandRegistry();
		for (const command of [...registerFileCommands(), ...registerBulkCommands()]) registry.register(command);
		const program = args[0] === "run" ? new Command() : buildProgram(registry);
		if (args[0] === "run") addRunCommand(program);
		vi.spyOn(process, "exit").mockImplementation(((code: number) => {
			process.exitCode = code;
		}) as typeof process.exit);
		const output = captureOutput();
		try {
			await program.parseAsync(["node", "elnora", ...args]);
		} catch (err) {
			output.text.err += String(err);
			process.exitCode ||= 1;
		} finally {
			output.restore();
		}
		const confirms = vi
			.mocked(fetch)
			.mock.calls.map(([url]) => new URL(String(url)))
			.filter((url) => url.pathname.endsWith("/upload/confirm"));
		return { platform, put, confirms, text: output.text.out + output.text.err, exitCode: process.exitCode ?? 0 };
	}

	test.each(commands)("%s sends the type, the bytes and the destination, and confirms that version", async (...row) => {
		const [, command, destination, takesTask] = row;
		const { platform, put, confirms, exitCode } = await upload(
			[...command(join(dir, "in", "plate.csv")), ...destination],
			{ fileId: "f1", versionId: "v1", uploadUrl: UPLOAD_URL },
		);
		expect(platform.requests.filter(({ route }) => route.endsWith("/files/upload"))).toEqual([
			{
				route: START_IN_FOLDER,
				body: {
					fileName: "plate.csv",
					contentType: "text/csv",
					fileSizeBytes: 4,
					folderId: FOLDER_ID,
					...(takesTask ? { taskId: TASK_ID } : {}),
				},
			},
		]);
		expect(put.mock.calls).toEqual([[UPLOAD_URL, Buffer.from("a,b\n"), "text/csv"]]);
		expect(confirms.map((url) => url.search)).toEqual(["?versionId=v1"]);
		expect(exitCode).toBe(0);
	});

	test.each(commands)("%s fails before it sends bytes when the platform names no version", async (_name, command) => {
		const { put, confirms, text, exitCode } = await upload(command(join(dir, "in", "plate.csv")), {
			fileId: "f1",
			uploadUrl: UPLOAD_URL,
		});
		expect(text).toContain("did not start the upload of 'plate.csv'");
		expect(put).not.toHaveBeenCalled();
		expect(confirms).toEqual([]);
		expect(exitCode).not.toBe(0);
	});

	test("files upload keeps the type that the user chose", async () => {
		const args = ["files", "upload", "--file-path", join(dir, "in", "plate.csv"), "--content-type", "text/plain"];
		const { platform, put } = await upload(args, { fileId: "f1", versionId: "v1", uploadUrl: UPLOAD_URL });
		expect(platform.requests[0].body).toMatchObject({ contentType: "text/plain" });
		expect(put.mock.calls[0][2]).toBe("text/plain");
	});
});
