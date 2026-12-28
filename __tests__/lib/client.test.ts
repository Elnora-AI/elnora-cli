import { createServer, type IncomingHttpHeaders, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ElnoraApiClient, validateApiUrl, validateBaseUrl, validateUploadUrl } from "../../src/lib/client.js";
import { ElnoraError, NetworkError, ServerError, ValidationError } from "../../src/lib/errors.js";

const realFetch = globalThis.fetch;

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

describe("an API error that is an object, not text", () => {
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	const client = new ElnoraApiClient("elnora_live_test_key", { baseUrl: "https://api.example.test/api/v1" });

	test.each([
		["error with a message", { error: { code: "bad_name", message: "The name is taken." } }, "The name is taken."],
		["message with a message", { message: { message: "The name is taken." } }, "The name is taken."],
		["error beside an unreadable message", { message: { id: 7 }, error: "The name is taken." }, "The name is taken."],
		["error without a message", { error: { code: "bad_name" } }, '{"error":{"code":"bad_name"}}'],
		["messages as objects", { messages: [{ message: "Too long." }, { message: "Taken." }] }, "Too long. Taken."],
		["message as a list of texts", { message: ["Too long.", "Taken."] }, "Too long. Taken."],
	])("%s", async (_name, body, expected) => {
		globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(body), { status: 400 })) as typeof fetch;
		const err = await client.get("/tasks/x").catch((e: unknown) => e as ElnoraError);
		expect(err).toBeInstanceOf(ValidationError);
		expect(err).toHaveProperty("message", expected);
	});
});

describe("a run on another server says try again", () => {
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	const client = new ElnoraApiClient("elnora_live_test_key", { baseUrl: "https://api.example.test/api/v1" });

	function respond(status: number, error: string) {
		globalThis.fetch = vi.fn(
			async () => new Response(JSON.stringify({ error, task_id: "t-1" }), { status }),
		) as typeof fetch;
		return client.post("/tasks/t-1/stop").then(
			() => expect.unreachable(),
			(e: unknown) => e as ElnoraError,
		);
	}

	test("409 run_elsewhere", async () => {
		const err = await respond(409, "run_elsewhere");
		expect(err.message).toBe("The run cannot be reached at this moment. Try again in a second.");
		expect(err.code).toBe("CONFLICT");
	});

	test.each(["owner_unavailable", "run_state_unavailable"])("503 %s", async (code) => {
		const err = await respond(503, code);
		expect(err.message).toBe("The run could not be checked at this moment. Try again in a second.");
		expect(err).toBeInstanceOf(ServerError);
	});

	test("any other text stays as it is", async () => {
		expect((await respond(409, "already_stopped")).message).toBe("already_stopped");
		expect((await respond(503, "busy")).message).toContain('Server error (HTTP 503): {"error":"busy"');
	});
});

