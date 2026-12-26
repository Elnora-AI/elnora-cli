import {
	existsSync,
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
import {
	addRunCommand,
	collectFilesFromDir,
	collectTaskModelCalls,
	downloadTaskOutputs,
	isSensitiveWorkdirFile,
	validateOutputFileName,
	writeTraceFileSafely,
} from "../../src/commands/run.js";
import { type BinaryResponse, ElnoraApiClient } from "../../src/lib/client.js";
import { ElnoraError, ValidationError } from "../../src/lib/errors.js";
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

	test("names the --workdir files that look like secrets and stay out", async () => {
		const workdir = join(dir, "inputs");
		mkdirSync(join(workdir, "raw"), { recursive: true });
		writeFileSync(join(workdir, "raw", "secretome.csv"), "a,b");
		const platform = fakePlatform({ [MESSAGES]: saved("Done.") });
		const { err, exitCode } = await run(["--no-stream", "--workdir", workdir]);
		expect(err).toContain(join("raw", "secretome.csv"));
		expect(platform.routes()).not.toContain("POST /files/upload");
		expect(exitCode).toBe(0);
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
			expect(err).toContain("OUTPUT_DOWNLOAD_FAILED");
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
});

describe("workdir secret denylist, symlink defenses, and caps", () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = makeTempDir("elnora-run-workdir-");
	});

	afterEach(() => {
		rmSync(tmpDir, { recursive: true, force: true });
	});

	test("isSensitiveWorkdirFile matches required secret and key patterns", () => {
		const blocked = [
			".env",
			".env.local",
			".env.production",
			"tls.pem",
			"private.key",
			"cert.p12",
			"identity.pfx",
			"id_rsa",
			"id_rsa.pub",
			"id_ed25519",
			"id_ed25519_work",
			"aws-credentials.json",
			"app_secret.yaml",
			"auth_token.txt",
			"gcloud.json",
			"gcloud-prod.json",
			"service-account.json",
			"service-account-prod.json",
		];
		for (const name of blocked) {
			expect(isSensitiveWorkdirFile(name), `expected ${name} to be blocked`).toBe(true);
		}

		const allowed = ["sample.csv", "protocol.md", "results.json", "analysis.py", "figure1.png"];
		for (const name of allowed) {
			expect(isSensitiveWorkdirFile(name), `expected ${name} to be allowed`).toBe(false);
		}
	});

	test("collectFilesFromDir excludes gcloud.json, keys/id_rsa, secret dirs, and symlinks while keeping safe files", () => {
		const workdir = join(tmpDir, "workspace");
		mkdirSync(join(workdir, "keys"), { recursive: true });
		mkdirSync(join(workdir, "data"), { recursive: true });
		mkdirSync(join(workdir, ".git"), { recursive: true });
		mkdirSync(join(workdir, ".ssh"), { recursive: true });
		mkdirSync(join(workdir, ".aws"), { recursive: true });
		mkdirSync(join(workdir, ".gnupg"), { recursive: true });
		mkdirSync(join(workdir, "node_modules", "pkg"), { recursive: true });

		// Secret files that MUST be skipped
		writeFileSync(join(workdir, "gcloud.json"), '{"type":"service_account"}');
		writeFileSync(join(workdir, "service-account-prod.json"), '{"private_key":"secret"}');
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
		writeFileSync(join(workdir, "node_modules", "pkg", "index.js"), "module.exports = {}");

		// External victim file linked from inside workdir
		const outside = join(tmpDir, "outside.txt");
		writeFileSync(outside, "do not exfiltrate");
		symlinkSync(outside, join(workdir, "linked-outside.txt"));

		// Safe data files that MUST be included
		writeFileSync(join(workdir, "sample.csv"), "a,b\n1,2\n");
		writeFileSync(join(workdir, "data", "protocol.md"), "# Protocol\n");

		const collected = collectFilesFromDir(workdir);
		const realWorkdir = realpathSync(workdir);
		const relNames = collected.map((p) => relative(realWorkdir, p).replace(/\\/g, "/"));
		expect(relNames).toEqual(["data/protocol.md", "sample.csv"]);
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
		writeTraceFileSafely(tracePath, {
			status: "completed",
			whoami: { email: "scientist@biolab.example", userId: "u-1" },
			nested: {
				details: [
					{
						db: "postgres://svc:TopSecret99@db.local:5432/prod",
						pem: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEF\n-----END PRIVATE KEY-----",
						gh: "github_pat_11ABCDEF_secret_123456",
						awsKey: "AKIAIOSFODNN7EXAMPLE",
						awsSecret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
						elnora: "elnora_dev_local_key_9999",
					},
				],
			},
		});

		const raw = readFileSync(tracePath, "utf-8");
		expect(raw).not.toContain("scientist@biolab.example");
		expect(raw).not.toContain("TopSecret99");
		expect(raw).not.toContain("BEGIN PRIVATE KEY");
		expect(raw).not.toContain("github_pat_");
		expect(raw).not.toContain("AKIAIOSFODNN7EXAMPLE");
		expect(raw).not.toContain("wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY");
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
			"NUL",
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

		const leakyContent = [
			"DB: postgres://admin:PgP4ssword!@db.local:5432/app",
			"Redis: redis://:RedisP4ssword@cache.local:6379/0",
			"Mongo: mongodb+srv://u:MongoP4ssword@cluster.example.net/db",
			"-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0Z3VS5JJcds3xfn\n-----END RSA PRIVATE KEY-----",
			"GH1: github_pat_11ABCDEF0123456789_secretXYZ",
			"GH2: ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890",
			"AWS1: AKIAIOSFODNN7EXAMPLE",
			"AWS2: wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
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
							notes: ["elnora_test_nested_key_42", "ghp_NestedTokenValue1234567890"],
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
			"github_pat_11ABCDEF",
			"ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890",
			"ghp_NestedTokenValue1234567890",
			"AKIAIOSFODNN7EXAMPLE",
			"wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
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
});
