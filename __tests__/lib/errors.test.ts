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

/** A busy computer can pause one run, so the best of three counts. */
function fastestOfThree(run: () => unknown): number {
	const times = [1, 2, 3].map(() => {
		const start = performance.now();
		run();
		return performance.now() - start;
	});
	return Math.min(...times);
}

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

describe("answers and data (isContent)", () => {
	const fake = "q7Rt2LmX9vBz4KcW8nHs5DfJ"; // pragma: allowlist secret

	test.each([
		"Marketing authorization: EMA granted approval in 2019.",
		"**Emergency Use Authorization:** Pfizer-BioNTech (BNT162b2)",
		"Marketing authorization: EU/1/20/1528/001",
		'{"signature": "SBS4", "exposure": 0.31}',
		"score(signature='HALLMARK_INTERFERON_GAMMA_RESPONSE_2')",
		"The bearer carries the F508del allele. Bearer strain BL21(DE3)pLysS",
		"max_token = 4096",
		"seq_token = 'ACDEFGHIKLMNPQRSTVWY'",
		'gene_token: "ENSG00000141510.18"',
		"secret: pre-warm the media",
		'connect(user=user, password=os.getenv("PGPASSWORD"))',
		"login(token=hf_token)",
		'headers = {"Authorization": f"Bearer {token}"}',
		'curl -H "Authorization: Bearer $TOKEN" https://api.example.org/v1/samples',
		"def f(api_key: str | None = None):",
		"https://pubs.rsc.org/en/content/articlelanding/2021/sc/d1sc02957j?auth=guest",
		"def sign(signing_key: Ed25519PrivateKey, data: bytes):",
		'encryption_key = "AES-256-GCM"',
		"password: ${DB_PASS1}",
		"PGPASSWORD=$DB_PASS1",
		"login(password=%(password)s)",
	])("keeps %s", (text) => {
		expect(scrub(text, { isContent: true })).toBe(text);
		expect(scrubData({ content: text }, { isContent: true })).toEqual({ content: text });
	});

	test.each([
		["DB_PASSWORD=hunter2", "DB_PASSWORD=[REDACTED]"],
		[`JWT_SIGNING_KEY=${"0a1b2c3d".repeat(8)}`, "JWT_SIGNING_KEY=[REDACTED]"],
		['{"password": "Tr0ub4dor", "n": 1}', '{"password": "[REDACTED]", "n": 1}'],
		[`api_key = '${fake}'`, "api_key = '[REDACTED]'"],
		[`Authorization: Bearer ${fake}`, "Authorization: Bearer [REDACTED]"],
		[`access_token=${fake}`, "access_token=[REDACTED]"],
		[`https://x.org/f?token=${fake}`, "https://x.org/f?[REDACTED]"],
		[`ENCRYPTION_KEY=${fake}`, "ENCRYPTION_KEY=[REDACTED]"],
		[`SECRET_KEY_BASE=${"0a1b2c3d".repeat(16)}`, "SECRET_KEY_BASE=[REDACTED]"],
		["Authorization: Bearer q7Rt2-LmX9v_Bz4K-cW8nHs", "Authorization: Bearer [REDACTED]"],
		["api_token: x7k2mq9dl4vse8pj3uhs186gszx9u56a", "api_token: [REDACTED]"],
		["password: Correct-Horse-Battery!", "password: [REDACTED]"],
		["admin password: 83920174", "admin password: [REDACTED]"],
		["DB_PASSWORD='$9kLmQ2pX'", "DB_PASSWORD='[REDACTED]'"],
	])("hides the value and keeps the name in %s", (text, expected) => {
		expect(scrub(text, { isContent: true })).toBe(expected);
	});

	test("an error message still hides every value after such a name", () => {
		expect(scrub("password=password")).toBe("[REDACTED]");
		expect(scrub("https://x.org/f?token=abc")).toBe("https://x.org/f?[REDACTED]");
	});
});

