import { afterEach, describe, expect, test, vi } from "vitest";
import { ElnoraApiClient, validateApiUrl, validateBaseUrl, validateUploadUrl } from "../../src/lib/client.js";
import { ElnoraError, NetworkError, ValidationError } from "../../src/lib/errors.js";

describe("SSRF protection — validateApiUrl", () => {
	test("accepts platform.elnora.ai", () => {
		expect(() => validateApiUrl("https://platform.elnora.ai/api/v1/projects")).not.toThrow();
	});

	test("accepts platform.elnora.ai with path and query", () => {
		expect(() => validateApiUrl("https://platform.elnora.ai/api/v1/tasks?page=1")).not.toThrow();
	});

	test("blocks non-HTTPS", () => {
		expect(() => validateApiUrl("http://platform.elnora.ai/api/v1/projects")).toThrow(ElnoraError);
	});

	test("blocks wrong hostname", () => {
		expect(() => validateApiUrl("https://evil.com/api/v1/projects")).toThrow(ElnoraError);
	});

	test("blocks localhost", () => {
		expect(() => validateApiUrl("https://localhost/api/v1/projects")).toThrow(ElnoraError);
	});

	test("blocks userinfo (@) in URL", () => {
		expect(() => validateApiUrl("https://user@platform.elnora.ai/api/v1/projects")).toThrow(ElnoraError);
	});

	test("error has SSRF_BLOCKED code", () => {
		try {
			validateApiUrl("https://evil.com/test");
			expect.unreachable();
		} catch (e) {
			expect((e as ElnoraError).code).toBe("SSRF_BLOCKED");
		}
	});
});

describe("Upload URL validation — validateUploadUrl", () => {
	test("accepts AWS S3 presigned URL", () => {
		expect(() => validateUploadUrl("https://bucket.s3.amazonaws.com/key?X-Amz-Signature=abc")).not.toThrow();
	});

	test("accepts GCS presigned URL", () => {
		expect(() => validateUploadUrl("https://storage.googleapis.com/bucket/key")).not.toThrow();
	});

	test("accepts Azure Blob presigned URL", () => {
		expect(() => validateUploadUrl("https://account.blob.core.windows.net/container/key")).not.toThrow();
	});

	test("blocks non-HTTPS upload URL", () => {
		expect(() => validateUploadUrl("http://bucket.s3.amazonaws.com/key")).toThrow(ValidationError);
	});

	test("blocks unknown host", () => {
		expect(() => validateUploadUrl("https://evil.com/upload")).toThrow(ValidationError);
	});

	test("blocks userinfo in upload URL", () => {
		expect(() => validateUploadUrl("https://user@bucket.s3.amazonaws.com/key")).toThrow(ValidationError);
	});

	test("allows userinfo in query string (not path)", () => {
		// @ in query string should be fine — only path/authority matters
		expect(() => validateUploadUrl("https://bucket.s3.amazonaws.com/key?email=user@example.com")).not.toThrow();
	});
});

describe("Network error mapping", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	// A custom (non-production) baseUrl bypasses the SSRF allowlist so we can
	// drive a real fetch rejection without hitting the network.
	const client = new ElnoraApiClient("elnora_live_test_key", { baseUrl: "https://api.example.test/api/v1" });

	test("DNS failure surfaces host + underlying code + doctor pointer", async () => {
		globalThis.fetch = vi.fn(async () => {
			throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
		}) as typeof fetch;

		await expect(client.get("/projects")).rejects.toMatchObject({
			code: "NETWORK_ERROR",
		});
		try {
			await client.get("/projects");
		} catch (e) {
			const err = e as NetworkError;
			expect(err).toBeInstanceOf(NetworkError);
			expect(err.message).toContain("api.example.test");
			expect(err.message).toContain("ENOTFOUND");
			expect(err.suggestion).toContain("elnora doctor");
		}
	});

	test("connection refused names the host", async () => {
		globalThis.fetch = vi.fn(async () => {
			throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
		}) as typeof fetch;

		try {
			await client.get("/projects");
			throw new Error("expected NetworkError");
		} catch (e) {
			const err = e as NetworkError;
			expect(err).toBeInstanceOf(NetworkError);
			expect(err.message).toContain("ECONNREFUSED");
			expect(err.host).toBe("api.example.test");
		}
	});
});

