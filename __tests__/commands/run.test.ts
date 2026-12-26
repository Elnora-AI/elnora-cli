import {
	existsSync,
	mkdirSync,
	mkdtempSync,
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
	extractTerminalFailure,
	isSensitiveWorkdirFile,
	validateOutputFileName,
	writeTraceFileSafely,
} from "../../src/commands/run.js";
import type { BinaryResponse, ElnoraApiClient } from "../../src/lib/client.js";
import { ElnoraError, ValidationError } from "../../src/lib/errors.js";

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

describe("output filename validation, terminal status check, and downloadTaskOutputs", () => {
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

	test("extractTerminalFailure detects error/failed metadata status and task status", () => {
		expect(extractTerminalFailure({ content: "Boom", metadata: { status: "error" } }, null)).toMatchObject({
			status: "error",
		});
		expect(extractTerminalFailure({ content: "Failed", metadata: '{"status":"failed"}' }, null)).toMatchObject({
			status: "failed",
		});
		expect(extractTerminalFailure({ content: "Done" }, { status: "failed" })).toMatchObject({
			status: "failed",
		});
		expect(
			extractTerminalFailure({ content: "All good", metadata: { status: "completed" } }, { status: "active" }),
		).toBeNull();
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
	let tmpDir: string;

	beforeEach(() => {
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
		let exitCode: number | undefined;
		try {
			await program.parseAsync([
				"node",
				"elnora",
				"run",
				"Run experiment",
				"--no-stream",
				"--json",
				"--trace-out",
				tracePath,
			]);
		} catch (err) {
			if (err instanceof ExitIntercepted) exitCode = err.code;
			else throw err;
		}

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
		let code1: number | undefined;
		try {
			await program1.parseAsync(["node", "elnora", "run", "Hello", "--no-stream", "--attach", symAttach]);
		} catch (err) {
			if (err instanceof ExitIntercepted) code1 = err.code;
			else throw err;
		}
		expect(code1).toBe(2);
		expect(fetchSpy).not.toHaveBeenCalled();

		const symTrace = join(tmpDir, "trace-link.json");
		symlinkSync(secretFile, symTrace);
		const program2 = buildRunProgram();
		let code2: number | undefined;
		try {
			await program2.parseAsync(["node", "elnora", "run", "Hello", "--no-stream", "--trace-out", symTrace]);
		} catch (err) {
			if (err instanceof ExitIntercepted) code2 = err.code;
			else throw err;
		}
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
		let exitCode: number | undefined;
		try {
			await program.parseAsync([
				"node",
				"elnora",
				"run",
				"Produce outputs",
				"--no-stream",
				"--download-outputs",
				outDir,
			]);
		} catch (err) {
			if (err instanceof ExitIntercepted) exitCode = err.code;
			else throw err;
		}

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
		let code1: number | undefined;
		try {
			await program1.parseAsync(["node", "elnora", "run", "Hello", "--no-stream"]);
		} catch (err) {
			if (err instanceof ExitIntercepted) code1 = err.code;
			else throw err;
		}
		expect(code1).toBe(1);
		expect(stderrChunks.join("")).toContain("SSRF_BLOCKED");
		expect(fetchSpy).not.toHaveBeenCalled();

		process.env.ELNORA_API_URL = "http://127.0.0.1:5345/api/v1";
		const victimDir = join(tmpDir, "victim-out");
		mkdirSync(victimDir);
		const symOut = join(tmpDir, "sym-out");
		symlinkSync(victimDir, symOut);

		const program2 = buildRunProgram();
		let code2: number | undefined;
		try {
			await program2.parseAsync(["node", "elnora", "run", "Hello", "--no-stream", "--download-outputs", symOut]);
		} catch (err) {
			if (err instanceof ExitIntercepted) code2 = err.code;
			else throw err;
		}
		expect(code2).toBe(2);
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
