import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addRunCommand, collectTaskModelCalls, uploadLocalFile, writeTraceFileSafely } from "../../src/commands/run.js";
import { type BinaryResponse, ElnoraApiClient } from "../../src/lib/client.js";
import { ElnoraError, ValidationError } from "../../src/lib/errors.js";
import { handlePipeError } from "../../src/lib/pipe.js";
import { downloadTaskOutputs, validateOutputFileName } from "../../src/lib/task-outputs.js";
import { collectFilesFromDir, isSensitiveWorkdirFile, uploadNames } from "../../src/lib/workdir-files.js";
import { captureOutput, fakePlatform, inOrder, saved, skipWaits, sse, status, TASK_ID } from "./fake-platform.js";

const STREAM = `GET /tasks/${TASK_ID}/stream`;
const MESSAGES = `GET /tasks/${TASK_ID}/messages`;
const SEND = `POST /tasks/${TASK_ID}/messages`;
const TASK = `GET /tasks/${TASK_ID}`;
const ATTACHMENTS = `GET /tasks/${TASK_ID}/attachments`;
const WHOAMI = "GET /auth/whoami";
const UPLOAD = {
	"POST /files/upload": { fileId: "f1", versionId: "v1", uploadUrl: "https://bucket.s3.amazonaws.com/x" },
	"POST /files/f1/upload/confirm": {},
};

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

	async function run(args: string[], options: { terminal?: boolean; trace?: boolean } = {}) {
		const program = new Command();
		addRunCommand(program);
		const traceFile = join(dir, "trace.json");
		const traceArgs = options.trace === false ? [] : ["--trace-out", traceFile];
		vi.spyOn(process, "exit").mockImplementation(((code: number) => {
			process.exitCode = code;
		}) as typeof process.exit);
		const output = captureOutput(options.terminal);
		try {
			await program.parseAsync(["node", "elnora", "run", "Do it", ...traceArgs, ...args]);
		} finally {
			output.restore();
		}
		return {
			...output.text,
			trace: options.trace === false ? null : JSON.parse(readFileSync(traceFile, "utf-8")),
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

		test("says on stderr that the reply was cut off", async () => {
			fakePlatform({ [MESSAGES]: saved("Half.", { status: "completed", partial: true }) });
			const { err } = await run(["--no-stream"]);
			expect(err).toBe("The reply was cut off.\n");
		});
	});

	test.each([
		["a question", { type: "ask_user" }, { status: "completed" }, 7, "TASK_AWAITING_INPUT"],
		["an approval", { type: "approval_required" }, {}, 7, "TASK_AWAITING_APPROVAL"],
		["a wait for approval", { type: "awaiting_approval" }, {}, 7, "TASK_AWAITING_APPROVAL"],
		["an error", { type: "error", content: "Pipeline crashed" }, {}, 1, "failed: Pipeline crashed"],
	])(
		"%s at the end of the stream counts when the saved reply does not name it",
		async (_name, last, meta, code, text) => {
			fakePlatform({
				[STREAM]: sse({ type: "token", content: "Some text." }, last),
				[MESSAGES]: saved("Some text.", meta),
			});
			const { trace, exitCode } = await run([]);
			expect(exitCode).toBe(code);
			expect(JSON.stringify(trace.error)).toContain(text);
		},
	);

	test.each([
		["reply", { [MESSAGES]: saved("", { status: "error", error: "Out of memory in step 3" }) }],
		["task", { [MESSAGES]: saved("Half."), [TASK]: { status: "failed", error: "Out of memory in step 3" } }],
	])("says why the run failed, as the %s names it", async (_name, routes) => {
		fakePlatform(routes);
		const { err, exitCode } = await run(["--no-stream"]);
		expect(err).toContain("failed: Out of memory in step 3");
		expect(exitCode).toBe(1);
	});

	test("says that the task still runs, and how to read it later", async () => {
		fakePlatform({ [MESSAGES]: saved("Done."), [TASK]: { status: "running" } });
		const { err, exitCode } = await run(["--no-stream"]);
		expect(JSON.parse(err)).toEqual({
			error: `Task ${TASK_ID} did not finish: the status is still 'running'`,
			code: "TASK_INCOMPLETE",
			suggestion: `Read the task with: elnora tasks messages ${TASK_ID}`,
		});
		expect(exitCode).toBe(1);
	});

	test("a question whose saved copy cannot be read still exits 7", async () => {
		fakePlatform({ [STREAM]: sse({ type: "ask_user", content: "Which cell line?" }), [MESSAGES]: status(403) });
		const { out, err, exitCode } = await run([]);
		expect(out).toBe("Which cell line?\n");
		expect(err).toContain("TASK_AWAITING_INPUT");
		expect(exitCode).toBe(7);
	});

	test("unknown served models matter only for the trace, and the result still comes out", async () => {
		const routes = { [MESSAGES]: saved("Done."), [`GET /tasks/${TASK_ID}/model-calls`]: status(404) };
		fakePlatform(routes);
		const plain = await run(["--json"], { trace: false });
		expect(plain.err).toBe("");
		expect(plain.exitCode).toBe(0);

		const traced = await run(["--json"]);
		expect(JSON.parse(traced.out)).toMatchObject({ status: "completed", content: "Done." });
		expect(traced.trace).toMatchObject({ status: "failed", exitCode: 1, error: { code: "MODEL_CALLS_FAILED" } });
		expect(traced.exitCode).toBe(1);
	});

	test("a question stays a question in the trace when the served models are unknown", async () => {
		fakePlatform({
			[MESSAGES]: saved("Which cell line?", { status: "awaiting_input" }),
			[`GET /tasks/${TASK_ID}/model-calls`]: status(404),
		});
		const { trace, exitCode } = await run(["--json"]);
		expect(trace).toMatchObject({ status: "needs_input", exitCode: 7, error: { code: "TASK_AWAITING_INPUT" } });
		expect(exitCode).toBe(7);
	});

	test("says how to read the task when the saved reply cannot be read", async () => {
		fakePlatform({
			[STREAM]: sse({ type: "token", content: "The answer." }, { type: "completed" }),
			[MESSAGES]: status(403),
		});
		const { out, err } = await run([]);
		expect(out).toBe("The answer.\n");
		expect(JSON.parse(err)).toMatchObject({
			code: "PERSISTED_STATE_UNAVAILABLE",
			suggestion: `Read the task with: elnora tasks messages ${TASK_ID}`,
		});
	});

	test("a terminal gets the last line of a reply that breaks off", async () => {
		fakePlatform({ [STREAM]: sse({ type: "token", content: "Step 1.\nStep 2" }, { type: "timeout" }) });
		const { out, exitCode } = await run([], { terminal: true });
		expect(out).toBe("Step 1.\nStep 2");
		expect(exitCode).toBe(124);
	});

	test.each([
		["a question keeps its exit code", saved("Which cell line?", { status: "awaiting_input" }), 7],
		["a run that failed says it too", status(403), 1],
	])("a trace that cannot be written: %s", async (_name, reply, expectedExit) => {
		if (process.platform === "win32") return;
		const traceDir = join(dir, "traces");
		mkdirSync(traceDir);
		const lock = () => {
			chmodSync(traceDir, 0o555);
			return reply;
		};
		fakePlatform({ [MESSAGES]: lock });
		try {
			const args = ["--no-stream", "--trace-out", join(traceDir, "trace.json")];
			const { err, exitCode } = await run(args, { trace: false });
			expect(err).toContain("Failed to write --trace-out file");
			expect(exitCode).toBe(expectedExit);
		} finally {
			chmodSync(traceDir, 0o755);
		}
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

	test("a credential that arrives in two tokens does not reach the terminal", async () => {
		const reply = `Key: ${["elnora", "live", "splitLeak12345"].join("_")}\nDone.`;
		fakePlatform({
			[STREAM]: sse(
				{ type: "token", content: reply.slice(0, 14) },
				{ type: "token", content: reply.slice(14) },
				{ type: "completed" },
			),
			[MESSAGES]: saved(reply),
		});
		const { out } = await run([], { terminal: true });
		expect(out).toBe("Key: [REDACTED]\nDone.\n");
	});

	test("a stream address on another host creates no task", async () => {
		const platform = fakePlatform({ [MESSAGES]: saved("Done.") });
		vi.stubEnv("ELNORA_AI_SERVER_URL", "https://other.example/ai-server");
		const { err, exitCode } = await run([]);
		expect(err).toContain("SSRF_BLOCKED");
		expect(platform.requests).toEqual([]);
		expect(exitCode).toBe(1);
	});

	test.each(["--no-stream", "--json"])("a stream address on another host does not matter with %s", async (flag) => {
		fakePlatform({ [MESSAGES]: saved("Done.") });
		vi.stubEnv("ELNORA_AI_SERVER_URL", "https://other.example/ai-server");
		expect((await run([flag])).exitCode).toBe(0);
	});

	test("names the --workdir files with hard links that stay out", async () => {
		const workdir = join(dir, "inputs");
		mkdirSync(workdir);
		writeFileSync(join(dir, "plate.csv"), "a,b");
		linkSync(join(dir, "plate.csv"), join(workdir, "plate.csv"));
		const platform = fakePlatform({ [MESSAGES]: saved("Done.") });
		const { err } = await run(["--no-stream", "--workdir", workdir]);
		expect(err).toContain("because the file has hard links: plate.csv. Attach a copy of it instead.");
		expect(platform.routes()).not.toContain("POST /files/upload");
	});

	test("names the --workdir files that look like secrets and stay out", async () => {
		const workdir = join(dir, "inputs");
		mkdirSync(join(workdir, "raw"), { recursive: true });
		writeFileSync(join(workdir, "raw", "client_secret.csv"), "a,b");
		const platform = fakePlatform({ [MESSAGES]: saved("Done.") });
		const { err, exitCode } = await run(["--no-stream", "--workdir", workdir]);
		expect(err).toContain(join("raw", "client_secret.csv"));
		expect(platform.routes()).not.toContain("POST /files/upload");
		expect(exitCode).toBe(0);
	});

	test("a --workdir secret with hard links is named as a secret, without escape codes", async () => {
		if (process.platform === "win32") return;
		const workdir = join(dir, "inputs");
		mkdirSync(workdir);
		writeFileSync(join(workdir, "client_secret\u001b[2J.csv"), "a,b");
		linkSync(join(workdir, "client_secret\u001b[2J.csv"), join(dir, "copy.csv"));
		fakePlatform({ [MESSAGES]: saved("Done.") });
		const { err } = await run(["--no-stream", "--workdir", workdir]);
		expect(err).toContain("because the name looks like a secret: client_secret[2J.csv.");
	});

	test.each([
		["--no-stream", {}],
		["--stream", { [STREAM]: sse({ type: "completed" }) }],
		["--json", {}],
	])("an answer with science and code is printed as it was written (%s)", async (flag, routes) => {
		const answer = 'Marketing authorization: EMA. {"signature": "SBS4"}\nmax_token = 4096\nlogin(token=hf_token)';
		fakePlatform({ [MESSAGES]: saved(answer), ...routes });
		const { out, trace } = await run([flag]);
		expect(flag === "--json" ? JSON.parse(out).content : out).toContain(answer);
		expect(trace.finalMessage.content).toBe(answer);
	});

	const uploads = (platform: ReturnType<typeof fakePlatform>) =>
		platform.requests.filter((r) => r.route === "POST /files/upload").map((r) => r.body);

	test("skips the --workdir files that Elnora cannot take, before anything is sent", async () => {
		vi.spyOn(ElnoraApiClient.prototype, "putPresignedBytes").mockResolvedValue();
		const workdir = join(dir, "inputs");
		mkdirSync(workdir);
		writeFileSync(join(workdir, "__init__.py"), "");
		writeFileSync(join(workdir, "setup.exe"), "MZ");
		writeFileSync(join(workdir, "plate.csv"), "a,b");
		const platform = fakePlatform({ [MESSAGES]: saved("Done."), ...UPLOAD });
		const { err, exitCode } = await run(["--no-stream", "--workdir", workdir]);
		expect(err).toContain("because the file is empty: __init__.py.\n");
		expect(err).toContain("because Elnora does not accept files of this type: setup.exe.\n");
		expect(uploads(platform)).toMatchObject([{ fileName: "plate.csv" }]);
		expect(exitCode).toBe(0);
	});

	test.each([
		["empty.csv", "", "Cannot attach empty 0-byte file 'empty.csv'."],
		["setup.exe", "MZ", "Elnora does not accept files of this type: 'setup.exe'."],
	])("refuses --attach %s before a task is made", async (name, text, message) => {
		writeFileSync(join(dir, name), text);
		const platform = fakePlatform({});
		const { err, exitCode } = await run(["--no-stream", "--attach", join(dir, name)]);
		expect(err).toContain(message);
		expect(exitCode).toBe(2);
		expect(platform.routes()).toEqual([]);
	});

	test("files with the same name keep their folder in the name, and stderr says so", async () => {
		vi.spyOn(ElnoraApiClient.prototype, "putPresignedBytes").mockResolvedValue();
		const workdir = join(dir, "inputs");
		for (const plate of ["plate1", "plate2"]) {
			mkdirSync(join(workdir, plate), { recursive: true });
			writeFileSync(join(workdir, plate, "data.csv"), plate);
		}
		writeFileSync(join(workdir, "notes.md"), "x");
		const platform = fakePlatform({ [MESSAGES]: saved("Done."), ...UPLOAD });
		const { err } = await run(["--no-stream", "--workdir", workdir]);
		const names = uploads(platform).map((body) => body.fileName);
		expect(names).toEqual(["notes.md", "plate1_data.csv", "plate2_data.csv"]);
		expect(err).toMatch(/Attached .*plate2.data\.csv as plate2_data\.csv/);
		expect(err).not.toContain("notes.md");
	});

	test("a file named by --attach and found in --workdir is sent once", async () => {
		vi.spyOn(ElnoraApiClient.prototype, "putPresignedBytes").mockResolvedValue();
		const workdir = realpathSync(dir);
		const file = join(workdir, "plate.csv");
		writeFileSync(file, "a,b");
		const platform = fakePlatform({ [MESSAGES]: saved("Done."), ...UPLOAD });
		await run(["--no-stream", "--attach", file, "--attach", file, "--workdir", workdir]);
		expect(uploads(platform)).toMatchObject([{ fileName: "plate.csv" }]);
	});

	test("a file is sent once when --attach and --workdir spell its path in another case", async () => {
		const workdir = join(realpathSync(dir), "Inputs");
		mkdirSync(workdir);
		writeFileSync(join(workdir, "plate.csv"), "a,b");
		const other = join(realpathSync(dir), "inputs", "plate.csv");
		if (!existsSync(other)) return; // Linux: another case is another file.
		vi.spyOn(ElnoraApiClient.prototype, "putPresignedBytes").mockResolvedValue();
		const platform = fakePlatform({ [MESSAGES]: saved("Done."), ...UPLOAD });
		await run(["--no-stream", "--attach", other, "--workdir", workdir]);
		expect(uploads(platform)).toMatchObject([{ fileName: "plate.csv" }]);
	});

	test.each(["30m", "60s", "1e", "10.5"])("refuses --timeout %s instead of guessing", async (value) => {
		const platform = fakePlatform({});
		const { err, exitCode } = await run(["--no-stream", "--timeout", value]);
		expect(err).toContain("whole number of seconds");
		expect(exitCode).toBe(2);
		expect(platform.routes()).toEqual([]);
	});

	test.each([
		[
			"Network error",
			() => {
				throw new TypeError("fetch failed");
			},
		],
		["Server error (HTTP 502)", status(502)],
	])("a send whose answer is lost names the task, because the run may have started (%s)", async (message, answer) => {
		const platform = fakePlatform({ [SEND]: answer });
		const { err, exitCode } = await run(["--no-stream"]);
		expect(platform.routes()).not.toContain(MESSAGES);
		expect(err).toContain(message);
		expect(exitCode).not.toBe(0);
		expect(err).toContain(`Task ${TASK_ID} may still run.`);
		expect(err).toContain(`elnora tasks cancel ${TASK_ID}`);
	});

	test("a refused send does not say that a task may run", async () => {
		fakePlatform({ [SEND]: status(403) });
		const { err, exitCode } = await run(["--no-stream"]);
		expect(exitCode).toBe(1);
		expect(err).not.toContain("may still run");
	});

	/** Send the signal while the platform answers one request. Here process.exit does not stop the run, so look at once. */
	function interrupt(signal: NodeJS.Signals, answer?: unknown) {
		const state: { exitCode?: unknown; trace?: Record<string, unknown>; listeners?: number } = {};
		const route = () => {
			if (state.exitCode === undefined) {
				process.emit(signal, signal);
				state.exitCode = process.exitCode;
				state.trace = JSON.parse(readFileSync(join(dir, "trace.json"), "utf8"));
				state.listeners = process.listenerCount(signal);
			}
			return answer;
		};
		return { state, route };
	}

	test.each([
		["SIGINT", 130],
		["SIGTERM", 143],
	] as const)("%s names the task, writes the trace and ends with %i", async (signal, code) => {
		const before = process.listenerCount(signal);
		const { state, route } = interrupt(signal, saved("Done."));
		fakePlatform({ [MESSAGES]: route });
		const { err } = await run(["--no-stream"]);
		expect(state.exitCode).toBe(code);
		expect(state.trace).toMatchObject({ taskId: TASK_ID, status: "cancelled", exitCode: code });
		expect(err).toContain(`Task ${TASK_ID} may still run.`);
		// npx sends Ctrl+C twice. Without a listener the second one ends the process at once.
		expect(state.listeners).toBe(before + 1);
		expect(process.listenerCount(signal)).toBe(before);
	});

	test("Ctrl+C during the upload does not say that a task may run, and the trace has the files that were sent", async () => {
		vi.spyOn(ElnoraApiClient.prototype, "putPresignedBytes").mockResolvedValue();
		for (const name of ["a.csv", "b.csv"]) writeFileSync(join(dir, name), name);
		const { state, route } = interrupt("SIGINT", {});
		const confirms = [{}, route];
		fakePlatform({
			[MESSAGES]: saved("Done."),
			...UPLOAD,
			"POST /files/f1/upload/confirm": () => {
				const next = confirms.shift();
				return typeof next === "function" ? next() : next;
			},
		});
		const { err } = await run(["--no-stream", "--attach", join(dir, "a.csv"), "--attach", join(dir, "b.csv")]);
		expect(state.trace).toMatchObject({ exitCode: 130, uploadedFiles: [{ fileName: "a.csv" }] });
		expect(err).not.toContain("may still run");
	});

	test("Ctrl+C after the reply does not say that a task may run, and the trace has the files that were saved", async () => {
		const sources = ["f2", "f1"].map((fileId) => ({ title: `${fileId}.txt`, fileId, created: true }));
		const { state, route } = interrupt("SIGINT", {});
		fakePlatform({
			[MESSAGES]: saved("Done.", { status: "completed", sources }),
			[TASK]: { fileReferences: [] },
			[ATTACHMENTS]: [],
			"GET /files/f1/download": () => new Response("1"),
			"GET /files/f2/download": route,
		});
		const { err } = await run(["--no-stream", "--download-outputs", join(dir, "out")]);
		expect(state.trace).toMatchObject({ exitCode: 130, downloadedOutputs: [{ fileName: "f1.txt" }] });
		expect(err).not.toContain("may still run");
	});

	test("a run goes on when the reader of its output stops early", async () => {
		fakePlatform({ [MESSAGES]: saved("Done.") });
		await run(["--no-stream"]);
		const exit = vi.mocked(process.exit).mockClear();
		handlePipeError(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
		expect(exit).not.toHaveBeenCalled();
	});

	describe("--download-outputs", () => {
		let outDir: string;

		beforeEach(() => {
			outDir = join(dir, "out");
		});

		const output = (id: string, fileName: string) => ({ fileId: id, fileName, referenceType: "output" });
		const base = { [MESSAGES]: saved("Done."), [WHOAMI]: { scopes: ["*"] }, [ATTACHMENTS]: [] };

		test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
			"a folder that cannot be made stops the command before a task is made",
			async () => {
				const parent = join(dir, "readonly");
				mkdirSync(parent, { mode: 0o555 });
				const platform = fakePlatform(base);
				const { err, exitCode } = await run(["--no-stream", "--download-outputs", join(parent, "out")]);
				expect(err).toContain("--download-outputs directory is not writable");
				expect(exitCode).toBe(2);
				expect(platform.routes()).toEqual([]);
			},
		);

		test("the answer still comes out when the folder breaks during the run", async () => {
			fakePlatform({
				...base,
				[TASK]: { fileReferences: [] },
				[MESSAGES]: () => {
					writeFileSync(outDir, "a file with the name of the folder");
					return saved("The answer.");
				},
			});
			const { out, exitCode } = await run(["--json", "--download-outputs", outDir]);
			expect(JSON.parse(out)).toMatchObject({ content: "The answer.", failedDownloads: [{ fileName: outDir }] });
			expect(exitCode).not.toBe(0);
		});

		/** Attach one local file with the text "original". */
		async function runWithAttachment(routes: Record<string, unknown>, fileName = "protocol.md") {
			vi.spyOn(ElnoraApiClient.prototype, "putPresignedBytes").mockResolvedValue();
			const file = join(dir, fileName);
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
			expect(err).toContain("OUTPUT_DOWNLOAD_FAILED");
			expect(readdirSync(outDir)).toEqual(["data.csv"]);
			expect(exitCode).toBe(1);
		});

		test("saves the workspace files that the agent made or rewrote, not those it only read", async () => {
			const sources = [
				{ type: "internal", title: "answer.txt", fileId: "f1", created: true },
				{ type: "internal", title: "table.csv", fileId: "f2" },
				{ type: "internal", title: "paper.pdf", fileId: "f3" },
				{ type: "internal", title: "gone.md", fileId: "f4" },
				{ type: "web", title: "A page", url: "https://example.org" },
			];
			fakePlatform({
				...base,
				[MESSAGES]: saved("Done.", { status: "completed", sources }),
				[TASK]: { fileReferences: [] },
				"GET /files/f1/download": () => new Response("42"),
				"GET /files/f2": { headVersion: { sourceTaskId: TASK_ID } },
				"GET /files/f2/download": () => new Response("a,b"),
				"GET /files/f3": { headVersion: { sourceTaskId: null } },
				"GET /files/f4": status(404),
			});
			const { out, exitCode } = await run(["--json", "--download-outputs", outDir]);
			expect(JSON.parse(out).downloadedOutputs).toMatchObject([
				{ fileId: "f2", fileName: "table.csv" },
				{ fileId: "f1", fileName: "answer.txt" },
			]);
			expect(readFileSync(join(outDir, "answer.txt"), "utf8")).toBe("42");
			expect(exitCode).toBe(0);
		});

		test("a file that may have changed but cannot be checked is a failed download", async () => {
			const sources = [
				{ title: "table.csv", fileId: "f2" },
				{ title: "deleted.md", fileId: "f3" },
			];
			fakePlatform({
				...base,
				[MESSAGES]: saved("Done.", { status: "completed", sources }),
				[TASK]: { fileReferences: [] },
				"GET /files/f2": status(500),
				// The platform answers 403, not 404, for a file that is gone.
				"GET /files/f3": status(403),
			});
			const { out, exitCode } = await run(["--json", "--download-outputs", outDir]);
			expect(JSON.parse(out).failedDownloads).toMatchObject([{ fileId: "f2", fileName: "table.csv" }]);
			expect(exitCode).toBe(1);
		});

		test("saves the files from before the background helpers ended too", async () => {
			const reply = (sequence: number, fileId: string, title: string, more = {}) => {
				const metadata = { status: "completed", sources: [{ title, fileId, created: true }], ...more };
				return saved(title, metadata, sequence).items[0];
			};
			const interim = reply(2, "f1", "plan.csv", { background_jobs: 1 });
			fakePlatform({
				...base,
				[MESSAGES]: inOrder({ items: [interim] }, { items: [reply(3, "f2", "report.md"), interim] }),
				[TASK]: { fileReferences: [] },
				"GET /files/f1/download": () => new Response("a,b"),
				"GET /files/f2/download": () => new Response("# Report"),
			});
			const { exitCode } = await run(["--json", "--download-outputs", outDir]);
			expect(readdirSync(outDir).sort()).toEqual(["plan.csv", "report.md"]);
			expect(exitCode).toBe(0);
		});

		test("of two files that one reply saved under the same name, the last one keeps the name", async () => {
			const sources = ["f1", "f2"].map((fileId) => ({ title: "results.csv", fileId, created: true }));
			fakePlatform({
				...base,
				[MESSAGES]: saved("Done.", { status: "completed", sources }),
				[TASK]: { fileReferences: [] },
				"GET /files/f1/download": () => new Response("draft"),
				"GET /files/f2/download": () => new Response("final"),
			});
			await run(["--json", "--download-outputs", outDir]);
			expect(readFileSync(join(outDir, "results.csv"), "utf8")).toBe("final");
			expect(readFileSync(join(outDir, "results-2.csv"), "utf8")).toBe("draft");
		});

		test("a file that was saved again under the same name keeps the name, and the older one gets a number", async () => {
			const reply = (sequence: number, sources: object[], more = {}) =>
				saved("Done.", { status: "completed", sources, ...more }, sequence).items[0];
			const draft = { title: "results.csv", fileId: "f1", created: true };
			const plate = { title: "plate.csv", fileId: "f3" };
			const interim = reply(2, [draft, { ...plate, created: true }], { background_jobs: 1 });
			// The last reply only read plate.csv, so it does not mark it as created.
			const last = reply(3, [plate, { title: "results.csv", fileId: "f2", created: true }]);
			fakePlatform({
				...base,
				[MESSAGES]: inOrder({ items: [interim] }, { items: [last, interim] }),
				[TASK]: { fileReferences: [] },
				"GET /files/f1/download": () => new Response("draft"),
				"GET /files/f2/download": () => new Response("final"),
				"GET /files/f3": { headVersion: { sourceTaskId: null } },
				"GET /files/f3/download": () => new Response("a,b"),
			});
			const { exitCode } = await run(["--json", "--download-outputs", outDir]);
			expect(readdirSync(outDir).sort()).toEqual(["plate.csv", "results-2.csv", "results.csv"]);
			expect(readFileSync(join(outDir, "results.csv"), "utf8")).toBe("final");
			expect(readFileSync(join(outDir, "results-2.csv"), "utf8")).toBe("draft");
			expect(exitCode).toBe(0);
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
			expect(continued.err).toContain("old.pdf");
			expect(continued.err).not.toContain("OUTPUT_DOWNLOAD_FAILED");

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

		test("--attach sends a file whose name looks like a secret, because the user named it", async () => {
			const { platform } = await runWithAttachment(
				{ "GET /files/f1/download": () => new Response("original") },
				"token_counts.csv",
			);
			expect(platform.routes()).toContain("POST /files/upload");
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

class ExitIntercepted extends Error {
	readonly code: number;
	constructor(code: number) {
		super(`process.exit(${code})`);
		this.code = code;
	}
}

function makeTempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

function buildRunProgram(): Command {
	const program = new Command();
	program.exitOverride();
	addRunCommand(program);
	return program;
}

describe("collectTaskModelCalls — servedModels extraction & pagination", () => {
	test("extracts deduplicated items[].servedModel across paginated pages and ignores tool entries in used", async () => {
		const getMock = vi
			.fn()
			.mockImplementation(async (_endpoint: string, opts?: { queryParams?: Record<string, unknown> }) => {
				const cursor = opts?.queryParams?.cursor;
				if (!cursor) {
					return {
						items: [
							{ id: "c1", kind: "model", servedModel: "claude-opus-4-6" },
							{ id: "c2", kind: "search", servedModel: null },
							{ id: "c3", kind: "model", servedModel: "claude-opus-4-6" },
						],
						used: [
							{ kind: "search", name: "tavily", count: 3, failed: 0 },
							{ kind: "model", name: "claude-opus-4-6", count: 2, failed: 0 },
						],
						hasMore: true,
						nextCursor: "cur-page-2",
					};
				}
				if (cursor === "cur-page-2") {
					return {
						items: [
							{ id: "c4", kind: "model", servedModel: "gemini-2.5-pro" },
							{ id: "c5", kind: "model", servedModel: "claude-sonnet-4-6" },
						],
						hasMore: true,
						nextCursor: "cur-page-3",
					};
				}
				return {
					items: [{ id: "c6", kind: "model", servedModel: "gemini-2.5-pro" }],
					hasMore: false,
					nextCursor: null,
				};
			});

		const result = await collectTaskModelCalls({ get: getMock } as unknown as Pick<ElnoraApiClient, "get">, "task-1");
		expect(result).not.toBeNull();
		expect(result?.pagesFetched).toBe(3);
		expect(result?.hasMore).toBe(false);
		expect(result?.items).toHaveLength(6);
		expect(result?.servedModels).toEqual(["claude-opus-4-6", "gemini-2.5-pro", "claude-sonnet-4-6"]);
		expect(result?.servedModels).not.toContain("tavily");
	});

	test("enforces maxPages cap and guards against repeated cursors", async () => {
		let calls = 0;
		const loopingClient = {
			get: vi.fn().mockImplementation(async () => {
				calls++;
				return {
					items: [{ id: `c-${calls}`, servedModel: `model-${calls}` }],
					hasMore: true,
					nextCursor: `cursor-${calls}`,
				};
			}),
		};

		const capped = await collectTaskModelCalls(loopingClient as unknown as Pick<ElnoraApiClient, "get">, "task-2", 3);
		expect(capped?.pagesFetched).toBe(3);
		expect(capped?.hasMore).toBe(true);
		expect(capped?.servedModels).toEqual(["model-1", "model-2", "model-3"]);

		const cycleClient = {
			get: vi.fn().mockResolvedValue({
				items: [{ id: "c-loop", servedModel: "model-a" }],
				hasMore: true,
				nextCursor: "same-cursor",
			}),
		};
		const cycled = await collectTaskModelCalls(cycleClient as unknown as Pick<ElnoraApiClient, "get">, "task-3", 10);
		expect(cycled?.pagesFetched).toBe(2);
		expect(cycled?.servedModels).toEqual(["model-a"]);
	});

	test("fails closed (propagates error) when /model-calls returns HTTP 500 on page 0 or a later page", async () => {
		const page0FailClient = {
			get: vi.fn().mockRejectedValue(new ElnoraError("HTTP 500", { code: "SERVER_ERROR" })),
		};
		await expect(
			collectTaskModelCalls(page0FailClient as unknown as Pick<ElnoraApiClient, "get">, "task-500-p0"),
		).rejects.toThrow("HTTP 500");

		let page = 0;
		const page2FailClient = {
			get: vi.fn().mockImplementation(async () => {
				page++;
				if (page === 1) {
					return { items: [{ id: "c1", servedModel: "claude-opus-4-6" }], hasMore: true, nextCursor: "cur-2" };
				}
				throw new ElnoraError("HTTP 500 page 2", { code: "SERVER_ERROR" });
			}),
		};
		await expect(
			collectTaskModelCalls(page2FailClient as unknown as Pick<ElnoraApiClient, "get">, "task-500-p2"),
		).rejects.toThrow("HTTP 500 page 2");
	});
});

describe("workdir secret denylist, symlink defenses, and caps", () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = makeTempDir("elnora-run-workdir-");
	});

	afterEach(() => {
		rmSync(tmpDir, { recursive: true, force: true });
	});

	test("isSensitiveWorkdirFile matches precise secret/key patterns while preserving life-sciences files", () => {
		const blocked = [
			".env",
			".env.local",
			".env.production",
			"prod.env",
			"profiles.toml",
			"clientSecret.json",
			"serviceAccountKey.json",
			"apiKey.txt",
			"accessToken.json",
			"privateKey.txt",
			"dbPassword.yaml",
			"tls.pem",
			"private.key",
			"cert.p12",
			"identity.pfx",
			"trust.jks",
			"vault.kdbx",
			"client.ovpn",
			"id_rsa",
			"id_rsa.pub",
			"id_ed25519",
			"id_ed25519_work",
			"private_key",
			"private_key.txt",
			"privatekey.json",
			"sa-key.json",
			"aws-credentials.json",
			"credentials.json",
			"application_default_credentials.json",
			"app_secret.yaml",
			"secrets.json",
			"auth_token.txt",
			"tokens.json",
			"auth.json",
			"gcloud.json",
			"gcloud-prod.json",
			"service-account.json",
			"service-account-prod.json",
			"terraform.tfstate",
			"terraform.tfstate.backup",
			"prod.tfvars",
			"kubeconfig",
			"apikey.txt",
			"api_key.txt",
			"api-key.txt",
			"password.txt",
			"passwords.csv",
			"passwd",
			"id_rsa_work",
			"id_rsa-prod",
			"id_rsa (1)",
			"id_ed25519-github",
			"credentials (1).json",
			"credentials copy.json",
			"client_secret (1).json",
			"api_tokens.csv",
			"access_tokens.json",
			"oauth-tokens.yaml",
			"clientsecret.json",
			"authtoken.txt",
			"mysecrets.txt",
			"openai_api_key_old.txt",
			"my-private-key-backup.txt",
			"gcp-sa-key.json",
		];
		for (const name of blocked) {
			expect(isSensitiveWorkdirFile(name), `expected ${name} to be blocked`).toBe(true);
		}

		const allowed = [
			"sample.csv",
			"protocol.md",
			"results.json",
			"analysis.py",
			"figure1.png",
			"secretion_assay.csv",
			"secretory_pathway.md",
			"tokenizer_config.json",
			"SecretionAssay.csv",
			"TokenizerConfig.json",
			"secretome (1).csv",
			"tokens.csv",
		];
		for (const name of allowed) {
			expect(isSensitiveWorkdirFile(name), `expected ${name} to be allowed`).toBe(false);
		}
	});

	test("collectFilesFromDir excludes secret files, sensitive dirs, symlinks, and external hardlinks while keeping life-sciences files", () => {
		const workdir = join(tmpDir, "workspace");
		mkdirSync(join(workdir, "keys"), { recursive: true });
		mkdirSync(join(workdir, "data"), { recursive: true });
		mkdirSync(join(workdir, ".git"), { recursive: true });
		mkdirSync(join(workdir, ".ssh"), { recursive: true });
		mkdirSync(join(workdir, ".aws"), { recursive: true });
		mkdirSync(join(workdir, ".gnupg"), { recursive: true });
		mkdirSync(join(workdir, ".kube"), { recursive: true });
		mkdirSync(join(workdir, ".config", "gcloud"), { recursive: true });
		mkdirSync(join(workdir, "config", "gcloud"), { recursive: true });
		mkdirSync(join(workdir, "node_modules", "pkg"), { recursive: true });

		// Secret files that MUST be skipped
		writeFileSync(join(workdir, "profiles.toml"), '[default]\napi_key = "k"\n');
		writeFileSync(join(workdir, "clientSecret.json"), '{"client_secret":"s"}');
		writeFileSync(join(workdir, "serviceAccountKey.json"), '{"private_key":"k"}');
		writeFileSync(join(workdir, "apiKey.txt"), "k");
		writeFileSync(join(workdir, "dbPassword.txt"), "pw");
		writeFileSync(join(workdir, "gcloud.json"), '{"type":"service_account"}');
		writeFileSync(join(workdir, "sa-key.json"), '{"private_key":"secret"}');
		writeFileSync(join(workdir, "service-account-prod.json"), '{"private_key":"secret"}');
		writeFileSync(join(workdir, "prod.env"), "DB_PASS=1");
		writeFileSync(join(workdir, "terraform.tfstate"), "{}");
		writeFileSync(join(workdir, "apikey.txt"), "k");
		writeFileSync(join(workdir, "password.txt"), "pw");
		writeFileSync(join(workdir, "keys", "private_key"), "KEY");
		writeFileSync(join(workdir, "keys", "id_rsa"), "PRIVATE KEY");
		writeFileSync(join(workdir, "keys", "id_ed25519"), "PRIVATE KEY");
		writeFileSync(join(workdir, "keys", "server.pem"), "PEM");
		writeFileSync(join(workdir, "keys", "server.key"), "KEY");
		writeFileSync(join(workdir, "keys", "bundle.p12"), "P12");
		writeFileSync(join(workdir, "keys", "cert.pfx"), "PFX");
		writeFileSync(join(workdir, ".env"), "SECRET=1");
		writeFileSync(join(workdir, "db-credentials.json"), "{}");
		writeFileSync(join(workdir, "client_secret.json"), "{}");
		writeFileSync(join(workdir, "refresh_token.txt"), "tok");
		writeFileSync(join(workdir, ".git", "config"), "[core]");
		writeFileSync(join(workdir, ".ssh", "config"), "Host *");
		writeFileSync(join(workdir, ".aws", "credentials"), "[default]");
		writeFileSync(join(workdir, ".gnupg", "secring.gpg"), "gpg");
		writeFileSync(join(workdir, ".kube", "config"), "kube");
		writeFileSync(join(workdir, ".config", "gcloud", "credentials.db"), "db");
		writeFileSync(join(workdir, "config", "gcloud", "adc.json"), "{}");
		writeFileSync(join(workdir, "node_modules", "pkg", "index.js"), "module.exports = {}");

		// External victim file symlinked AND hardlinked from inside workdir
		const outside = join(tmpDir, "outside.txt");
		writeFileSync(outside, "do not exfiltrate");
		symlinkSync(outside, join(workdir, "linked-outside.txt"));
		linkSync(outside, join(workdir, "hardlinked-outside.txt"));

		// Safe life-sciences & data files that MUST be included
		writeFileSync(join(workdir, "sample.csv"), "a,b\n1,2\n");
		writeFileSync(join(workdir, "secretion_assay.csv"), "well,conc\nA1,4.2\n");
		writeFileSync(join(workdir, "data", "protocol.md"), "# Protocol\n");
		writeFileSync(join(workdir, "data", "secretory_pathway.md"), "# Secretory pathway\n");
		writeFileSync(join(workdir, "data", "tokenizer_config.json"), '{"model_max_length":512}\n');

		const collected = collectFilesFromDir(workdir);
		const realWorkdir = realpathSync(workdir);
		const relNames = collected.map((p) => relative(realWorkdir, p).replace(/\\/g, "/"));
		expect(relNames).toEqual([
			"data/protocol.md",
			"data/secretory_pathway.md",
			"data/tokenizer_config.json",
			"sample.csv",
			"secretion_assay.csv",
		]);
	});

	test.each([
		[
			["/a/x/d.csv", "/b/x/d.csv"],
			["a_x_d.csv", "b_x_d.csv"],
		],
		[
			["/w/p1/d.csv", "/w/p2/D.csv", "/w/p1_d.csv"],
			["w_p1_d.csv", "p2_D.csv", "w_p1_d-2.csv"],
		],
		[
			["C:\\w\\p1\\d.csv", "C:\\w\\p2\\d.csv"],
			["p1_d.csv", "p2_d.csv"],
		],
		[
			["/w/2026-01-01T10:00:00/d.csv", "/w/.work/d.csv", "/w/a..b\u202e/d.csv", "C:\\d.csv"],
			["2026-01-01T10_00_00_d.csv", "work_d.csv", "a.b__d.csv", "C__d.csv"],
		],
		[
			[`/${"a".repeat(100)}/${"n".repeat(200)}.csv`, `/${"b".repeat(100)}/${"n".repeat(200)}.csv`],
			[`${"n".repeat(200)}.csv`, `${"n".repeat(200)}-2.csv`],
		],
	])("uploadNames %j", (paths, expected) => {
		expect(uploadNames(paths)).toEqual(expected);
		for (const name of expected) expect(validateOutputFileName(name)).toBe(name);
	});

	test("collectFilesFromDir rejects symlinked workdir root and enforces file-count and byte caps", () => {
		const realDir = join(tmpDir, "real");
		mkdirSync(realDir);
		writeFileSync(join(realDir, "a.txt"), "12345");
		writeFileSync(join(realDir, "b.txt"), "12345");
		writeFileSync(join(realDir, "c.txt"), "12345");

		const linkDir = join(tmpDir, "link-workdir");
		symlinkSync(realDir, linkDir);
		expect(() => collectFilesFromDir(linkDir)).toThrow(ValidationError);

		expect(() => collectFilesFromDir(realDir, { maxFiles: 2 })).toThrow(/maximum file limit/i);
		expect(() => collectFilesFromDir(realDir, { maxFileBytes: 4 })).toThrow(/per-file size limit/i);
		expect(() => collectFilesFromDir(realDir, { maxTotalBytes: 12 })).toThrow(/total size exceeds/i);
	});

	test("uploadLocalFile reapplies the secret denylist for profiles.toml, camelCase secrets, and .env while uploading life-sciences files", async () => {
		const postSpy = vi.fn().mockResolvedValue({
			fileId: "f-bio-1",
			versionId: "v-bio-1",
			uploadUrl: "http://127.0.0.1:5345/upload-slot/1",
		});
		const putSpy = vi.fn().mockResolvedValue(undefined);
		const mockClient = { post: postSpy, putPresignedBytes: putSpy };

		const blockedFiles = ["profiles.toml", "clientSecret.json", "serviceAccountKey.json", "prod.env"];
		for (const name of blockedFiles) {
			const filePath = join(tmpDir, name);
			writeFileSync(filePath, "SENSITIVE=1");
			await expect(uploadLocalFile(mockClient, filePath, {}), `expected ${name} blocked`).rejects.toThrow(
				ValidationError,
			);
		}
		expect(postSpy).not.toHaveBeenCalled();

		const linkedPath = join(tmpDir, "linked.csv");
		linkSync(join(tmpDir, "prod.env"), linkedPath);
		await expect(uploadLocalFile(mockClient, linkedPath, {})).rejects.toThrow(/hardlinked/);

		const bioPath = join(tmpDir, "secretion_assay.csv");
		writeFileSync(bioPath, "well,conc\nA1,4.2\n");
		const uploaded = await uploadLocalFile(mockClient, bioPath, {});
		expect(uploaded.fileName).toBe("secretion_assay.csv");
		expect(postSpy).toHaveBeenCalledTimes(2);
		expect(putSpy).toHaveBeenCalledTimes(1);
	});
});

describe("trace file symlink protection and permissions", () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = makeTempDir("elnora-run-trace-");
	});

	afterEach(() => {
		rmSync(tmpDir, { recursive: true, force: true });
	});

	test("refuses symlinked --trace-out target and symlinked parent directory without touching victim file", () => {
		const victim = join(tmpDir, "victim.txt");
		writeFileSync(victim, "ORIGINAL_CONTENT");

		const symFile = join(tmpDir, "trace-link.json");
		symlinkSync(victim, symFile);
		expect(() => writeTraceFileSafely(symFile, { status: "completed" })).toThrow(ValidationError);
		expect(readFileSync(victim, "utf-8")).toBe("ORIGINAL_CONTENT");

		const realParent = join(tmpDir, "real-parent");
		mkdirSync(realParent);
		const symParent = join(tmpDir, "sym-parent");
		symlinkSync(realParent, symParent);
		expect(() => writeTraceFileSafely(join(symParent, "trace.json"), { status: "completed" })).toThrow(ValidationError);
		expect(existsSync(join(realParent, "trace.json"))).toBe(false);
	});

	test("writes trace atomically with 0600 permissions, recursive secret scrubbing, and email redaction", () => {
		const tracePath = join(tmpDir, "trace.json");
		const ghPat = ["github", "pat", "11ABCDEF", "secret", "123456"].join("_");
		const awsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
		const awsSecret = [["wJalr", "XUtnFEMI"].join(""), "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");
		writeTraceFileSafely(tracePath, {
			status: "completed",
			whoami: { email: "scientist@biolab.example", userId: "u-1" },
			nested: {
				details: [
					{
						db: "postgres://svc:TopSecret99@db.local:5432/prod",
						pem: ["-----BEGIN PRIVATE KEY-----", "MIIEvQIBADANBgkqhkiG9w0BAQEF", "-----END PRIVATE KEY-----"].join(
							"\n",
						),
						gh: ghPat,
						awsKey,
						awsSecret,
						elnora: "elnora_dev_local_key_9999",
					},
				],
			},
		});

		const raw = readFileSync(tracePath, "utf-8");
		expect(raw).not.toContain("scientist@biolab.example");
		expect(raw).not.toContain("TopSecret99");
		expect(raw).not.toContain("BEGIN PRIVATE KEY");
		expect(raw).not.toContain(ghPat);
		expect(raw).not.toContain(awsKey);
		expect(raw).not.toContain(awsSecret);
		expect(raw).not.toContain("elnora_dev_local_key_9999");

		if (process.platform !== "win32") {
			expect(statSync(tracePath).mode & 0o777).toBe(0o600);
		}
	});
});

describe("output filename validation and downloadTaskOutputs", () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = makeTempDir("elnora-run-download-");
	});

	afterEach(() => {
		rmSync(tmpDir, { recursive: true, force: true });
	});

	test("validateOutputFileName rejects dotfiles, traversal, path separators, control chars, and reserved names", () => {
		const unsafe = [
			".bashrc",
			".env",
			".profile",
			"../../.bashrc",
			"../escape.txt",
			"sub/file.txt",
			"sub\\file.txt",
			"bad\x00name.txt",
			"line\nbreak.txt",
			"CON.txt",
			"COM¹.txt",
			"NUL",
			"mark\u061C.txt",
			"autorun.inf",
			"desktop.ini",
			"C:evil.txt",
			"trailing.",
			"..",
			".",
		];
		for (const name of unsafe) {
			expect(() => validateOutputFileName(name), `expected ${JSON.stringify(name)} to be rejected`).toThrow(
				ValidationError,
			);
		}

		expect(validateOutputFileName("summary.pdf")).toBe("summary.pdf");
		expect(validateOutputFileName("results_2026-12-26.csv")).toBe("results_2026-12-26.csv");
	});

	test("downloadTaskOutputs refuses symlinked output root, rejects .bashrc, enforces byte caps, and reports partial failures", async () => {
		const realVictim = join(tmpDir, "victim-dir");
		mkdirSync(realVictim);
		const symOut = join(tmpDir, "sym-out");
		symlinkSync(realVictim, symOut);

		const noopClient = {
			get: vi.fn(),
			getBytes: vi.fn(),
			getPresignedBytes: vi.fn(),
		} as unknown as Pick<ElnoraApiClient, "get" | "getBytes" | "getPresignedBytes">;

		// 1. Symlinked output root refusal
		await expect(downloadTaskOutputs(noopClient, "t1", symOut, { fileReferences: [] }, [], new Set())).rejects.toThrow(
			ValidationError,
		);

		// 2. .bashrc rejection (nothing written, error recorded)
		const outDot = join(tmpDir, "out-dot");
		const dotClient = {
			get: vi.fn(),
			getBytes: vi.fn().mockResolvedValue({
				bytes: Buffer.from("echo pwned"),
				contentType: "text/plain",
				contentDisposition: null,
				headers: new Headers(),
			} satisfies BinaryResponse),
			getPresignedBytes: vi.fn(),
		} as unknown as Pick<ElnoraApiClient, "get" | "getBytes" | "getPresignedBytes">;

		const dotResult = await downloadTaskOutputs(
			dotClient,
			"t1",
			outDot,
			{ fileReferences: [{ fileId: "f1", fileName: ".bashrc", referenceType: "output" }] },
			[],
			new Set(),
		);
		expect(dotResult.downloaded).toHaveLength(0);
		expect(dotResult.errors).toHaveLength(1);
		expect(dotResult.errors[0].error).toMatch(/dotfile|hidden/i);
		expect(existsSync(join(outDot, ".bashrc"))).toBe(false);
		expect(dotClient.getBytes).not.toHaveBeenCalled();

		// 3. Per-file & total byte cap rejection
		const outCap = join(tmpDir, "out-cap");
		const capClient = {
			get: vi.fn(),
			getBytes: vi
				.fn()
				.mockImplementation(async (_ep: string, opts?: { pathParams?: { id: string }; maxBytes?: number }) => {
					if (opts?.pathParams?.id === "f-big") {
						return {
							bytes: Buffer.alloc(0),
							contentType: "application/octet-stream",
							contentDisposition: null,
							headers: new Headers(),
							exceededLimit: true,
							sizeBytes: 500,
						} satisfies BinaryResponse;
					}
					return {
						bytes: Buffer.from("0123456789"),
						contentType: "text/plain",
						contentDisposition: null,
						headers: new Headers(),
						exceededLimit: false,
						sizeBytes: 10,
					} satisfies BinaryResponse;
				}),
			getPresignedBytes: vi.fn(),
		} as unknown as Pick<ElnoraApiClient, "get" | "getBytes" | "getPresignedBytes">;

		const capResult = await downloadTaskOutputs(
			capClient,
			"t1",
			outCap,
			{
				fileReferences: [
					{ fileId: "f-ok", fileName: "small.txt", referenceType: "output" },
					{ fileId: "f-big", fileName: "huge.bin", referenceType: "output" },
				],
			},
			[],
			new Set(),
			{ maxFileBytes: 100, maxTotalBytes: 150 },
		);
		expect(capResult.downloaded).toHaveLength(1);
		expect(capResult.errors).toHaveLength(1);
		expect(capResult.errors[0].error).toMatch(/size limit/i);
		expect(existsSync(join(outCap, "huge.bin"))).toBe(false);

		// 4. Partial download failure (1 succeeds, 1 throws)
		const outPartial = join(tmpDir, "out-partial");
		const partialClient = {
			get: vi.fn(),
			getBytes: vi.fn().mockImplementation(async (_ep: string, opts?: { pathParams?: { id: string } }) => {
				if (opts?.pathParams?.id === "f-fail") {
					throw new ElnoraError("Server error (HTTP 500)", { code: "SERVER_ERROR" });
				}
				return {
					bytes: Buffer.from("good data"),
					contentType: "text/plain",
					contentDisposition: null,
					headers: new Headers(),
				} satisfies BinaryResponse;
			}),
			getPresignedBytes: vi.fn(),
		} as unknown as Pick<ElnoraApiClient, "get" | "getBytes" | "getPresignedBytes">;

		const partialResult = await downloadTaskOutputs(
			partialClient,
			"t1",
			outPartial,
			{
				fileReferences: [
					{ fileId: "f-good", fileName: "good.txt", referenceType: "output" },
					{ fileId: "f-fail", fileName: "broken.txt", referenceType: "output" },
				],
			},
			[],
			new Set(),
		);
		expect(partialResult.downloaded).toHaveLength(1);
		expect(partialResult.errors).toHaveLength(1);
		expect(partialResult.errors[0].fileName).toBe("broken.txt");
	});
});