test.each([
	"TCGA-BRCA_TNBC-vs-LumA_DESeq2_shrunkLFC_padj0-05_GSEA-Hallmark",
	"AF3-IL6R_Tocilizumab2-Designed_Complex-Seed42_Model0_Rank1",
	"HEK293TCas9Clone12DifferentialExpressionTable",
	"CCN1CCN2CCN3CCOCCOCCNc4ccccc4C3C2C1CCBrF",
	"645014c7f925bcb87563fbb2e75f84e5af2ca446f6a3f112134bfaca",
	"0a1b2c3d4e5f6789".repeat(8),
	"batch-3f2504e0-4f89-41d3-9a0c-0305e82c3301",
	"lc_run--01a1a33c-fa3b-7470-87b2-95b61b22ae95-0",
	"sha256-9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
	"plate_results_d41d8cd98f00b204e9800998ecf8427e",
	"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
	"GSM1234567_HEK293TCas9KO2_rep1_RNAseq_counts_normalized",
])("the long name or hash %s stays", (text) => {
	expect(scrub(`file ${text} saved`)).toBe(`file ${text} saved`);
});

test("a long random key in lower case is hidden", () => {
	const key = "wn4hczb6tkqpdx2mvryfgau7sleo5jih3bqnkcwztpxmd6vryfga"; // pragma: allowlist secret
	expect(scrub(`key ${key} end`)).toBe("key [REDACTED] end");
});

test("a long random key is hidden, however many dashes it has", () => {
	const key = "q7Rt-2LmX9vBz4KcW8n_Hs5DfJ3-pYg6T-aEu1NbQ0V"; // pragma: allowlist secret
	expect(scrub(`key ${key} end`)).toBe("key [REDACTED] end");
});