describe("Transfers against a real server", () => {
	const API_KEY = "elnora_live_test_key";
	const servers: Server[] = [];

	beforeEach(() => {
		globalThis.fetch = realFetch;
	});

	afterEach(() => {
		vi.restoreAllMocks();
		for (const server of servers.splice(0)) {
			server.close();
			server.closeAllConnections();
		}
	});

	async function serve(listener: RequestListener): Promise<string> {
		const server = createServer(listener);
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	}

	async function failure(call: Promise<unknown>): Promise<ElnoraError> {
		return call.then(
			() => expect.unreachable(),
			(e: unknown) => e as ElnoraError,
		);
	}

	describe("putPresignedBytes", () => {
		const LINK = "/bucket/key?X-Amz-Signature=made-up-signature";
		const bigFile = Buffer.alloc(8 * 1024 * 1024, 7);

		test("a slow upload that keeps moving is not cut", async () => {
			// Larger than what the system's own network buffers take at once. The host pauses only at the start,
			// so that emptying those buffers at the end does not look like an upload that stopped.
			const file = Buffer.alloc(64 * 1024 * 1024, 7);
			let received = 0;
			let pauses = 0;
			let headers: IncomingHttpHeaders = {};
			const base = await serve((req, res) => {
				headers = req.headers;
				let sincePause = 0;
				req.on("data", (chunk: Buffer) => {
					received += chunk.length;
					sincePause += chunk.length;
					if (sincePause < 512 * 1024 || pauses === 24) return;
					sincePause = 0;
					pauses++;
					req.pause();
					setTimeout(() => req.resume(), 50);
				});
				req.on("end", () => res.end());
			});
			// fetch cannot do this: it gives up on long uploads by itself.
			const fetchSpy = vi.spyOn(globalThis, "fetch");
			const client = new ElnoraApiClient(API_KEY, { baseUrl: base, idleTimeout: 800 });

			const started = Date.now();
			await client.putPresignedBytes(`${base}${LINK}`, file, "text/plain");

			expect(Date.now() - started).toBeGreaterThan(800);
			expect(received).toBe(file.length);
			expect(headers["content-type"]).toBe("text/plain");
			expect(headers["content-length"]).toBe(String(file.length));
			expect(fetchSpy).not.toHaveBeenCalled();
		});

		test.each<[string, RequestListener]>([
			["a stalled upload stops with a NetworkError", () => {}],
			["a storage host that takes the file and never answers does not hang the command", (req) => void req.resume()],
		])("%s", async (_name, listener) => {
			const base = await serve(listener);
			const client = new ElnoraApiClient(API_KEY, { baseUrl: base, idleTimeout: 400 });

			const err = await failure(client.putPresignedBytes(`${base}${LINK}`, bigFile, "text/plain"));

			expect(err).toBeInstanceOf(NetworkError);
			expect(err.message).toContain("127.0.0.1");
			expect(err.message).toContain("400ms");
			expect(err.message).toContain("The upload link may have expired. Run the command again.");
			expect(err.message).not.toContain("made-up-signature");
		});

		test("a storage host that cannot be reached gives a NetworkError without the link", async () => {
			const base = await serve(() => {});
			await new Promise((resolve) => servers.pop()?.close(resolve));
			const client = new ElnoraApiClient(API_KEY, { baseUrl: base });

			const err = await failure(client.putPresignedBytes(`${base}${LINK}`, Buffer.from("x"), "text/plain"));

			expect(err).toBeInstanceOf(NetworkError);
			expect(err.message).toContain("ECONNREFUSED");
			expect(err.message).not.toContain("made-up-signature");
		});

		test.each([403, 307])("a refused storage PUT gives UPLOAD_PUT_FAILED (%i)", async (status) => {
			let calls = 0;
			const base = await serve((req, res) => {
				calls++;
				req.resume();
				req.on("end", () => res.writeHead(status, { Location: "/elsewhere" }).end("Request has expired"));
			});
			const client = new ElnoraApiClient(API_KEY, { baseUrl: base });

			const err = await failure(client.putPresignedBytes(`${base}${LINK}`, Buffer.from("x"), "text/plain"));

			expect(err.code).toBe("UPLOAD_PUT_FAILED");
			expect(err.message).toContain(`HTTP ${status}`);
			expect(err.message).toContain("Request has expired");
			expect(calls).toBe(1);
		});

		test("an empty file is uploaded", async () => {
			let length: string | undefined;
			const base = await serve((req, res) => {
				length = req.headers["content-length"];
				req.resume();
				req.on("end", () => res.end());
			});
			await new ElnoraApiClient(API_KEY, { baseUrl: base }).putPresignedBytes(`${base}${LINK}`, Buffer.alloc(0), "a/b");
			expect(length).toBe("0");
		});
	});

	describe("downloads", () => {
		type Download = (
			client: ElnoraApiClient,
			base: string,
			maxBytes?: number,
		) => ReturnType<ElnoraApiClient["getBytes"]>;
		const getBytes: Download = (client, _base, maxBytes) => client.getBytes("/file", { maxBytes });
		const getPresigned: Download = (client, base, maxBytes) => client.getPresignedBytes(`${base}/file`, { maxBytes });
		const getDirect: Download = (client, _base, maxBytes) =>
			client.getBytesFollowingStorageRedirect("/file", { maxBytes });
		const getRedirected: Download = (client, _base, maxBytes) =>
			client.getBytesFollowingStorageRedirect("/redirect", { maxBytes });
		const all: [string, Download][] = [
			["getBytes", getBytes],
			["getPresignedBytes", getPresigned],
			["getBytesFollowingStorageRedirect without a redirect", getDirect],
			["getBytesFollowingStorageRedirect", getRedirected],
		];

		/** Answers /redirect with a link to /file, and everything else with the listener. */
		function serveFile(listener: RequestListener): Promise<string> {
			return serve((req, res) => {
				if (req.url === "/redirect") res.writeHead(302, { Location: "/file" }).end();
				else listener(req, res);
			});
		}

		test.each(all)("a download that keeps sending is not cut at the total limit: %s", async (_name, download) => {
			const base = await serveFile((_req, res) => {
				let sent = 0;
				const timer = setInterval(() => {
					res.write("0123456789");
					if (++sent < 12) return;
					clearInterval(timer);
					res.end();
				}, 100);
			});
			const client = new ElnoraApiClient(API_KEY, { baseUrl: base, timeout: 600, idleTimeout: 600 });

			const { bytes } = await download(client, base);

			expect(bytes.toString()).toBe("0123456789".repeat(12));
		});

		test.each(all)("a download that goes silent stops with a NetworkError: %s", async (_name, download) => {
			const base = await serveFile((_req, res) => void res.write("first"));
			const client = new ElnoraApiClient(API_KEY, { baseUrl: base, idleTimeout: 300 });

			const err = await failure(download(client, base));

			expect(err).toBeInstanceOf(NetworkError);
			expect(err.message).toContain("127.0.0.1");
			expect(err.message).toContain("300ms");
		});

		test.each(all)("a connection lost in the body gives a NetworkError: %s", async (_name, download) => {
			const base = await serveFile((_req, res) => {
				res.writeHead(200, { "Content-Length": "1000" });
				res.write("first", () => res.destroy());
			});
			const client = new ElnoraApiClient(API_KEY, { baseUrl: base });

			const err = await failure(download(client, base));

			expect(err).toBeInstanceOf(NetworkError);
			expect(err.message).toContain("127.0.0.1");
		});

		test.each(all)("%s stops at maxBytes", async (_name, download) => {
			const base = await serveFile((_req, res) => {
				res.write(Buffer.alloc(600));
				setTimeout(() => res.end(Buffer.alloc(600)), 20);
			});
			const client = new ElnoraApiClient(API_KEY, { baseUrl: base });

			const cut = await download(client, base, 1000);
			expect(cut).toMatchObject({ exceededLimit: true, sizeBytes: 1200 });
			expect(cut.bytes.length).toBe(0);

			const whole = await download(client, base, 1200);
			expect(whole).toMatchObject({ exceededLimit: false, sizeBytes: 1200 });
			expect(whole.bytes.length).toBe(1200);
		});

		test("getPresignedBytes trusts a Content-Length above maxBytes", async () => {
			const base = await serveFile((_req, res) =>
				res.writeHead(200, { "Content-Length": "5000" }).end(Buffer.alloc(5000)),
			);
			const client = new ElnoraApiClient(API_KEY, { baseUrl: base });

			const cut = await client.getPresignedBytes(`${base}/file`, { maxBytes: 1000 });

			expect(cut).toMatchObject({ exceededLimit: true, sizeBytes: 5000 });
		});

		test("getBytes returns 0x00-0xFF unchanged", async () => {
			const everyByte = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
			const base = await serveFile((_req, res) => res.end(everyByte));

			const { bytes } = await new ElnoraApiClient(API_KEY, { baseUrl: base }).getBytes("/file");

			expect(bytes.equals(everyByte)).toBe(true);
		});
	});

	test("a JSON answer keeps the total limit, and its error is a NetworkError", async () => {
		const timers: NodeJS.Timeout[] = [];
		const base = await serve((_req, res) => {
			timers.push(setInterval(() => res.write(" "), 50));
		});
		const client = new ElnoraApiClient(API_KEY, { baseUrl: base, timeout: 400 });

		const err = await failure(client.get("/projects"));
		for (const timer of timers) clearInterval(timer);

		expect(err).toBeInstanceOf(NetworkError);
		expect(err.message).toContain("timed out after 400ms");
	});

	test("no request timer stays behind to keep the process alive", async () => {
		const base = await serve((req, res) => {
			if (req.url === "/redirect") res.writeHead(302, { Location: "/ok" });
			else if (req.url === "/refused") res.writeHead(404);
			res.end("{}");
		});
		const client = new ElnoraApiClient(API_KEY, { baseUrl: base, timeout: 170_001, idleTimeout: 170_001 });
		const started = vi.spyOn(globalThis, "setTimeout");
		const cleared = vi.spyOn(globalThis, "clearTimeout");

		await client.get("/ok");
		await client.getBytes("/ok");
		await client.getPresignedBytes(`${base}/ok`);
		await client.getBytesFollowingStorageRedirect("/redirect");
		await failure(client.get("/refused"));

		const timers = started.mock.results.filter((_, i) => started.mock.calls[i]?.[1] === 170_001).map((r) => r.value);
		expect(timers.length).toBeGreaterThan(0);
		const clearedTimers = new Set<unknown>(cleared.mock.calls.map(([timer]) => timer));
		expect(timers.every((timer) => clearedTimers.has(timer))).toBe(true);
	});

	test("never sends the API key to the storage host", async () => {
		const seen: Record<string, IncomingHttpHeaders> = {};
		const storage = await serve((req, res) => {
			seen[`${req.method} ${req.url}`] = req.headers;
			req.resume();
			req.on("end", () => res.end("ok"));
		});
		const api = await serve((req, res) => {
			seen[`${req.method} ${req.url}`] = req.headers;
			res.writeHead(302, { Location: `${storage}/redirected` }).end();
		});
		const client = new ElnoraApiClient(API_KEY, { baseUrl: api });

		await client.getPresignedBytes(`${storage}/get`);
		await client.putPresignedBytes(`${storage}/put`, Buffer.from("x"), "text/plain");
		await client.getBytesFollowingStorageRedirect("/export");

		expect(seen["GET /export"]?.["x-api-key"]).toBe(API_KEY);
		for (const call of ["GET /get", "PUT /put", "GET /redirected"]) {
			expect(seen[call]).toBeDefined();
			expect(JSON.stringify(seen[call])).not.toContain(API_KEY);
		}
	});

	test("a caller that aborts ends the wait for a retry", async () => {
		let calls = 0;
		const base = await serve((_req, res) => {
			calls++;
			res.writeHead(429, { "Retry-After": "30" }).end();
		});
		const abort = new AbortController();
		setTimeout(() => abort.abort(), 200);

		const err = await failure(
			new ElnoraApiClient(API_KEY, { baseUrl: base }).get("/projects", { signal: abort.signal }),
		);

		expect(err.code).toBe("ABORTED");
		expect(calls).toBe(1);
	});

	test("parallel requests past the platform's rate limit slow down instead of failing", async () => {
		vi.useFakeTimers();
		try {
			// A server that allows a burst, and then a steady rate.
			const burst = 100;
			let tokens = burst;
			let refilledAt = Date.now();
			vi.stubGlobal("fetch", async () => {
				const refill = Math.floor((Date.now() - refilledAt) / 200);
				tokens = Math.min(burst, tokens + refill);
				refilledAt += refill * 200;
				if (tokens < 1) return new Response("{}", { status: 429, headers: { "Retry-After": "1" } });
				tokens--;
				await new Promise((resolve) => setTimeout(resolve, 150));
				return new Response("{}");
			});
			const client = new ElnoraApiClient(API_KEY, { baseUrl: "http://127.0.0.1:1" });
			let left = 700;
			const worker = async () => {
				while (left-- > 0) await client.post("/files/upload", {});
			};
			let outcome: unknown;
			void Promise.all(Array.from({ length: 10 }, worker)).then(
				() => (outcome = "done"),
				(e) => (outcome = e),
			);
			await vi.advanceTimersByTimeAsync(200_000);
			expect(outcome).toBe("done");
		} finally {
			vi.useRealTimers();
		}
	});

	test("429 is retried and then succeeds", async () => {
		let calls = 0;
		const base = await serve((_req, res) => {
			if (++calls === 1) res.writeHead(429, { "Retry-After": "0" });
			res.end(JSON.stringify({ calls }));
		});

		await expect(new ElnoraApiClient(API_KEY, { baseUrl: base }).get("/projects")).resolves.toEqual({ calls: 2 });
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
