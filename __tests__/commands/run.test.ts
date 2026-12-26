import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addRunCommand } from "../../src/commands/run.js";
import { ElnoraApiClient } from "../../src/lib/client.js";
import { captureOutput, fakePlatform, saved, sse, status, TASK_ID } from "./fake-platform.js";

const STREAM = `GET /tasks/${TASK_ID}/stream`;
const MESSAGES = `GET /tasks/${TASK_ID}/messages`;
const SEND = `POST /tasks/${TASK_ID}/messages`;
const TASK = `GET /tasks/${TASK_ID}`;
const ATTACHMENTS = `GET /tasks/${TASK_ID}/attachments`;
const WHOAMI = "GET /auth/whoami";

describe("elnora run", () => {
	const exitCodeBefore = process.exitCode;
	let dir: string;

	beforeEach(() => {
		process.exitCode = undefined;
		dir = mkdtempSync(join(tmpdir(), "elnora-run-"));
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		process.exitCode = exitCodeBefore;
		rmSync(dir, { recursive: true, force: true });
	});

	async function run(args: string[], options: { terminal?: boolean } = {}) {
		const program = new Command();
		addRunCommand(program);
		const traceFile = join(dir, "trace.json");
		vi.spyOn(process, "exit").mockImplementation(((code: number) => {
			process.exitCode = code;
		}) as typeof process.exit);
		const output = captureOutput(options.terminal);
		try {
			await program.parseAsync(["node", "elnora", "run", "Do it", "--trace-out", traceFile, ...args]);
		} finally {
			output.restore();
		}
		return {
			...output.text,
			trace: JSON.parse(readFileSync(traceFile, "utf-8")),
			exitCode: process.exitCode ?? 0,
		};
	}

	describe("reports how the run ended", () => {
		const cases: [string, Record<string, unknown>, Record<string, unknown>, number][] = [
			[
				"exits 1 with status failed when the saved reply has status error",
				{ status: "error" },
				{ status: "failed", partial: false },
				1,
			],
			[
				"exits 7 with status needs_input when the agent asks a question",
				{ status: "awaiting_input" },
				{ status: "needs_input", partial: false },
				7,
			],
			[
				"exits 1 with status partial when the reply was cut off",
				{ status: "completed", partial: true, stop_reason: "stall" },
				{ status: "partial", partial: true, stopReason: "stall" },
				1,
			],
			[
				"exits 1 when the saved reply says that there was no answer",
				{ status: "completed", no_answer: true },
				{ status: "failed", partial: false },
				1,
			],
			[
				"exits 0 with status completed for a normal reply",
				{ status: "completed" },
				{ status: "completed", partial: false },
				0,
			],
		];

		test.each(cases)("%s", async (_name, metadata, expected, expectedExit) => {
			const routes = {
				// The stream ends normally in every case: only the saved reply knows how the run ended.
				[STREAM]: sse({ type: "token", content: "Some text." }, { type: "completed" }),
				[MESSAGES]: saved("Some text.", metadata),
			};
			fakePlatform(routes);
			const json = await run(["--json"]);
			expect(JSON.parse(json.out)).toMatchObject({ ...expected, content: "Some text." });
			expect(json.exitCode).toBe(expectedExit);

			process.exitCode = undefined;
			vi.restoreAllMocks();
			fakePlatform(routes);
			const live = await run([]);
			expect(live.out).toBe("Some text.\n");
			expect(live.trace).toMatchObject({ ...expected, exitCode: expectedExit });
			expect(live.exitCode).toBe(expectedExit);
		});

		test("says on stderr what the person can do next", async () => {
			fakePlatform({ [MESSAGES]: saved("Which cell line?", { status: "awaiting_input" }) });
			const { err } = await run(["--no-stream"]);
			expect(err).toContain(`Reply with: elnora tasks send ${TASK_ID} --message`);
		});
	});

	test("a corrected reply is printed whole, not cut at the old length", async () => {
		fakePlatform({
			[STREAM]: sse(
				{ type: "token", content: "Let me check the plate map first." },
				{ type: "error", content: "lost" },
			),
			[MESSAGES]: saved("Use the following control: HEK293T."),
		});
		const { out, trace } = await run([]);
		expect(out).toBe("Use the following control: HEK293T.\n");
		expect(trace.finalMessage.content).toBe("Use the following control: HEK293T.");
	});

	test("a run that takes too long exits 124", async () => {
		fakePlatform({ [STREAM]: sse({ type: "timeout" }) });
		const { trace, exitCode } = await run([]);
		expect(trace).toMatchObject({ status: "timeout", exitCode: 124 });
		expect(exitCode).toBe(124);
	});

	test("a long --title creates no task", async () => {
		const platform = fakePlatform({ [MESSAGES]: saved("Done.") });
		const { exitCode, err } = await run(["--title", "x".repeat(101), "--no-stream"]);
		expect(exitCode).toBe(2);
		expect(err).toContain("100 characters");
		expect(platform.requests).toEqual([]);
	});

	test("escape codes in the reply do not reach the terminal", async () => {
		fakePlatform({ [MESSAGES]: saved("one\u001b[2J\ntwo\u009b\tthree") });
		const { out } = await run(["--no-stream"], { terminal: true });
		expect(out).toBe("one[2J\ntwo\tthree\n");
	});

	describe("--download-outputs", () => {
		let outDir: string;

		beforeEach(() => {
			outDir = join(dir, "out");
		});

		const output = (id: string, fileName: string) => ({ fileId: id, fileName, referenceType: "output" });
		const base = { [MESSAGES]: saved("Done."), [WHOAMI]: { scopes: ["*"] }, [ATTACHMENTS]: [] };

		/** Attach one local file with the text "original". */
		async function runWithAttachment(routes: Record<string, unknown>) {
			vi.spyOn(ElnoraApiClient.prototype, "putPresignedBytes").mockResolvedValue();
			const file = join(dir, "protocol.md");
			writeFileSync(file, "original");
			const platform = fakePlatform({
				...base,
				"POST /files/upload": { fileId: "f1", versionId: "v1", uploadUrl: "https://bucket.s3.amazonaws.com/x" },
				"POST /files/f1/upload/confirm": {},
				...routes,
			});
			const result = await run(["--json", "--attach", file, "--download-outputs", outDir]);
			return { ...result, platform };
		}

		test("lists a failed download and exits 1", async () => {
			fakePlatform({
				...base,
				[TASK]: { fileReferences: [output("f1", "report.pdf"), output("f2", "data.csv")] },
				"GET /files/f1/download": status(503),
				"GET /files/f2/download": () => new Response("a,b"),
			});
			const { out, err, trace, exitCode } = await run(["--json", "--download-outputs", outDir]);
			const failed = [{ fileId: "f1", fileName: "report.pdf", error: expect.stringContaining("503") }];
			expect(JSON.parse(out)).toMatchObject({
				status: "completed",
				failedDownloads: failed,
				downloadedOutputs: [{ fileId: "f2" }],
			});
			expect(trace).toMatchObject({ failedDownloads: failed, exitCode: 1 });
			expect(err).toContain("report.pdf");
			expect(readdirSync(outDir)).toEqual(["data.csv"]);
			expect(exitCode).toBe(1);
		});

		test.each([
			["file list", { [TASK]: status(500) }],
			["attachment list", { [TASK]: { fileReferences: [] }, [ATTACHMENTS]: status(500) }],
		])("an unknown %s is a failed download", async (name, routes) => {
			fakePlatform({ ...base, ...routes });
			const { out, exitCode } = await run(["--json", "--download-outputs", outDir]);
			expect(JSON.parse(out).failedDownloads).toEqual([
				{ fileId: "", fileName: `(${name} of the task)`, error: expect.stringContaining("500") },
			]);
			expect(exitCode).toBe(1);
		});

		test("an unknown file list does not matter without --download-outputs", async () => {
			fakePlatform({ ...base, [TASK]: status(500), [ATTACHMENTS]: status(500) });
			const { out, exitCode } = await run(["--json"]);
			expect(JSON.parse(out).failedDownloads).toEqual([]);
			expect(exitCode).toBe(0);
		});

		test("a deleted file of an earlier run is listed, but the run succeeds", async () => {
			fakePlatform({ ...base, [TASK]: { fileReferences: [output("f1", "old.pdf")] } });
			const args = ["--json", "--download-outputs", outDir];
			const continued = await run([...args, "--task", TASK_ID]);
			expect(JSON.parse(continued.out).failedDownloads).toMatchObject([{ fileId: "f1", fileName: "old.pdf" }]);
			expect(continued.exitCode).toBe(0);

			// In a new task there are no old files.
			const fresh = await run(args);
			expect(fresh.exitCode).toBe(1);
		});

		test.each(["reference", "context"])("returns an attachment the agent changed (listed as %s)", async (type) => {
			const { out, exitCode } = await runWithAttachment({
				[TASK]: { fileReferences: [{ fileId: "f1", fileName: "protocol.md", referenceType: type }] },
				"GET /files/f1/download": () => new Response("edited"),
			});
			expect(JSON.parse(out).downloadedOutputs).toMatchObject([{ fileId: "f1", fileName: "protocol.md" }]);
			expect(readFileSync(join(outDir, "protocol.md"), "utf-8")).toBe("edited");
			expect(exitCode).toBe(0);
		});

		test("does not return an attachment nobody changed", async () => {
			const { out, exitCode } = await runWithAttachment({
				[TASK]: { fileReferences: [output("f1", "protocol.md")] },
				[ATTACHMENTS]: [{ id: "a1", fileId: "f1", filename: "protocol.md" }],
				"GET /files/f1/download": () => new Response("original"),
			});
			expect(JSON.parse(out)).toMatchObject({ downloadedOutputs: [], failedDownloads: [] });
			expect(readdirSync(outDir)).toEqual([]);
			expect(exitCode).toBe(0);
		});

		test("does not send a task id with an uploaded input", async () => {
			const { platform } = await runWithAttachment({ "GET /files/f1/download": () => new Response("original") });
			const bodyOf = (route: string) => platform.requests.find((r) => r.route === route)?.body;
			expect(bodyOf("POST /files/upload")).toMatchObject({ fileName: "protocol.md" });
			expect(bodyOf("POST /files/upload")).not.toHaveProperty("taskId");
			expect(bodyOf(SEND)).toMatchObject({ referencedFileIds: ["f1"] });
		});

		test("stops before creating a task when the key cannot read files", async () => {
			const platform = fakePlatform({ ...base, [WHOAMI]: { scopes: ["tasks:write", "messages:write"] } });
			const { err, exitCode } = await run(["--json", "--download-outputs", outDir]);
			expect(err).toContain("files:read");
			expect(platform.routes()).toEqual([WHOAMI]);
			expect(existsSync(outDir)).toBe(false);
			expect(exitCode).toBe(1);
		});

		test.each([
			["empty", { scopes: [] }],
			["missing", {}],
			["unreadable", status(500)],
		])("an empty or missing scope list does not stop the run (%s)", async (_name, whoami) => {
			fakePlatform({ ...base, [TASK]: { fileReferences: [] }, [WHOAMI]: whoami });
			const { exitCode, trace } = await run(["--json", "--download-outputs", outDir]);
			expect(trace.status).toBe("completed");
			expect(exitCode).toBe(0);
		});
	});
});