test("a paging marker stays whole, because the next page needs it", () => {
	const nextCursor = Buffer.from("638712345678901234|3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b").toString("base64");
	expect(scrubData({ hasMore: true, nextCursor })).toEqual({ hasMore: true, nextCursor });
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

		const awsAccess = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
		const s3Url = `PUT failed on https://bucket.s3.amazonaws.com/uploads/file.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${awsAccess}&X-Amz-Signature=deadbeef123456&X-Amz-Security-Token=tok999`;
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

	test("leaves sequences, media and buffers alone", () => {
		for (const text of [
			"Forward primer: ACCATGGTGAGCAAGGGCGA (Kozak + EGFP start)",
			"sgRNA_17,ACCACCTTCATGGGATCACA,HBB",
			"Culture the cells in basic DMEM/F12 medium with 10% FBS.",
			"Basic RPMI1640 medium",
			"Basic NaHCO3/Na2CO3 buffer pH 9.6",
			"Basic EXPERIMENTS were run",
			"Basic fibroblast2 growth",
		]) {
			expect(scrub(text)).toBe(text);
		}
	});

	test("leaves code alone that names a token or a password but holds none", () => {
		for (const text of [
			"tokenizer.pad_token = tokenizer.eos_token",
			"next_token = logits.argmax(-1)",
			"token = tokens[i]",
			"generate(x, pad_token=tokenizer.eos_token)",
			"secret = 5",
			"price_per_token: 0.002",
			"cell_token: CLS",
			'tokenizer.pad_token = "[PAD]"',
			"password = None",
			"use_auth_token=True",
			'api_key = os.environ["OPENAI_API_KEY"]',
			"password = getpass.getpass()",
		]) {
			expect(scrub(text)).toBe(text);
		}
	});

	test("still hides a value that only looks a little like code", () => {
		for (const text of [
			"db_password = hunter2",
			"db_password = letmein",
			"db_password = J(@",
			"DB_PASSWORD=pass.word",
			"db_password = Tr0ub4dor.horse",
			"db_password = Summer2026(x",
			"db_password = sWg(Msmxtl3VOnQG",
			"db_password: 12345678",
			"GITHUB_TOKEN=abcdefghij",
		]) {
			expect(scrub(text), text).toBe("[REDACTED]");
		}
		expect(scrub("db_password = J(@)HO7h")).toBe("[REDACTED])HO7h");
	});

	test("leaves a word after Basic alone, also when it decodes as base64", () => {
		for (const text of ["Basic Oncology Research", "basic acylation buffer", "basic azobenzene in DMSO"]) {
			expect(scrub(text), text).toBe(text);
		}
	});

	test("hides each kind of key when it stands alone", () => {
		for (const key of [
			["ASIA", "IOSFODNN7EXAMPLE"].join(""),
			["AIza", "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"].join(""),
			["sk", "proj", "aB3dE5fG7hJ9kL1mN3pQ"].join("-"),
			["elnora", "pair", "abc123"].join("_"),
			["elnora", "rt", "abc123"].join("_"),
			["ghs", "AbCd1234"].join("_"),
			["glpat", "HimyWeTdx-6Dm_xTreOM"].join("-"),
			["hf", "AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEfGh"].join("_"),
		]) {
			expect(scrub(`found ${key} here`)).toBe("found [REDACTED] here");
		}
	});

	test("hides a key that is a prefix and hex digits or a uuid, in an error and in an answer", () => {
		const hex = (length: number) => "3f9a1c7e5b2d8064".repeat(4).slice(0, length);
		const uuid = [hex(8), hex(4), hex(4), hex(4), hex(12)].join("-");
		for (const key of [
			["e2b", hex(40)].join("_"),
			["lsv2_pt", hex(32), hex(10)].join("_"),
			["dop_v1", hex(64)].join("_"),
			["sbp", hex(40)].join("_"),
			["sntryu", hex(64)].join("_"),
			["pul", hex(40)].join("-"),
			["rubygems", hex(48)].join("_"),
			["shippo_live", hex(40)].join("_"),
			["sgp", hex(16), hex(40)].join("_"),
			["PMAK", hex(24), hex(34)].join("-"),
			["pat-na1", uuid].join("-"),
			["HRKU", uuid].join("-"),
		]) {
			expect(scrub(`invalid API key ${key}.`), key).toBe("invalid API key [REDACTED].");
			expect(scrub(`found ${key} here`, { isContent: true }), key).toBe("found [REDACTED] here");
		}
	});

	test("hides credentials in headers, signed links, cut keys and bare values", () => {
		const awsSecret = [["wJalr", "XUtnFEMI"].join(""), "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");
		const cases: [string, string][] = [
			["X-API-Key: abc123", "[REDACTED]"],
			["Set-Cookie: sid=abc123", "[REDACTED]"],
			['"signature":"0123abcd"', "[REDACTED]"],
			[
				"https://acct.blob.core.windows.net/c/f.pdf?sv=2024&sig=0123",
				"https://acct.blob.core.windows.net/c/f.pdf?[REDACTED]",
			],
			["-----BEGIN PRIVATE KEY-----\nMIIBVwIBADANBgkqhkiG9w0BAQEF", "[REDACTED]"],
			[`S3=${awsSecret}`, "S3=[REDACTED]"],
			["leaked 9kL1/m3Np5QrS7/U9vW1xY3zA5bC7dE9/fG1hJ3k", "leaked [REDACTED]"],
			["API_TOKEN=QWERTYUIOPAS", "[REDACTED]"],
			["token: a1b2c3d4e5f6a7b8c9", "token: [REDACTED]"],
			["secret: hunter2", "secret: [REDACTED]"],
		];
		for (const [text, expected] of cases) expect(scrub(text)).toBe(expected);
	});

	test("leaves prose, long sample names, paths and local links alone", () => {
		for (const text of [
			"The next token: hello",
			"The secret: patience",
			"Read Data/Cohort01/SampleSheets/RunB/Result42 first",
			"2026-12-25_RNA-Seq_HEK293T-EGFP_Cohort-01_Replicate-B",
			"hek293t_crisprknockoutscreen2026batch07plate3",
			"http://localhost:3000/@vite/client",
		]) {
			expect(scrub(text), text).toBe(text);
		}
	});

	test("scrubData knows camelCase names and names with a prefix", () => {
		const data = { clientSecret: "s1", accessToken: "t1", dbPassword: "p1", openaiApiKey: "k1", slack_bot_token: "t2" };
		expect(new Set(Object.values(scrubData(data) as object))).toEqual(new Set(["[REDACTED]"]));
	});

	test("scrubData keeps the token of the next page, and an empty value stays empty", () => {
		const data = { nextPageToken: "page-2", apiKey: null };
		expect(scrubData(data)).toEqual(data);
	});

	test("scrubData keeps base64 content that looks like a key", () => {
		const data = { encoding: "base64", content: "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7d" };
		expect(scrubData(data)).toEqual(data);
	});

	test("scrubData keeps a flag or a number under a name like token or key", () => {
		const data = { hasApiKey: true, api_key: false, requires_token: false, price_per_token: 0.1, token: "tok_1" };
		expect(scrubData(data)).toEqual({ ...data, token: "[REDACTED]" });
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

		const ghPat = ["github", "pat", "11ABCDEFG0123456789", "xyz9876543210ABC"].join("_");
		expect(scrub(`pat=${ghPat}`)).toBe("pat=[REDACTED]");

		const ghp = ["ghp", "AbCdEfGhIjKlMnOpQrStUvWxYz1234567890"].join("_");
		expect(scrub(`token ${ghp}`)).toBe("token [REDACTED]");

		const awsAccess = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
		expect(scrub(`aws=${awsAccess}`)).toBe("aws=[REDACTED]");

		const awsSecret = [["wJalr", "XUtnFEMI"].join(""), "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");
		expect(scrub(`aws_secret_access_key=${awsSecret}`)).toBe("[REDACTED]");
		expect(scrub(`secretAccessKey: "${awsSecret}"`)).toBe("[REDACTED]");

		const awsSecretPlus = ["AbCdEf123456", "7890GhIjKl/MnOpQrStUvWxYz01"].join("+");
		expect(scrub(`AWS_SECRET_ACCESS_KEY=${awsSecretPlus}`)).toBe("[REDACTED]");

		expect(scrub("elnora_live_abc123")).toBe("[REDACTED]");
		expect(scrub("elnora_test_abc123")).toBe("[REDACTED]");
		expect(scrub("elnora_dev_abc123")).toBe("[REDACTED]");
	});

	test("scrubs Basic auth, Stripe sk_/rk_, Slack xapp-/xox*, npm_, and SQLAlchemy/HTTP(S) credentialed URLs", () => {
		expect(scrub("Authorization: Basic dXNlcjpwYXNz")).toBe("[REDACTED]");
		expect(scrub("Header Basic dXNlcjpwYXNz")).toBe("Header Basic [REDACTED]");
		expect(scrub("Header Basic YWRtaW46c2VjcmV0==")).toBe("Header Basic [REDACTED]");
		// Normal English phrases starting with Basic must not be corrupted.
		expect(scrub("Basic configuration and basic authentication")).toBe("Basic configuration and basic authentication");

		const stripeLive = ["sk", "live", "51AbCdEfGhIjKlMnOpQrStUv"].join("_");
		const stripeTest = ["sk", "test", "51AbCdEfGhIjKlMnOpQrStUv"].join("_");
		const stripeRkLive = ["rk", "live", "51AbCdEfGhIjKlMnOpQrStUv"].join("_");
		const stripeRkTest = ["rk", "test", "51AbCdEfGhIjKlMnOpQrStUv"].join("_");
		expect(scrub(`key ${stripeLive}`)).toBe("key [REDACTED]");
		expect(scrub(`key ${stripeTest}`)).toBe("key [REDACTED]");
		expect(scrub(`key ${stripeRkLive}`)).toBe("key [REDACTED]");
		expect(scrub(`key ${stripeRkTest}`)).toBe("key [REDACTED]");

		const slackApp = ["xapp", "1", "A012345", "9876543", "abcdef123456"].join("-");
		const slackBot = ["xoxb", "1234567890", "abcdef123456"].join("-");
		const slackUser = ["xoxp", "1234567890", "abcdef123456"].join("-");
		const slackEnt = ["xoxe", "1", "MyToken1234567890"].join("-");
		expect(scrub(`slack ${slackApp}`)).toBe("slack [REDACTED]");
		expect(scrub(`slack ${slackBot}`)).toBe("slack [REDACTED]");
		expect(scrub(`slack ${slackUser}`)).toBe("slack [REDACTED]");
		expect(scrub(`slack ${slackEnt}`)).toBe("slack [REDACTED]");

		const npmTok = ["npm", "AbCdEfGhIjKlMnOpQrStUvWxYz1234"].join("_");
		expect(scrub(`token ${npmTok}`)).toBe("token [REDACTED]");

		expect(scrub("postgresql+asyncpg://svc:AsyncPass99@db.internal:5432/app")).toBe(
			"postgresql+asyncpg://svc:[REDACTED]@db.internal:5432/app",
		);
		expect(scrub("mysql+pymysql://root:MysqlPass1@127.0.0.1:3306/db")).toBe(
			"mysql+pymysql://root:[REDACTED]@127.0.0.1:3306/db",
		);
		expect(scrub("https://user:pw@host.example.com/path")).toBe("https://user:[REDACTED]@host.example.com/path");
		expect(scrub("http://user:pw@localhost:8080/api")).toBe("http://user:[REDACTED]@localhost:8080/api");

		expect(scrub("client_secret=cs_super_secret_123")).toBe("[REDACTED]");
		expect(scrub("api_key=ak_super_secret_123")).toBe("[REDACTED]");
		expect(scrub("Failed to get stream token: HTTP 401")).toBe("Failed to get stream token: HTTP 401");
	});

	test("preserves 40-char git commit SHAs and 40-char file paths without over-redaction", () => {
		const gitSha = "849c6fe87dd662aebf81363fe0a0875ec388b892";
		expect(scrub(`commit ${gitSha}`)).toBe(`commit ${gitSha}`);
		expect(scrub(`HEAD=${gitSha}`)).toBe(`HEAD=${gitSha}`);

		const path40 = "src/experiments/2026/sample01/resultsCsv";
		expect(path40).toHaveLength(40);
		expect(scrub(`Read ${path40} cleanly`)).toBe(`Read ${path40} cleanly`);

		const absPath = "/data/experiments/cohort01/sample_012.csv";
		expect(scrub(`Uploaded ${absPath}`)).toBe(`Uploaded ${absPath}`);
	});

	test("scrubData scrubs object keys and redacts nested sensitive keys like { password: { password } }", () => {
		const input = {
			password: { password: "hunter2" },
			client_secret: "cs_value_999",
			api_key: "ak_value_999",
			nested: {
				passwd: "p1",
				secret: { deep: "s1" },
				access_token: "at_1",
				refresh_token: "rt_1",
				id_token: "it_1",
				private_key: "pk_1",
				authorization: "Basic dXNlcjpwYXNz",
				cookie: "sid=xyz",
				token: "tok_1",
				safeCount: 42,
			},
			"key:elnora_live_secret_in_key_999": "ok",
			"user:alice@biotech.example": "ok",
		};

		const out = scrubData(input, { redactEmails: true }) as Record<string, unknown>;
		const serialized = JSON.stringify(out);
		expect(serialized).not.toContain("hunter2");
		expect(serialized).not.toContain("cs_value_999");
		expect(serialized).not.toContain("ak_value_999");
		expect(serialized).not.toContain("p1");
		expect(serialized).not.toContain("s1");
		expect(serialized).not.toContain("at_1");
		expect(serialized).not.toContain("rt_1");
		expect(serialized).not.toContain("it_1");
		expect(serialized).not.toContain("pk_1");
		expect(serialized).not.toContain("dXNlcjpwYXNz");
		expect(serialized).not.toContain("sid=xyz");
		expect(serialized).not.toContain("tok_1");
		expect(serialized).not.toContain("elnora_live_secret_in_key_999");
		expect(serialized).not.toContain("alice@biotech.example");
		expect(out.password).toBe("[REDACTED]");
		expect(out.client_secret).toBe("[REDACTED]");
		expect(out.api_key).toBe("[REDACTED]");
		expect((out.nested as Record<string, unknown>).safeCount).toBe(42);
		expect(out["key:[REDACTED]"]).toBe("ok");
		expect(out["user:[REDACTED]"]).toBe("ok");
	});

	test("scrubs prefixed env/config key names, bare AWS secrets, bare 48-char tokens, and JWTs without false positives", () => {
		const envAssignments = [
			"OPENAI_API_KEY=custom_openai_val_12345",
			"ANTHROPIC_API_KEY=custom_anthropic_val_12345",
			"GITHUB_TOKEN=custom_github_val_12345",
			"MY_CLIENT_SECRET=custom_client_secret_val",
			"POSTGRES_PASSWORD=pg_super_secret_pw",
			"PGPASSWORD=pg_env_secret_pw",
			"DB_PASSWORD=db_secret_pw_99",
			"db-password: yaml_secret_pw_99",
			'db-password: "quoted yaml pass 99"',
			"POSTGRES_PASSWORD='single quoted pass'",
		];
		for (const sample of envAssignments) {
			expect(scrub(sample), `expected ${sample} to be redacted`).toBe("[REDACTED]");
		}

		// Bare AWS 40-char secrets (no key name prefix)
		const bareAwsSlash = [["wJalr", "XUtnFEMI"].join(""), "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");
		const bareAwsPlus = ["AbCdEf123456", "7890GhIjKl/MnOpQrStUvWxYz01"].join("+");
		expect(scrub(`leaked ${bareAwsSlash}`)).toBe("leaked [REDACTED]");
		expect(scrub(`leaked ${bareAwsPlus}`)).toBe("leaked [REDACTED]");

		// Bare 48-char high-entropy tokens (mixed-class and hex)
		const bareToken48 = ["aB3dE6fG9hI2jK5l", "M8nO1pQ4rS7tU0vW", "3xY6zA9bC2dE5fG8"].join("");
		const bareHex48 = "9f8e7d6c5b4a32109876543210abcdef0123456789abcdef";
		expect(scrub(`leaked ${bareToken48}.`)).toBe("leaked [REDACTED].");
		expect(scrub(`leaked ${bareHex48}`)).toBe("leaked [REDACTED]");

		// JWT scrubbing
		const fakeJwt = [
			"eyJhbGciOiJIUzI1NiJ9",
			"eyJzdWIiOiIxMjM0NTY3ODkwIn0",
			"dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
		].join(".");
		expect(scrub(`jwt=${fakeJwt}`)).toBe("jwt=[REDACTED]");

		// Benign tokens, git SHAs, SHA-256 digests, paths, and bio sequences stay intact
		expect(scrub("page_token=abc123def")).toBe("page_token=abc123def");
		expect(scrub("next_page_token: cursor_99")).toBe("next_page_token: cursor_99");
		expect(scrub("secretion: 4.2, tokenizer: bert, max_tokens: 4096")).toBe(
			"secretion: 4.2, tokenizer: bert, max_tokens: 4096",
		);
		expect(scrub("file /Users/alice/Documents/repos/project/src/index.ts")).toBe(
			"file /Users/alice/Documents/repos/project/src/index.ts",
		);
		expect(scrub("Edit foo/bar/baz.ts cleanly")).toBe("Edit foo/bar/baz.ts cleanly");
		expect(scrub("sha256 b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9")).toBe(
			"sha256 b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
		);
	});

	test("scrubs URL passwords containing @, #, /, or ? completely in < 1 ms", () => {
		// Warm up JIT before timing each case.
		scrub("postgres://u:p@h/d");

		const cases: [string, string][] = [
			["postgres://user:p@ss@db.internal:5432/app", "postgres://user:[REDACTED]@db.internal:5432/app"],
			["postgres://user:p#ss@db.internal/app", "postgres://user:[REDACTED]@db.internal/app"],
			["postgres://user:p/ss@db.internal/app", "postgres://user:[REDACTED]@db.internal/app"],
			["postgres://user:p?ss@db.internal/app", "postgres://user:[REDACTED]@db.internal/app"],
			["postgres://user:p#ss/1?x@db.internal/app", "postgres://user:[REDACTED]@db.internal/app"],
			["https://user:a@b#c/d?e@host.example.com/path", "https://user:[REDACTED]@host.example.com/path"],
		];
		for (const [input, expected] of cases) {
			expect(scrub(input), `URL password leak for ${input}`).toBe(expected);
			const elapsedMs = fastestOfThree(() => scrub(input));
			expect(elapsedMs, `scrub took ${elapsedMs.toFixed(3)}ms on ${input}`).toBeLessThan(1);
		}
	});

	test("scrubs URL passwords before trailing punctuation, markdown, literal escapes, and env hosts in < 1 ms", () => {
		scrub("postgres://u:p@h/d");

		const cases: [string, string][] = [
			["redis://:SuperSecret99@db: refused", "redis://:[REDACTED]@db: refused"],
			["Run `postgres://u:SuperSecret99@db` now", "Run `postgres://u:[REDACTED]@db` now"],
			["**postgres://u:SuperSecret99@db**", "**postgres://u:[REDACTED]@db**"],
			["|postgres://u:SuperSecret99@db|", "|postgres://u:[REDACTED]@db|"],
			["Failed on postgres://u:SuperSecret99@db!", "Failed on postgres://u:[REDACTED]@db!"],
			["postgres://u:SuperSecret99@db\\nnext", "postgres://u:[REDACTED]@db\\nnext"],
			["postgres://u:SuperSecret99@${DB_HOST}:5432/app", "postgres://u:[REDACTED]@${DB_HOST}:5432/app"],
			["postgres://u:SuperSecret99@$DB_HOST/app", "postgres://u:[REDACTED]@$DB_HOST/app"],
		];
		for (const [input, expected] of cases) {
			expect(scrub(input), `URL password leak for ${input}`).toBe(expected);
			const elapsedMs = fastestOfThree(() => scrub(input));
			expect(elapsedMs, `scrub took ${elapsedMs.toFixed(3)}ms on ${input}`).toBeLessThan(1);
		}
	});

	test("scrubs backslash-escaped JSON-in-string credentials and short truncated PEM fragments in < 1 ms", () => {
		const escapedJson =
			'Error payload: "{\\"password\\":\\"MySuperSecret99!\\",\\"api_key\\":\\"KeyVal42abc\\",\\"token\\":\\"tok_9a8B7c6D5e4F3g2H\\"}"';
		const scrubbedDefault = scrub(escapedJson);
		expect(scrubbedDefault).not.toContain("MySuperSecret99!");
		expect(scrubbedDefault).not.toContain("KeyVal42abc");
		expect(scrubbedDefault).not.toContain("tok_9a8B7c6D5e4F3g2H");

		const scrubbedContent = scrub(escapedJson, { isContent: true });
		expect(scrubbedContent).not.toContain("MySuperSecret99!");
		expect(scrubbedContent).not.toContain("KeyVal42abc");
		expect(scrubbedContent).not.toContain("tok_9a8B7c6D5e4F3g2H");
		expect(scrubbedContent).toContain('\\"password\\":\\"[REDACTED]\\"');

		expect(sanitizeErrorMessage(escapedJson)).not.toContain("MySuperSecret99!");

		// Double-quoted values ending in backslash and escaped-JSON values containing escaped quotes
		const trailingBackslash = 'password="Regr3ssionPw\\" next=ok';
		expect(scrub(trailingBackslash)).toBe("[REDACTED] next=ok");
		expect(scrub(trailingBackslash, { isContent: true })).toBe('password="[REDACTED]" next=ok');
		const escapedInnerQuote = '{\\"password\\":\\"p\\\\\\"wSecret99\\",\\"other\\":\\"ok\\"}';
		expect(scrub(escapedInnerQuote)).not.toContain("wSecret99");
		expect(scrub(escapedInnerQuote, { isContent: true })).not.toContain("wSecret99");
		expect(scrub(escapedInnerQuote)).toContain('\\"other\\":\\"ok\\"');

		// Escaped-JSON secret ending in a literal backslash (\\\\ before closing \") must not eat the adjacent key
		const escapedTrailingBackslash = '"{\\"password\\":\\"S3cretPw9x\\\\\\\\\\",\\"api_key\\":\\"N3xtKey42abcQ\\"}"';
		for (const out of [
			scrub(escapedTrailingBackslash),
			scrub(escapedTrailingBackslash, { isContent: true }),
			sanitizeErrorMessage(escapedTrailingBackslash),
		]) {
			expect(out).not.toContain("S3cretPw9x");
			expect(out).not.toContain("N3xtKey42abcQ");
		}
		// Double-quoted value ending in an escaped literal backslash (\\") must also leave adjacent keys intact
		const quotedTrailingEscapedBackslash = '{"password":"S3cretPw9x\\\\","api_key":"N3xtKey42abcQ"}';
		for (const out of [
			scrub(quotedTrailingEscapedBackslash),
			scrub(quotedTrailingEscapedBackslash, { isContent: true }),
		]) {
			expect(out).not.toContain("S3cretPw9x");
			expect(out).not.toContain("N3xtKey42abcQ");
		}

		// Short truncated PEM fragment (<8 base64 chars) and bare truncated header at EOF
		expect(scrub("Intro\n-----BEGIN PRIVATE KEY-----\nMIIE")).toBe("Intro\n[REDACTED]");
		expect(scrub("Intro\n-----BEGIN RSA PRIVATE KEY-----\n")).toBe("Intro\n[REDACTED]");
	});

	test("a quoted value that ends in a backslash does not swallow the next secret on the line", () => {
		const cases: [string, string][] = [
			['$password="Lab9secret\\"; $apiKey="N3xtKey42abcQ"', '$password="[REDACTED]"; $apiKey="[REDACTED]"'],
			['secret="C:\\keys\\v1\\" password="Hunter2Horse9"', 'secret="[REDACTED]" password="[REDACTED]"'],
			['token="Zq8kT2mW5xR7vB3nL9pD\\" note="see below"', 'token="[REDACTED]" note="see below"'],
			['{"password":"a\\"b, cdefgh1234","user":"x"}', '{"password":"[REDACTED]","user":"x"}'],
		];
		for (const [text, expected] of cases) {
			expect(scrub(text, { isContent: true })).toBe(expected);
			expect(scrub(text)).not.toMatch(/Lab9|N3xt|keys|Hunter|Zq8k|cdefgh/);
		}
	});

	test("words after a private key header stay, a key that is cut off does not", () => {
		for (const text of [
			"A PKCS#8 key begins with -----BEGIN PRIVATE KEY----- in PEM form.",
			"The line -----BEGIN PRIVATE KEY----- marks it. Then comes the key.",
		]) {
			expect(scrub(text)).toBe(text);
		}
		expect(scrub("-----BEGIN PRIVATE KEY-----\nMIIE...")).toBe("[REDACTED]...");
		expect(scrub("-----BEGIN PRIVATE KEY----- MIIEvQIB")).toBe("[REDACTED]");
		expect(scrub("-----BEGIN PRIVATE KEY----- MIIBVwIBADANBgkqhkiG9w0BAQEF.")).toBe("[REDACTED].");
	});

	test("scrubs 100,000-char pathological inputs in linear time (< 50 ms, no JWT/URL/email/PEM ReDoS)", () => {
		const inputs = [
			"-eyJ".repeat(25_000),
			"http://".repeat(15_000),
			`${"http://".repeat(15_000)}?`,
			`postgres://u:${"@".repeat(50_000)}`,
			`postgres://u:${`${"a".repeat(70)}@`.repeat(1_400)}`,
			"a".repeat(100_000),
			"a.b.".repeat(25_000),
			`a@${"b.".repeat(50_000)}`,
			`https://example.com?${"a".repeat(100_000)}`,
			`\\"password\\":\\"${"\\".repeat(100_000)}`,
			`password="${"\\".repeat(100_000)}`,
			`password="${'\\" '.repeat(33_000)}`,
			`password="${'\\";='.repeat(25_000)}`,
			"-----BEGIN PRIVATE KEY-----".repeat(4_000),
		];
		for (const payload of inputs) {
			const elapsedMs = fastestOfThree(() => scrub(payload, { redactEmails: true }));
			expect(elapsedMs, `scrub took ${elapsedMs.toFixed(1)}ms on pathological 100k input`).toBeLessThan(50);
		}
	});

	test("scrubData recursively scrubs deeply nested objects/arrays and optionally redacts emails", () => {
		const ghPat = ["github", "pat", "11XYZ", "secret", "value", "12345"].join("_");
		const awsAccess = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
		const awsSecret = [["wJalr", "XUtnFEMI"].join(""), "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");
		const nested = {
			level1: {
				email: "researcher@example.org",
				items: [
					{
						db: "postgresql://user:DbPass123@db.local:5432/elnora",
						gh: ghPat,
						aws: {
							accessKeyId: awsAccess,
							secretAccessKey: awsSecret,
						},
						elnora: ["elnora_live_k1", "elnora_test_k2", "elnora_dev_k3"],
						pem: ["-----BEGIN PRIVATE KEY-----", "MIIBVwIBADANBgkqhkiG9w0BAQEF", "-----END PRIVATE KEY-----"].join(
							"\n",
						),
						contact: "Contact alice.smith+lab@biotech.example for results.",
					},
				],
			},
		};

		const withoutEmailScrub = JSON.stringify(scrubData(nested));
		expect(withoutEmailScrub).not.toContain("DbPass123");
		expect(withoutEmailScrub).not.toContain(ghPat);
		expect(withoutEmailScrub).not.toContain(awsAccess);
		expect(withoutEmailScrub).not.toContain(awsSecret);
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
