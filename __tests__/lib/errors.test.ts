import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
	AuthError,
	ElnoraError,
	EXIT_CODES,
	formatErrorForHuman,
	formatErrorPayload,
	getExitCode,
	NetworkError,
	NotFoundError,
	RateLimitError,
	ServerError,
	sanitizeErrorMessage,
	scrub,
	scrubData,
	toValidationError,
	ValidationError,
} from "../../src/lib/errors.js";

describe("Error hierarchy", () => {
	test("ElnoraError has code and suggestion", () => {
		const err = new ElnoraError("test", { code: "TEST", suggestion: "try again" });
		expect(err.message).toBe("test");
		expect(err.code).toBe("TEST");
		expect(err.suggestion).toBe("try again");
		expect(err).toBeInstanceOf(Error);
	});

	test("ElnoraError has default code", () => {
		const err = new ElnoraError("test");
		expect(err.code).toBe("ELNORA_ERROR");
		expect(err.suggestion).toBeUndefined();
	});

	test("AuthError has default message and exit code 3", () => {
		const err = new AuthError();
		expect(err.code).toBe("AUTH_FAILED");
		expect(err.message).toContain("API key");
		expect(err.suggestion).toContain("platform.elnora.ai");
		expect(EXIT_CODES.get(AuthError)).toBe(3);
	});

	test("AuthError accepts custom message", () => {
		const err = new AuthError("Custom auth error");
		expect(err.message).toBe("Custom auth error");
	});

	test("NotFoundError includes entity and identifier", () => {
		const err = new NotFoundError("project", "abc-123");
		expect(err.message).toContain("project");
		expect(err.message).toContain("abc-123");
		expect(err.code).toBe("NOT_FOUND");
		expect(EXIT_CODES.get(NotFoundError)).toBe(4);
	});

	test("RateLimitError has exit code 5", () => {
		const err = new RateLimitError();
		expect(err.code).toBe("RATE_LIMITED");
		expect(EXIT_CODES.get(RateLimitError)).toBe(5);
	});

	test("ValidationError has exit code 2", () => {
		const err = new ValidationError("bad input");
		expect(err.code).toBe("VALIDATION_ERROR");
		expect(EXIT_CODES.get(ValidationError)).toBe(2);
	});

	test("ServerError has exit code 6", () => {
		const err = new ServerError();
		expect(err.code).toBe("SERVER_ERROR");
		expect(EXIT_CODES.get(ServerError)).toBe(6);
	});

	test("NetworkError includes host, cause, and a doctor pointer", () => {
		const err = new NetworkError("platform.elnora.ai", "ENOTFOUND");
		expect(err.code).toBe("NETWORK_ERROR");
		expect(err.message).toContain("platform.elnora.ai");
		expect(err.message).toContain("ENOTFOUND");
		expect(err.suggestion).toContain("elnora doctor");
		expect(err.suggestion).toContain("platform.elnora.ai");
		expect(err.host).toBe("platform.elnora.ai");
	});

	test("NetworkError without a host still points at doctor", () => {
		const err = new NetworkError();
		expect(err.code).toBe("NETWORK_ERROR");
		expect(err.suggestion).toContain("elnora doctor");
		expect(err.host).toBeUndefined();
	});
});

describe("getExitCode", () => {
	test("returns typed exit code for known errors", () => {
		expect(getExitCode(new AuthError())).toBe(3);
		expect(getExitCode(new NotFoundError("x", "y"))).toBe(4);
		expect(getExitCode(new ValidationError("x"))).toBe(2);
		expect(getExitCode(new RateLimitError())).toBe(5);
		expect(getExitCode(new ServerError())).toBe(6);
	});

	test("returns 124 for RESPONSE_TIMEOUT ElnoraError and 1 for unknown errors", () => {
		expect(getExitCode(new ElnoraError("timed out", { code: "RESPONSE_TIMEOUT" }))).toBe(124);
		expect(getExitCode(new Error("generic"))).toBe(1);
		expect(getExitCode(new ElnoraError("base"))).toBe(1);
	});
});