describe("401 mapping", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	const client = new ElnoraApiClient("elnora_live_test_key", { baseUrl: "https://api.example.test/api/v1" });

	function respond401() {
		globalThis.fetch = vi.fn(
			async () =>
				new Response(JSON.stringify({ errorCode: "UNAUTHORIZED", messages: ["Authentication required."] }), {
					status: 401,
				}),
		) as typeof fetch;
	}

	test("a non-GET 401 mentions the unroutable method", async () => {
		respond401();
		try {
			await client.patch("/tasks/x", { title: "t" });
			throw new Error("expected AuthError");
		} catch (e) {
			const err = e as ElnoraError;
			expect(err.code).toBe("AUTH_FAILED");
			expect(err.suggestion).toContain("PATCH");
			expect(err.suggestion).toContain("405");
		}
	});

	test("a GET 401 keeps the plain API-key suggestion", async () => {
		respond401();
		try {
			await client.get("/tasks/x");
			throw new Error("expected AuthError");
		} catch (e) {
			const err = e as ElnoraError;
			expect(err.code).toBe("AUTH_FAILED");
			expect(err.suggestion).not.toContain("405");
		}
	});
});

describe("Base URL HTTPS/loopback enforcement — validateBaseUrl & ElnoraApiClient", () => {
	const originalEnvUrl = process.env.ELNORA_API_URL;
	const originalFetch = globalThis.fetch;

	afterEach(() => {
		if (originalEnvUrl === undefined) delete process.env.ELNORA_API_URL;
		else process.env.ELNORA_API_URL = originalEnvUrl;
		globalThis.fetch = originalFetch;
		vi.restoreAllMocks();
	});

	test("rejects plaintext http://attacker.invalid before any fetch call", () => {
		const fetchSpy = vi.fn();
		globalThis.fetch = fetchSpy as typeof fetch;

		expect(() => validateBaseUrl("http://attacker.invalid")).toThrow(ElnoraError);
		expect(
			() => new ElnoraApiClient("elnora_live_secret_12345678", { baseUrl: "http://attacker.invalid/api/v1" }),
		).toThrow(ElnoraError);

		process.env.ELNORA_API_URL = "http://attacker.invalid";
		expect(() => new ElnoraApiClient("elnora_live_secret_12345678")).toThrow(ElnoraError);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	test("rejects non-loopback HTTP subdomain spoofing and URL credentials", () => {
		expect(() => validateBaseUrl("http://localhost.attacker.invalid/api/v1")).toThrow(ElnoraError);
		expect(() => validateBaseUrl("http://127.0.0.1.attacker.invalid/api/v1")).toThrow(ElnoraError);
		expect(() => validateBaseUrl("https://user:pass@platform.elnora.ai/api/v1")).toThrow(ElnoraError);
		expect(() => validateBaseUrl("http://user:pass@127.0.0.1:5345/api/v1")).toThrow(ElnoraError);
		expect(() => validateBaseUrl("ftp://platform.elnora.ai/api/v1")).toThrow(ElnoraError);
		expect(() => validateBaseUrl("not-a-url")).toThrow(ElnoraError);
	});

	test("allows https://platform.elnora.ai/api/v1 and loopback HTTP dev URLs", async () => {
		const fetchMock = vi
			.fn()
			.mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
		globalThis.fetch = fetchMock as typeof fetch;

		const prodClient = new ElnoraApiClient("elnora_live_test_12345678", {
			baseUrl: "https://platform.elnora.ai/api/v1",
		});
		expect(await prodClient.get("/health")).toEqual({ ok: true });

		const ipv4Client = new ElnoraApiClient("elnora_live_test_12345678", {
			baseUrl: "http://127.0.0.1:5345/api/v1",
		});
		expect(await ipv4Client.get("/health")).toEqual({ ok: true });

		const localhostClient = new ElnoraApiClient("elnora_live_test_12345678", {
			baseUrl: "http://localhost:5345/api/v1",
		});
		expect(await localhostClient.get("/health")).toEqual({ ok: true });

		const ipv6Client = new ElnoraApiClient("elnora_live_test_12345678", {
			baseUrl: "http://[::1]:5345/api/v1",
		});
		expect(await ipv6Client.get("/health")).toEqual({ ok: true });

		expect(fetchMock).toHaveBeenCalledTimes(4);
	});

	test("getPresignedBytes enforces streaming maxBytes cap and cancels oversized streams", async () => {
		const cancelSpy = vi.fn().mockResolvedValue(undefined);
		let pulls = 0;
		const oversizedStream = new ReadableStream<Uint8Array>({
			pull(controller) {
				pulls++;
				controller.enqueue(new Uint8Array(64).fill(65));
				if (pulls > 100) controller.close();
			},
			cancel: cancelSpy,
		});
		globalThis.fetch = vi.fn().mockResolvedValue(
			new Response(oversizedStream, {
				status: 200,
				headers: { "content-type": "application/octet-stream" },
			}),
		) as typeof fetch;

		const client = new ElnoraApiClient("elnora_live_test_12345678", {
			baseUrl: "https://platform.elnora.ai/api/v1",
		});
		const res = await client.getPresignedBytes("https://bucket.s3.amazonaws.com/output.bin?X-Amz-Signature=abc", {
			maxBytes: 100,
		});
		expect(res.exceededLimit).toBe(true);
		expect(res.bytes.byteLength).toBe(0);
		expect(cancelSpy).toHaveBeenCalled();
	});
});