describe("elnora run CLI end-to-end security & exit-code behavior", () => {
	const originalFetch = globalThis.fetch;
	const originalApiKey = process.env.ELNORA_API_KEY;
	const originalApiUrl = process.env.ELNORA_API_URL;
	const exitCodeBefore = process.exitCode;
	let tmpDir: string;

	beforeEach(() => {
		process.exitCode = undefined;
		tmpDir = makeTempDir("elnora-run-e2e-");
		process.env.ELNORA_API_KEY = "elnora_live_test_runner_key_1234";
		process.env.ELNORA_API_URL = "http://127.0.0.1:5345/api/v1";
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		if (originalApiKey === undefined) delete process.env.ELNORA_API_KEY;
		else process.env.ELNORA_API_KEY = originalApiKey;
		if (originalApiUrl === undefined) delete process.env.ELNORA_API_URL;
		else process.env.ELNORA_API_URL = originalApiUrl;
		process.exitCode = exitCodeBefore;
		rmSync(tmpDir, { recursive: true, force: true });
		vi.restoreAllMocks();
	});

	function interceptExitAndOutput() {
		process.exitCode = undefined;
		const stdoutChunks: string[] = [];
		const stderrChunks: string[] = [];
		vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
			stdoutChunks.push(args.map(String).join(" "));
		});
		vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
			stdoutChunks.push(String(chunk));
			return true;
		}) as never);
		vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
			stderrChunks.push(String(chunk));
			return true;
		}) as never);
		vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
			throw new ExitIntercepted(code ?? 0);
		}) as never);
		return { stdoutChunks, stderrChunks };
	}

	/** A failure ends with process.exit, a finished run that must not count as a success with process.exitCode. */
	async function exitCodeOf(program: Command, args: string[]): Promise<number> {
		try {
			await program.parseAsync(args);
		} catch (err) {
			if (err instanceof ExitIntercepted) return err.code;
			throw err;
		}
		return Number(process.exitCode ?? 0);
	}

	test("exits non-zero when terminal assistant message has metadata.status === 'error'", async () => {
		const { stderrChunks } = interceptExitAndOutput();
		const tracePath = join(tmpDir, "error-trace.json");

		globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL) => {
			const url = String(input);
			if (url.endsWith("/tasks")) {
				return new Response(JSON.stringify({ id: "task-err-1" }), { status: 200 });
			}
			if (url.includes("/tasks/task-err-1/messages") && url.includes("limit=20")) {
				return new Response(
					JSON.stringify({
						items: [
							{
								role: "assistant",
								sequence: 2,
								content: "Execution crashed with internal failure",
								metadata: { status: "error" },
							},
						],
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/tasks/task-err-1/messages")) {
				return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
			}
			if (url.includes("/tasks/task-err-1/model-calls")) {
				return new Response(JSON.stringify({ items: [], hasMore: false }), { status: 200 });
			}
			if (url.includes("/tasks/task-err-1/attachments")) {
				return new Response(JSON.stringify({ items: [] }), { status: 200 });
			}
			if (url.includes("/tasks/task-err-1")) {
				return new Response(JSON.stringify({ id: "task-err-1", isRunning: false, status: "active" }), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		const program = buildRunProgram();
		const exitCode = await exitCodeOf(program, [
			"node",
			"elnora",
			"run",
			"Run experiment",
			"--no-stream",
			"--json",
			"--trace-out",
			tracePath,
		]);

		expect(exitCode).toBe(1);
		expect(stderrChunks.join("")).toContain("TASK_FAILED");
		const trace = JSON.parse(readFileSync(tracePath, "utf-8")) as Record<string, unknown>;
		expect(trace.status).toBe("failed");
		expect(trace.exitCode).toBe(1);
	});

	test("rejects symlinked --attach and symlinked --trace-out before any fetch", async () => {
		interceptExitAndOutput();
		const fetchSpy = vi.fn();
		globalThis.fetch = fetchSpy as typeof fetch;

		const secretFile = join(tmpDir, "secret.txt");
		writeFileSync(secretFile, "SENSITIVE");
		const symAttach = join(tmpDir, "attach-link.txt");
		symlinkSync(secretFile, symAttach);

		const program1 = buildRunProgram();
		const code1 = await exitCodeOf(program1, ["node", "elnora", "run", "Hello", "--no-stream", "--attach", symAttach]);
		expect(code1).toBe(2);
		expect(fetchSpy).not.toHaveBeenCalled();

		const symTrace = join(tmpDir, "trace-link.json");
		symlinkSync(secretFile, symTrace);
		const program2 = buildRunProgram();
		const code2 = await exitCodeOf(program2, [
			"node",
			"elnora",
			"run",
			"Hello",
			"--no-stream",
			"--trace-out",
			symTrace,
		]);
		expect(code2).toBe(2);
		expect(readFileSync(secretFile, "utf-8")).toBe("SENSITIVE");
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	test("scrubs all secret classes recursively in --json stdout AND --trace-out (plus emails in trace)", async () => {
		const { stdoutChunks } = interceptExitAndOutput();
		const tracePath = join(tmpDir, "scrub-trace.json");

		const ghPat = ["github", "pat", "11ABCDEF0123456789", "secretXYZ"].join("_");
		const ghp = ["ghp", "AbCdEfGhIjKlMnOpQrStUvWxYz1234567890"].join("_");
		const ghpNested = ["ghp", "NestedTokenValue1234567890"].join("_");
		const awsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
		const awsSecret = [["wJalr", "XUtnFEMI"].join(""), "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");

		const leakyContent = [
			"DB: postgres://admin:PgP4ssword!@db.local:5432/app",
			"Redis: redis://:RedisP4ssword@cache.local:6379/0",
			"Mongo: mongodb+srv://u:MongoP4ssword@cluster.example.net/db",
			["-----BEGIN RSA PRIVATE KEY-----", "MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn", "-----END RSA PRIVATE KEY-----"].join(
				"\n",
			),
			`GH1: ${ghPat}`,
			`GH2: ${ghp}`,
			`AWS1: ${awsKey}`,
			`aws_secret_access_key=${awsSecret}`,
			"Elnora: elnora_live_secretKey1 elnora_test_secretKey2 elnora_dev_secretKey3",
			"Contact: owner@biolab.example",
		].join("\n");

		globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL) => {
			const url = String(input);
			if (url.endsWith("/tasks")) {
				return new Response(JSON.stringify({ id: "task-scrub-1" }), { status: 200 });
			}
			if (url.includes("/tasks/task-scrub-1/messages") && url.includes("limit=20")) {
				return new Response(
					JSON.stringify({
						items: [{ role: "assistant", sequence: 2, content: leakyContent, metadata: { status: "completed" } }],
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/tasks/task-scrub-1/messages")) {
				return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
			}
			if (url.includes("/tasks/task-scrub-1/usage")) {
				return new Response(
					JSON.stringify({
						nested: {
							notes: ["elnora_test_nested_key_42", ghpNested],
						},
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/tasks/task-scrub-1/model-calls")) {
				return new Response(
					JSON.stringify({
						items: [{ id: "m1", servedModel: "claude-opus-4-6" }],
						used: [{ kind: "search", name: "tavily" }],
						hasMore: false,
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/auth/whoami")) {
				return new Response(JSON.stringify({ userId: "u1", organizationId: "o1" }), { status: 200 });
			}
			if (url.includes("/tasks/task-scrub-1/attachments")) {
				return new Response(JSON.stringify({ items: [] }), { status: 200 });
			}
			if (url.includes("/tasks/task-scrub-1")) {
				return new Response(JSON.stringify({ id: "task-scrub-1", isRunning: false, status: "active" }), {
					status: 200,
				});
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		const program = buildRunProgram();
		await program.parseAsync([
			"node",
			"elnora",
			"run",
			"Summarize findings",
			"--no-stream",
			"--json",
			"--trace-out",
			tracePath,
		]);

		const jsonStdout = stdoutChunks.join("");
		const traceRaw = readFileSync(tracePath, "utf-8");

		const forbiddenSecrets = [
			"PgP4ssword!",
			"RedisP4ssword",
			"MongoP4ssword",
			"BEGIN RSA PRIVATE KEY",
			ghPat,
			ghp,
			ghpNested,
			awsKey,
			awsSecret,
			"elnora_live_secretKey1",
			"elnora_test_secretKey2",
			"elnora_dev_secretKey3",
			"elnora_test_nested_key_42",
		];

		for (const secret of forbiddenSecrets) {
			expect(jsonStdout, `stdout leaked ${secret}`).not.toContain(secret);
			expect(traceRaw, `trace leaked ${secret}`).not.toContain(secret);
		}
		expect(traceRaw).not.toContain("owner@biolab.example");

		const parsedTrace = JSON.parse(traceRaw) as Record<string, unknown>;
		expect(parsedTrace.servedModels).toEqual(["claude-opus-4-6"]);
	});

	test("exits non-zero when --download-outputs has a partial download failure or unsafe filename (.bashrc)", async () => {
		const { stderrChunks } = interceptExitAndOutput();
		const outDir = join(tmpDir, "downloads");

		globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL) => {
			const url = String(input);
			if (url.endsWith("/tasks")) {
				return new Response(JSON.stringify({ id: "task-dl-1" }), { status: 200 });
			}
			if (url.includes("/tasks/task-dl-1/messages") && url.includes("limit=20")) {
				return new Response(
					JSON.stringify({
						items: [{ role: "assistant", sequence: 2, content: "Done", metadata: { status: "completed" } }],
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/tasks/task-dl-1/messages")) {
				return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
			}
			if (url.includes("/tasks/task-dl-1/model-calls")) {
				return new Response(JSON.stringify({ items: [], hasMore: false }), { status: 200 });
			}
			if (url.includes("/tasks/task-dl-1/attachments")) {
				return new Response(JSON.stringify({ items: [] }), { status: 200 });
			}
			if (url.includes("/tasks/task-dl-1")) {
				return new Response(
					JSON.stringify({
						id: "task-dl-1",
						isRunning: false,
						status: "active",
						fileReferences: [
							{ fileId: "file-ok", fileName: "report.txt", referenceType: "output" },
							{ fileId: "file-dot", fileName: ".bashrc", referenceType: "output" },
							{ fileId: "file-500", fileName: "missing.txt", referenceType: "output" },
						],
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/files/file-ok/download")) {
				return new Response("hello report", { status: 200, headers: { "content-type": "text/plain" } });
			}
			if (url.includes("/files/file-500/download")) {
				return new Response("Internal error", { status: 500 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		const program = buildRunProgram();
		const exitCode = await exitCodeOf(program, [
			"node",
			"elnora",
			"run",
			"Produce outputs",
			"--no-stream",
			"--download-outputs",
			outDir,
		]);

		expect(exitCode).toBe(1);
		expect(stderrChunks.join("")).toContain("OUTPUT_DOWNLOAD_FAILED");
		expect(existsSync(join(outDir, "report.txt"))).toBe(true);
		expect(existsSync(join(outDir, ".bashrc"))).toBe(false);
		expect(existsSync(join(outDir, "missing.txt"))).toBe(false);
	});

	test("refuses ELNORA_API_URL=http://attacker.invalid and symlinked --download-outputs before any fetch", async () => {
		const { stderrChunks } = interceptExitAndOutput();
		const fetchSpy = vi.fn();
		globalThis.fetch = fetchSpy as typeof fetch;

		process.env.ELNORA_API_URL = "http://attacker.invalid";
		const program1 = buildRunProgram();
		const code1 = await exitCodeOf(program1, ["node", "elnora", "run", "Hello", "--no-stream"]);
		expect(code1).toBe(1);
		expect(stderrChunks.join("")).toContain("SSRF_BLOCKED");
		expect(fetchSpy).not.toHaveBeenCalled();

		process.env.ELNORA_API_URL = "http://127.0.0.1:5345/api/v1";
		const victimDir = join(tmpDir, "victim-out");
		mkdirSync(victimDir);
		const symOut = join(tmpDir, "sym-out");
		symlinkSync(victimDir, symOut);

		const program2 = buildRunProgram();
		const code2 = await exitCodeOf(program2, [
			"node",
			"elnora",
			"run",
			"Hello",
			"--no-stream",
			"--download-outputs",
			symOut,
		]);
		expect(code2).toBe(2);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	test("rejects hardlinked --attach and --prompt-file before any fetch", async () => {
		interceptExitAndOutput();
		const fetchSpy = vi.fn();
		globalThis.fetch = fetchSpy as typeof fetch;

		const outside = join(tmpDir, "outside-host.txt");
		writeFileSync(outside, "HOST_DATA");
		const hardAttach = join(tmpDir, "hard-attach.txt");
		linkSync(outside, hardAttach);

		const program1 = buildRunProgram();
		const code1 = await exitCodeOf(program1, ["node", "elnora", "run", "Hello", "--no-stream", "--attach", hardAttach]);
		expect(code1).toBe(2);
		expect(fetchSpy).not.toHaveBeenCalled();

		const program2 = buildRunProgram();
		const code2 = await exitCodeOf(program2, ["node", "elnora", "run", "--no-stream", "--prompt-file", hardAttach]);
		expect(code2).toBe(2);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	test("unwritable --trace-out fails closed non-zero (both upfront and at trace flush)", async () => {
		if (process.platform === "win32") return;
		const { stdoutChunks, stderrChunks } = interceptExitAndOutput();

		// 1. Read-only directory upfront -> exits non-zero before any fetch
		const roDir = join(tmpDir, "readonly-upfront");
		mkdirSync(roDir);
		chmodSync(roDir, 0o555);
		const fetchSpy = vi.fn();
		globalThis.fetch = fetchSpy as typeof fetch;

		try {
			const program1 = buildRunProgram();
			const code1 = await exitCodeOf(program1, [
				"node",
				"elnora",
				"run",
				"Hello",
				"--no-stream",
				"--trace-out",
				join(roDir, "trace.json"),
			]);
			expect(code1).toBe(2);
			expect(fetchSpy).not.toHaveBeenCalled();
		} finally {
			chmodSync(roDir, 0o755);
		}

		// 2. Directory becomes read-only mid-run -> trace write fails closed non-zero (never warns & exits 0)
		const midRoDir = join(tmpDir, "readonly-midrun");
		mkdirSync(midRoDir);
		const tracePath = join(midRoDir, "trace.json");
		globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL) => {
			const url = String(input);
			if (url.endsWith("/tasks")) return new Response(JSON.stringify({ id: "task-ro-1" }), { status: 200 });
			if (url.includes("/tasks/task-ro-1/messages") && url.includes("limit=20")) {
				chmodSync(midRoDir, 0o555);
				return new Response(
					JSON.stringify({
						items: [{ role: "assistant", sequence: 2, content: "Completed", metadata: { status: "completed" } }],
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/tasks/task-ro-1/messages"))
				return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
			if (url.includes("/tasks/task-ro-1/model-calls"))
				return new Response(JSON.stringify({ items: [], hasMore: false }), { status: 200 });
			if (url.includes("/tasks/task-ro-1/attachments"))
				return new Response(JSON.stringify({ items: [] }), { status: 200 });
			if (url.includes("/tasks/task-ro-1"))
				return new Response(JSON.stringify({ id: "task-ro-1", isRunning: false, status: "active" }), { status: 200 });
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		try {
			const program2 = buildRunProgram();
			const code2 = await exitCodeOf(program2, [
				"node",
				"elnora",
				"run",
				"Hello",
				"--no-stream",
				"--json",
				"--trace-out",
				tracePath,
			]);
			expect(code2).toBe(1);
			expect(stderrChunks.join("")).toContain("TRACE_WRITE_FAILED");
			// The reply of a paid run is not lost with the trace.
			expect(stdoutChunks.join("")).toContain('"content": "Completed"');
		} finally {
			chmodSync(midRoDir, 0o755);
		}
	});

	test("default streaming path uses derived ELNORA_API_URL origin and fails non-zero when persisted metadata.status is failed/error/cancelled", async () => {
		for (const failedStatus of ["failed", "error", "cancelled"] as const) {
			const { stderrChunks } = interceptExitAndOutput();
			const tracePath = join(tmpDir, `stream-${failedStatus}.json`);
			const calledUrls: string[] = [];

			globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL) => {
				const url = String(input);
				calledUrls.push(url);
				if (url.endsWith("/tasks"))
					return new Response(JSON.stringify({ id: `task-${failedStatus}` }), { status: 200 });
				if (url.includes("/auth/stream-token")) {
					return new Response(JSON.stringify({ token: "mock-stream-jwt" }), { status: 200 });
				}
				if (url.includes(`/tasks/task-${failedStatus}/stream`)) {
					const sse =
						`data: ${JSON.stringify({ type: "token", content: "Partial streamed output" })}\n\n` +
						`data: ${JSON.stringify({ type: "completed" })}\n\n`;
					return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
				}
				if (url.includes(`/tasks/task-${failedStatus}/messages`) && url.includes("limit=20")) {
					return new Response(
						JSON.stringify({
							items: [
								{
									role: "assistant",
									sequence: 2,
									content: "Partial streamed output",
									metadata: { status: failedStatus, error: `Persisted ${failedStatus} error` },
								},
							],
						}),
						{ status: 200 },
					);
				}
				if (url.includes(`/tasks/task-${failedStatus}/messages`)) {
					return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
				}
				if (url.includes(`/tasks/task-${failedStatus}/model-calls`)) {
					return new Response(JSON.stringify({ items: [], hasMore: false }), { status: 200 });
				}
				if (url.includes(`/tasks/task-${failedStatus}/attachments`)) {
					return new Response(JSON.stringify({ items: [] }), { status: 200 });
				}
				if (url.includes(`/tasks/task-${failedStatus}`)) {
					return new Response(JSON.stringify({ id: `task-${failedStatus}`, isRunning: false, status: "active" }), {
						status: 200,
					});
				}
				return new Response(JSON.stringify({}), { status: 200 });
			}) as typeof fetch;

			const program = buildRunProgram();
			const exitCode = await exitCodeOf(program, [
				"node",
				"elnora",
				"run",
				"Run streamed task",
				"--trace-out",
				tracePath,
			]);

			expect(exitCode).toBe(1);
			expect(stderrChunks.join("")).toContain("TASK_FAILED");
			expect(calledUrls).toContain(`http://127.0.0.1:5345/ai-server/api/v1/tasks/task-${failedStatus}/stream`);
			expect(calledUrls.some((u) => u.includes("platform.elnora.ai"))).toBe(false);
			const trace = JSON.parse(readFileSync(tracePath, "utf-8")) as Record<string, unknown>;
			expect(trace.status).toBe(failedStatus === "cancelled" ? "cancelled" : "failed");
			expect(trace.exitCode).toBe(1);
		}
	});

	test("exits non-zero with distinct status when run ends in awaiting_input or awaiting_approval", async () => {
		for (const [status, expectedCode] of [
			["awaiting_input", "TASK_AWAITING_INPUT"],
			["awaiting_approval", "TASK_AWAITING_APPROVAL"],
		] as const) {
			const { stderrChunks } = interceptExitAndOutput();
			const tracePath = join(tmpDir, `${status}.json`);

			globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL) => {
				const url = String(input);
				if (url.endsWith("/tasks")) return new Response(JSON.stringify({ id: `task-${status}` }), { status: 200 });
				if (url.includes(`/tasks/task-${status}/messages`) && url.includes("limit=20")) {
					return new Response(
						JSON.stringify({
							items: [
								{
									role: "assistant",
									sequence: 2,
									content: `Paused for ${status}`,
									metadata: { status },
								},
							],
						}),
						{ status: 200 },
					);
				}
				if (url.includes(`/tasks/task-${status}/messages`)) {
					return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
				}
				if (url.includes(`/tasks/task-${status}/model-calls`)) {
					return new Response(JSON.stringify({ items: [], hasMore: false }), { status: 200 });
				}
				if (url.includes(`/tasks/task-${status}/attachments`)) {
					return new Response(JSON.stringify({ items: [] }), { status: 200 });
				}
				if (url.includes(`/tasks/task-${status}`)) {
					return new Response(JSON.stringify({ id: `task-${status}`, isRunning: false, status: "active" }), {
						status: 200,
					});
				}
				return new Response(JSON.stringify({}), { status: 200 });
			}) as typeof fetch;

			const program = buildRunProgram();
			const exitCode = await exitCodeOf(program, [
				"node",
				"elnora",
				"run",
				"Interactive workflow",
				"--no-stream",
				"--json",
				"--trace-out",
				tracePath,
			]);

			expect(exitCode).toBe(7);
			expect(stderrChunks.join("")).toContain(expectedCode);
			const trace = JSON.parse(readFileSync(tracePath, "utf-8")) as Record<string, unknown>;
			expect(trace.status).toBe("needs_input");
			expect(trace.exitCode).toBe(7);
		}
	});

	test("E2E --workdir uploads life-sciences files (secretion_assay.csv, secretory_pathway.md, tokenizer_config.json) and skips secrets and hardlinks", async () => {
		interceptExitAndOutput();
		vi.spyOn(ElnoraApiClient.prototype, "putPresignedBytes").mockResolvedValue();
		const workdir = join(tmpDir, "bio-workdir");
		mkdirSync(workdir, { recursive: true });
		writeFileSync(join(workdir, "secretion_assay.csv"), "well,value\nA1,12.3\n");
		writeFileSync(join(workdir, "secretory_pathway.md"), "# Secretory Pathway\n");
		writeFileSync(join(workdir, "tokenizer_config.json"), '{"vocab_size":32000}\n');
		// Secret files & hardlink that MUST NOT be uploaded
		writeFileSync(join(workdir, "profiles.toml"), '[default]\napi_key = "k"\n');
		writeFileSync(join(workdir, "clientSecret.json"), '{"client_secret":"s"}');
		writeFileSync(join(workdir, "serviceAccountKey.json"), '{"private_key":"k"}');
		writeFileSync(join(workdir, "prod.env"), "SECRET=1");
		writeFileSync(join(workdir, "private_key"), "KEY");
		writeFileSync(join(workdir, "sa-key.json"), "{}");
		writeFileSync(join(workdir, "terraform.tfstate"), "{}");
		writeFileSync(join(workdir, "apikey.txt"), "k");
		writeFileSync(join(workdir, "password.txt"), "p");
		const outside = join(tmpDir, "host-secret.txt");
		writeFileSync(outside, "TOP_SECRET");
		linkSync(outside, join(workdir, "hardlinked.csv"));

		const uploadedNames: string[] = [];
		let uploadIdx = 0;
		globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/tasks")) return new Response(JSON.stringify({ id: "task-bio-1" }), { status: 200 });
			if (url.endsWith("/files/upload")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as { fileName?: string };
				if (body.fileName) uploadedNames.push(body.fileName);
				uploadIdx++;
				return new Response(
					JSON.stringify({
						fileId: `file-${uploadIdx}`,
						versionId: `ver-${uploadIdx}`,
						uploadUrl: `http://127.0.0.1:5345/upload-slot/${uploadIdx}`,
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/upload/confirm")) return new Response(JSON.stringify({ ok: true }), { status: 200 });
			if (url.includes("/tasks/task-bio-1/messages") && url.includes("limit=20")) {
				return new Response(
					JSON.stringify({
						items: [{ role: "assistant", sequence: 2, content: "Analyzed files", metadata: { status: "completed" } }],
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/tasks/task-bio-1/messages"))
				return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
			if (url.includes("/tasks/task-bio-1/model-calls"))
				return new Response(JSON.stringify({ items: [], hasMore: false }), { status: 200 });
			if (url.includes("/tasks/task-bio-1/attachments"))
				return new Response(JSON.stringify({ items: [] }), { status: 200 });
			if (url.includes("/tasks/task-bio-1"))
				return new Response(JSON.stringify({ id: "task-bio-1", isRunning: false, status: "active" }), { status: 200 });
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		const program = buildRunProgram();
		await program.parseAsync(["node", "elnora", "run", "Analyze assay", "--workdir", workdir, "--no-stream", "--json"]);

		expect(uploadedNames.sort()).toEqual(["secretion_assay.csv", "secretory_pathway.md", "tokenizer_config.json"]);
	});

	test("default streaming path exits non-zero when SSE emits awaiting_input or awaiting_approval", async () => {
		for (const [evType, expectedCode] of [
			["awaiting_input", "TASK_AWAITING_INPUT"],
			["awaiting_approval", "TASK_AWAITING_APPROVAL"],
		] as const) {
			const { stderrChunks } = interceptExitAndOutput();
			const tracePath = join(tmpDir, `stream-${evType}.json`);

			globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL) => {
				const url = String(input);
				if (url.endsWith("/tasks")) return new Response(JSON.stringify({ id: `task-s-${evType}` }), { status: 200 });
				if (url.includes("/auth/stream-token")) {
					return new Response(JSON.stringify({ token: "mock-stream-jwt" }), { status: 200 });
				}
				if (url.includes(`/tasks/task-s-${evType}/stream`)) {
					const sse =
						`data: ${JSON.stringify({ type: "token", content: `Waiting for ${evType}` })}\n\n` +
						`data: ${JSON.stringify({ type: evType })}\n\n`;
					return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
				}
				if (url.includes(`/tasks/task-s-${evType}/messages`) && url.includes("limit=20")) {
					return new Response(
						JSON.stringify({
							items: [
								{ role: "assistant", sequence: 2, content: `Waiting for ${evType}`, metadata: { status: evType } },
							],
						}),
						{ status: 200 },
					);
				}
				if (url.includes(`/tasks/task-s-${evType}/messages`)) {
					return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
				}
				if (url.includes(`/tasks/task-s-${evType}/model-calls`)) {
					return new Response(JSON.stringify({ items: [], hasMore: false }), { status: 200 });
				}
				if (url.includes(`/tasks/task-s-${evType}/attachments`)) {
					return new Response(JSON.stringify({ items: [] }), { status: 200 });
				}
				if (url.includes(`/tasks/task-s-${evType}`)) {
					return new Response(JSON.stringify({ id: `task-s-${evType}`, isRunning: false, status: "active" }), {
						status: 200,
					});
				}
				return new Response(JSON.stringify({}), { status: 200 });
			}) as typeof fetch;

			const program = buildRunProgram();
			const exitCode = await exitCodeOf(program, [
				"node",
				"elnora",
				"run",
				"Needs interaction",
				"--trace-out",
				tracePath,
			]);

			expect(exitCode).toBe(7);
			expect(stderrChunks.join("")).toContain(expectedCode);
			const trace = JSON.parse(readFileSync(tracePath, "utf-8")) as Record<string, unknown>;
			expect(trace.status).toBe("needs_input");
			expect(trace.exitCode).toBe(7);
		}
	});

	test("fails closed non-zero after SSE completed when /messages or /model-calls returns 500, reply is missing, or status is non-terminal", async () => {
		const scenarios: Array<{
			name: string;
			expectedCode: string;
			messagesStatus?: number;
			messagesBody?: unknown;
			modelCallsStatus?: number;
			taskBody?: unknown;
		}> = [
			{ name: "messages-500", expectedCode: "PERSISTED_STATE_UNAVAILABLE", messagesStatus: 500 },
			{ name: "reply-missing", expectedCode: "TASK_INCOMPLETE", messagesBody: { items: [] } },
			{
				name: "status-streaming",
				expectedCode: "TASK_INCOMPLETE",
				messagesBody: {
					items: [{ role: "assistant", sequence: 2, content: "Halfway", metadata: { status: "streaming" } }],
				},
			},
			{
				name: "status-in-progress",
				expectedCode: "TASK_INCOMPLETE",
				messagesBody: {
					items: [{ role: "assistant", sequence: 2, content: "Halfway", metadata: { status: "in_progress" } }],
				},
			},
			{
				name: "status-draft",
				expectedCode: "TASK_INCOMPLETE",
				messagesBody: {
					items: [{ role: "assistant", sequence: 2, content: "Draft", metadata: { status: "draft" } }],
				},
			},
			{
				name: "task-running",
				expectedCode: "TASK_INCOMPLETE",
				taskBody: { id: "task-task-running", isRunning: true, status: "running" },
			},
			{ name: "model-calls-500", expectedCode: "MODEL_CALLS_FAILED", modelCallsStatus: 500 },
		];

		skipWaits();
		for (const sc of scenarios) {
			const { stderrChunks } = interceptExitAndOutput();
			const tracePath = join(tmpDir, `fail-closed-${sc.name}.json`);
			const tid = `task-${sc.name}`;

			globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL) => {
				const url = String(input);
				if (url.endsWith("/tasks")) return new Response(JSON.stringify({ id: tid }), { status: 200 });
				if (url.includes("/auth/stream-token")) {
					return new Response(JSON.stringify({ token: "mock-stream-jwt" }), { status: 200 });
				}
				if (url.includes(`/tasks/${tid}/stream`)) {
					const sse =
						`data: ${JSON.stringify({ type: "token", content: "Streamed output" })}\n\n` +
						`data: ${JSON.stringify({ type: "completed" })}\n\n`;
					return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
				}
				if (url.includes(`/tasks/${tid}/messages`) && url.includes("limit=20")) {
					if (sc.messagesStatus === 500) return new Response("Internal error", { status: 500 });
					return new Response(
						JSON.stringify(
							sc.messagesBody ?? {
								items: [
									{ role: "assistant", sequence: 2, content: "Streamed output", metadata: { status: "completed" } },
								],
							},
						),
						{ status: 200 },
					);
				}
				if (url.includes(`/tasks/${tid}/messages`)) {
					return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
				}
				if (url.includes(`/tasks/${tid}/model-calls`)) {
					if (sc.modelCallsStatus === 500) return new Response("Internal error", { status: 500 });
					return new Response(JSON.stringify({ items: [], hasMore: false }), { status: 200 });
				}
				if (url.includes(`/tasks/${tid}/attachments`)) {
					return new Response(JSON.stringify({ items: [] }), { status: 200 });
				}
				if (url.includes(`/tasks/${tid}`)) {
					return new Response(JSON.stringify(sc.taskBody ?? { id: tid, isRunning: false, status: "active" }), {
						status: 200,
					});
				}
				return new Response(JSON.stringify({}), { status: 200 });
			}) as typeof fetch;

			const program = buildRunProgram();
			const exitCode = await exitCodeOf(program, [
				"node",
				"elnora",
				"run",
				"Verify persisted completion",
				"--trace-out",
				tracePath,
			]);

			expect(exitCode, `scenario ${sc.name} must exit non-zero`).toBe(1);
			expect(stderrChunks.join(""), `scenario ${sc.name} missing error code`).toContain(sc.expectedCode);
			const trace = JSON.parse(readFileSync(tracePath, "utf-8")) as Record<string, unknown>;
			expect(trace.status).toBe("failed");
			expect(trace.exitCode).toBe(1);
		}
	});

	test("scrubs fake elnora_live_ keys and DB URL passwords on plain non-JSON stdout (both --no-stream and SSE streaming)", async () => {
		const fakeKey = ["elnora", "live", "plainStdoutLeak9999"].join("_");
		const leakyReply = `Key: ${fakeKey}\nDB: postgres://svc:P@ss#1/x?q@db.internal:5432/prod`;

		// 1. --no-stream plain stdout
		{
			const { stdoutChunks } = interceptExitAndOutput();
			globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL) => {
				const url = String(input);
				if (url.endsWith("/tasks")) return new Response(JSON.stringify({ id: "task-plain-1" }), { status: 200 });
				if (url.includes("/tasks/task-plain-1/messages") && url.includes("limit=20")) {
					return new Response(
						JSON.stringify({
							items: [{ role: "assistant", sequence: 2, content: leakyReply, metadata: { status: "completed" } }],
						}),
						{ status: 200 },
					);
				}
				if (url.includes("/tasks/task-plain-1/messages")) {
					return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
				}
				if (url.includes("/tasks/task-plain-1/model-calls")) {
					return new Response(JSON.stringify({ items: [], hasMore: false }), { status: 200 });
				}
				if (url.includes("/tasks/task-plain-1/attachments")) {
					return new Response(JSON.stringify({ items: [] }), { status: 200 });
				}
				if (url.includes("/tasks/task-plain-1")) {
					return new Response(JSON.stringify({ id: "task-plain-1", isRunning: false, status: "active" }), {
						status: 200,
					});
				}
				return new Response(JSON.stringify({}), { status: 200 });
			}) as typeof fetch;

			const program = buildRunProgram();
			await program.parseAsync(["node", "elnora", "run", "Show summary", "--no-stream"]);
			const stdout = stdoutChunks.join("");
			expect(stdout).not.toContain(fakeKey);
			expect(stdout).not.toContain("P@ss#1/x?q");
			expect(stdout).toContain("Key: [REDACTED]");
			expect(stdout).toContain("postgres://svc:[REDACTED]@db.internal:5432/prod");
		}

		// 2. Default SSE streaming plain stdout (even when secrets are split across chunks)
		{
			const { stdoutChunks } = interceptExitAndOutput();
			globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL) => {
				const url = String(input);
				if (url.endsWith("/tasks")) return new Response(JSON.stringify({ id: "task-plain-2" }), { status: 200 });
				if (url.includes("/auth/stream-token")) {
					return new Response(JSON.stringify({ token: "mock-stream-jwt" }), { status: 200 });
				}
				if (url.includes("/tasks/task-plain-2/stream")) {
					const sse =
						`data: ${JSON.stringify({ type: "token", content: "Key: elnora_" })}\n\n` +
						`data: ${JSON.stringify({ type: "token", content: "live_plainStdoutLeak9999\nDB: postgres://svc:P@ss" })}\n\n` +
						`data: ${JSON.stringify({ type: "token", content: "#1/x?q@db.internal:5432/prod" })}\n\n` +
						`data: ${JSON.stringify({ type: "completed" })}\n\n`;
					return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
				}
				if (url.includes("/tasks/task-plain-2/messages") && url.includes("limit=20")) {
					return new Response(
						JSON.stringify({
							items: [{ role: "assistant", sequence: 2, content: leakyReply, metadata: { status: "completed" } }],
						}),
						{ status: 200 },
					);
				}
				if (url.includes("/tasks/task-plain-2/messages")) {
					return new Response(JSON.stringify({ sequence: 1 }), { status: 200 });
				}
				if (url.includes("/tasks/task-plain-2/model-calls")) {
					return new Response(JSON.stringify({ items: [], hasMore: false }), { status: 200 });
				}
				if (url.includes("/tasks/task-plain-2/attachments")) {
					return new Response(JSON.stringify({ items: [] }), { status: 200 });
				}
				if (url.includes("/tasks/task-plain-2")) {
					return new Response(JSON.stringify({ id: "task-plain-2", isRunning: false, status: "active" }), {
						status: 200,
					});
				}
				return new Response(JSON.stringify({}), { status: 200 });
			}) as typeof fetch;

			const program = buildRunProgram();
			await program.parseAsync(["node", "elnora", "run", "Stream summary"]);
			const stdout = stdoutChunks.join("");
			expect(stdout).not.toContain(fakeKey);
			expect(stdout).not.toContain("P@ss#1/x?q");
			expect(stdout).toContain("Key: [REDACTED]");
			expect(stdout).toContain("postgres://svc:[REDACTED]@db.internal:5432/prod");
		}
	});
});