describe("toValidationError", () => {
	test("turns a ZodError into a one-line ValidationError (field: message), exit 2", () => {
		const schema = z.object({ pageSize: z.number().max(100) });
		let caught: unknown;
		try {
			schema.parse({ pageSize: 999 });
		} catch (e) {
			caught = e;
		}
		const err = toValidationError(caught);
		expect(err).toBeInstanceOf(ValidationError);
		expect(err.message).toContain("pageSize");
		expect(getExitCode(err)).toBe(2);
		// Must NOT be raw serialized ZodError JSON.
		expect(err.message).not.toContain("invalid_format");
		expect(err.message).not.toMatch(/^\[/);
	});

	test("summarizes multiple issues with a count", () => {
		const schema = z.object({ a: z.string(), b: z.string() });
		let caught: unknown;
		try {
			schema.parse({});
		} catch (e) {
			caught = e;
		}
		const err = toValidationError(caught);
		expect(err.message).toMatch(/\+\d+ more/);
	});

	test("passes non-Zod errors through unchanged", () => {
		const original = new AuthError("nope");
		expect(toValidationError(original)).toBe(original);
	});

	test("wraps non-Error values", () => {
		const err = toValidationError("boom");
		expect(err).toBeInstanceOf(Error);
		expect(err.message).toBe("boom");
	});
});

describe("formatErrorPayload", () => {
	test("formats ElnoraError with code and suggestion", () => {
		const err = new AuthError();
		const payload = formatErrorPayload(err);
		expect(payload.code).toBe("AUTH_FAILED");
		expect(payload.suggestion).toBeDefined();
		expect(payload.error).toBeDefined();
	});

	test("formats generic Error with constructor name", () => {
		const payload = formatErrorPayload(new TypeError("oops"));
		expect(payload.code).toBe("TypeError");
		expect(payload.error).toBe("oops");
	});
});

describe("formatErrorForHuman", () => {
	test("an error message cannot send escape codes", () => {
		const err = new ElnoraError("bad\u001b]52;c;aGk=\u0007 name\r\nsecond\u009b2J line", {
			suggestion: "Run:\u001b[2J elnora whoami\nThen\u0007 retry.",
		});
		expect(formatErrorForHuman(err)).toBe(
			"Error: bad]52;c;aGk= name second2J line\n\nNext steps:\n  Run:[2J elnora whoami\n  Then retry.",
		);
	});
});

describe("Credential scrubbing", () => {
	test("scrubs elnora_live_ tokens", () => {
		const input = "key is elnora_live_orgA_abcdefgh12345678";
		expect(scrub(input)).toBe("key is [REDACTED]");
	});

	test("scrubs long token-like strings (40+ chars with digits)", () => {
		const longToken = "abc123def456ghi789jkl012mno345pqr678stu901";
		expect(scrub(`token: ${longToken}`)).toBe("token: [REDACTED]");
	});

	test("does not scrub long pure-letter strings (e.g. biological sequences)", () => {
		const dna = "ATGAGCATGCTGTTTTACACCCTGATCACCGCATTTCTGATTGGCATT";
		expect(scrub(`sequence: ${dna}`)).toBe(`sequence: ${dna}`);
		const protein = "MSMLFYTLITAFLIGIQAEPLWNSIEQLQSMETSQVQGSGSAGQNIK";
		expect(scrub(`peptide: ${protein}`)).toBe(`peptide: ${protein}`);
	});

	test("does not scrub long scientific kebab/snake-case filenames", () => {
		const fname = "2026-12-25_rna-seq-differential-expression-cohort-01.fastq.gz";
		expect(scrub(`Uploaded ${fname}`)).toBe(`Uploaded ${fname}`);
		const snake = "patient_001_ngs_paired_end_trimmed_reads_lane_2";
		expect(scrub(`Sample ${snake}`)).toBe(`Sample ${snake}`);
	});

	test("a long line is scrubbed in under a second", () => {
		const line = `${"ACGT".repeat(15_000)}.`;
		const start = performance.now();
		expect(scrub(line)).toBe(line);
		expect(performance.now() - start).toBeLessThan(1000);
	});

	test("a key after a slash or a dot is still hidden", () => {
		const key = "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1h";
		expect(scrub(`https://h.example/hook/${key}`)).toBe("https://h.example/hook/[REDACTED]");
		expect(scrub(`prefix.${key}`)).toBe("prefix.[REDACTED]");
	});

	test("scrubs key=value patterns", () => {
		const input = 'api_key = "elnora_live_secret123456"';
		expect(scrub(input)).toBe("[REDACTED]");
	});

	test("does not scrub short strings", () => {
		expect(scrub("hello world")).toBe("hello world");
	});

	test("scrubData recursively scrubs objects", () => {
		const data = {
			name: "test",
			key: "elnora_live_orgA_abcdefgh12345678",
			nested: { token: "elnora_live_secret_abcdefgh" },
			list: ["safe", "elnora_live_another_token1234"],
		};
		const result = scrubData(data) as Record<string, unknown>;
		expect(result.name).toBe("test");
		expect(result.key).toBe("[REDACTED]");
		expect((result.nested as Record<string, string>).token).toBe("[REDACTED]");
		expect((result.list as string[])[0]).toBe("safe");
		expect((result.list as string[])[1]).toBe("[REDACTED]");
	});

	test("scrubData preserves 64-hex SHA-256 digests and base64 binary payloads while still scrubbing secrets", () => {
		const digest = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9";
		const b64 = Buffer.from(Array.from({ length: 120 }, (_, i) => (i * 37 + 13) & 0xff)).toString("base64");
		const scrubbed = scrubData({
			sha256: digest,
			encoding: "base64",
			content: b64,
			leaked: "elnora_live_orgA_abcdefgh12345678",
		}) as Record<string, unknown>;
		expect(scrubbed.sha256).toBe(digest);
		expect(scrubbed.content).toBe(b64);
		expect(scrubbed.leaked).toBe("[REDACTED]");
	});

	test("scrubs standalone Bearer tokens and presigned URL query strings", () => {
		const bearer = "Upstream rejected Bearer fake_stream_jwt_token_99999";
		expect(scrub(bearer)).toBe("Upstream rejected Bearer [REDACTED]");

		const s3Url =
			"PUT failed on https://bucket.s3.amazonaws.com/uploads/file.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE&X-Amz-Signature=deadbeef123456&X-Amz-Security-Token=tok999";
		expect(scrub(s3Url)).toBe("PUT failed on https://bucket.s3.amazonaws.com/uploads/file.pdf?[REDACTED]");

		const gcsUrl =
			"GET failed on https://storage.googleapis.com/b/f.bin?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Signature=secret999";
		expect(scrub(gcsUrl)).toBe("GET failed on https://storage.googleapis.com/b/f.bin?[REDACTED]");

		// Harmless query strings without credentials stay intact.
		const safeUrl = "GET https://platform.elnora.ai/api/v1/tasks?page=1&limit=20";
		expect(scrub(safeUrl)).toBe(safeUrl);
	});

	test("sanitizeErrorMessage strips stack traces, control chars, Bearer tokens, API keys, and presigned queries", () => {
		const raw =
			"SSE error\u001b[31m using Bearer eyJ_fake_stream_tok and elnora_live_orgA_abcdefgh12345678 at https://b.s3.amazonaws.com/x.pdf?X-Amz-Signature=secret123&X-Amz-Security-Token=tok456\n    at streamTask (/app/src/lib/stream.ts:120:11)\n    at processTicks (node:internal/process/task_queues:95:5)";
		const clean = sanitizeErrorMessage(new Error(raw));
		expect(clean).not.toContain("eyJ_fake_stream_tok");
		expect(clean).not.toContain("elnora_live_orgA_abcdefgh12345678");
		expect(clean).not.toContain("secret123");
		expect(clean).not.toContain("tok456");
		expect(clean).not.toContain("at streamTask");
		expect(clean).not.toContain("\n");
		expect(clean).not.toContain("\u001b");
		expect(clean).toContain("Bearer [REDACTED]");
		expect(clean).toContain("https://b.s3.amazonaws.com/x.pdf?[REDACTED]");
	});

	test("sanitizeErrorMessage is fast on long blank text, and scrub leaves a gene signature alone", () => {
		const start = performance.now();
		sanitizeErrorMessage("\n ".repeat(30_000));
		scrub("a.".repeat(30_000), { redactEmails: true });
		expect(performance.now() - start).toBeLessThan(1000);
		expect(scrub("The gene signature: TP53")).toBe("The gene signature: TP53");
	});

	test("scrubData handles primitives", () => {
		expect(scrubData(42)).toBe(42);
		expect(scrubData(null)).toBe(null);
		expect(scrubData(true)).toBe(true);
	});

	test("scrubs DB connection URLs, PEM private keys, GitHub tokens, AWS keys (with / and +), and Elnora dev/test/live keys", () => {
		const pgUrl = "postgres://admin:S3cretPass!@db.internal:5432/prod";
		expect(scrub(pgUrl)).toBe("postgres://admin:[REDACTED]@db.internal:5432/prod");

		const pgsqlUrl = "postgresql://svc:AnotherPass99@pg.internal:5432/app";
		expect(scrub(pgsqlUrl)).toBe("postgresql://svc:[REDACTED]@pg.internal:5432/app");

		const redisUrl = "redis://:RedisSecretToken@cache.internal:6379/0";
		expect(scrub(redisUrl)).toBe("redis://:[REDACTED]@cache.internal:6379/0");

		const mongoUrl = "mongodb+srv://appuser:MongoP4ssword@cluster0.example.net/lab";
		expect(scrub(mongoUrl)).toBe("mongodb+srv://appuser:[REDACTED]@cluster0.example.net/lab");

		const pemKey = [
			"-----BEGIN RSA PRIVATE KEY-----",
			"MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7Mhgw",
			"-----END RSA PRIVATE KEY-----",
		].join("\n");
		expect(scrub(`Leaked:\n${pemKey}\ndone`)).toBe("Leaked:\n[REDACTED]\ndone");

		const ghPat = "github_pat_11ABCDEFG0123456789_xyz9876543210ABC";
		expect(scrub(`pat=${ghPat}`)).toBe("pat=[REDACTED]");

		const ghp = "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890";
		expect(scrub(`token ${ghp}`)).toBe("token [REDACTED]");

		const awsAccess = "AKIAIOSFODNN7EXAMPLE";
		expect(scrub(`aws=${awsAccess}`)).toBe("aws=[REDACTED]");

		const awsSecret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
		expect(scrub(`secret is ${awsSecret}.`)).toBe("secret is [REDACTED].");

		const awsSecretPlus = "AbCdEf123456+7890GhIjKl/MnOpQrStUvWxYz01";
		expect(scrub(`AWS_SECRET_ACCESS_KEY=${awsSecretPlus}`)).toBe("[REDACTED]");
		expect(scrub(`raw ${awsSecretPlus}`)).toBe("raw [REDACTED]");

		expect(scrub("elnora_live_abc123")).toBe("[REDACTED]");
		expect(scrub("elnora_test_abc123")).toBe("[REDACTED]");
		expect(scrub("elnora_dev_abc123")).toBe("[REDACTED]");
	});

	test("scrubData recursively scrubs deeply nested objects/arrays and optionally redacts emails", () => {
		const nested = {
			level1: {
				email: "researcher@example.org",
				items: [
					{
						db: "postgresql://user:DbPass123@db.local:5432/elnora",
						gh: "github_pat_11XYZ_secret_value_12345",
						aws: {
							accessKeyId: "AKIAIOSFODNN7EXAMPLE",
							secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
						},
						elnora: ["elnora_live_k1", "elnora_test_k2", "elnora_dev_k3"],
						pem: "-----BEGIN PRIVATE KEY-----\nMIIBVwIBADANBgkqhkiG9w0BAQEF\n-----END PRIVATE KEY-----",
						contact: "Contact alice.smith+lab@biotech.example for results.",
					},
				],
			},
		};

		const withoutEmailScrub = JSON.stringify(scrubData(nested));
		expect(withoutEmailScrub).not.toContain("DbPass123");
		expect(withoutEmailScrub).not.toContain("github_pat_");
		expect(withoutEmailScrub).not.toContain("AKIAIOSFODNN7EXAMPLE");
		expect(withoutEmailScrub).not.toContain("wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY");
		expect(withoutEmailScrub).not.toContain("elnora_live_k1");
		expect(withoutEmailScrub).not.toContain("elnora_test_k2");
		expect(withoutEmailScrub).not.toContain("elnora_dev_k3");
		expect(withoutEmailScrub).not.toContain("BEGIN PRIVATE KEY");
		expect(withoutEmailScrub).toContain("researcher@example.org");

		const withEmailScrub = JSON.stringify(scrubData(nested, { redactEmails: true }));
		expect(withEmailScrub).not.toContain("researcher@example.org");
		expect(withEmailScrub).not.toContain("alice.smith+lab@biotech.example");
	});
});
