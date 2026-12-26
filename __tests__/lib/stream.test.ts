import { afterEach, describe, expect, test, vi } from "vitest";
import { collectStreamResponse, resolveStreamAiServerUrl, type StreamEvent, streamTask } from "../../src/lib/stream.js";

const LOCAL_OPTS = { apiBaseUrl: "http://localhost:8000/api/v1", aiServerBaseUrl: "http://localhost:8000" };

/**
 * Create a mock fetch that returns an SSE-formatted ReadableStream for
 * the AI server stream URL, and a JSON token response for the stream-token URL.
 */
function mockFetchSSE(events: string[], status = 200) {
	const chunks = events.map((e) => new TextEncoder().encode(e));
	let index = 0;

	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (index < chunks.length) {
				controller.enqueue(chunks[index]);
				index++;
			} else {
				controller.close();
			}
		},
	});

	return vi.fn().mockImplementation((url: string) => {
		// Token exchange endpoint — return a mock JWT
		if (typeof url === "string" && url.includes("stream-token")) {
			return Promise.resolve({
				ok: true,
				status: 200,
				json: () => Promise.resolve({ token: "mock-jwt-token" }),
			});
		}
		// SSE stream endpoint
		return Promise.resolve({
			ok: status >= 200 && status < 300,
			status,
			body,
		});
	});
}

function sseEvent(data: Record<string, unknown>): string {
	return `data: ${JSON.stringify(data)}\n\n`;
}

describe("streamTask", () => {
	const originalFetch = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = originalFetch;
		delete process.env.ELNORA_API_URL;
		delete process.env.ELNORA_AI_SERVER_URL;
		delete process.env.ELNORA_ALLOW_CROSS_ORIGIN_STREAM;
	});

	test("parses simple SSE event", async () => {
		globalThis.fetch = mockFetchSSE([sseEvent({ type: "token", content: "Hello" }), sseEvent({ type: "completed" })]);

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events).toHaveLength(2);
		expect(events[0]).toEqual({ type: "token", content: "Hello" });
		expect(events[1]).toEqual({ type: "completed" });
	});

	test("derives AI-server URL from overridden ELNORA_API_URL origin when ELNORA_AI_SERVER_URL is unset", async () => {
		process.env.ELNORA_API_URL = "http://127.0.0.1:5345/api/v1";
		delete process.env.ELNORA_AI_SERVER_URL;
		const fetchMock = mockFetchSSE([sseEvent({ type: "token", content: "Local" }), sseEvent({ type: "completed" })]);
		globalThis.fetch = fetchMock;

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-local", "key")) {
			events.push(event);
		}

		expect(events).toHaveLength(2);
		const urls = fetchMock.mock.calls.map((c) => String(c[0]));
		expect(urls[0]).toBe("http://127.0.0.1:5345/api/v1/auth/stream-token");
		expect(urls[1]).toBe("http://127.0.0.1:5345/ai-server/api/v1/tasks/task-local/stream");
		expect(urls.some((u) => u.includes("platform.elnora.ai"))).toBe(false);
	});

	test("resolveStreamAiServerUrl enforces HTTPS/no-userinfo and blocks unintended cross-origin AI-server mismatches", () => {
		expect(resolveStreamAiServerUrl("http://127.0.0.1:5345/api/v1")).toBe("http://127.0.0.1:5345/ai-server");
		expect(resolveStreamAiServerUrl("https://staging.elnora.ai/api/v1")).toBe("https://staging.elnora.ai/ai-server");
		// Loopback multi-port dev is permitted
		expect(resolveStreamAiServerUrl("http://127.0.0.1:5345/api/v1", { aiServerBaseUrl: "http://127.0.0.1:8000" })).toBe(
			"http://127.0.0.1:8000",
		);

		// Insecure remote HTTP or userinfo must fail
		expect(() =>
			resolveStreamAiServerUrl("https://platform.elnora.ai/api/v1", { aiServerBaseUrl: "http://attacker.invalid" }),
		).toThrow(/SSRF blocked/);
		expect(() =>
			resolveStreamAiServerUrl("https://platform.elnora.ai/api/v1", {
				aiServerBaseUrl: "https://user:pw@platform.elnora.ai/ai-server",
			}),
		).toThrow(/SSRF blocked/);

		// Cross-origin remote host mismatch must fail unless explicitly allowed
		expect(() =>
			resolveStreamAiServerUrl("https://platform.elnora.ai/api/v1", {
				aiServerBaseUrl: "https://evil.example/ai-server",
			}),
		).toThrow(/does not match API origin/);

		// Explicit opt-in succeeds for HTTPS endpoints
		expect(
			resolveStreamAiServerUrl("https://platform.elnora.ai/api/v1", {
				aiServerBaseUrl: "https://ai.staging.elnora.ai",
				allowCrossOrigin: true,
			}),
		).toBe("https://ai.staging.elnora.ai");
	});

	test("one local address does not open the other one to a remote host", () => {
		const resolve = (api: string, ai: string) => () => resolveStreamAiServerUrl(api, { aiServerBaseUrl: ai });
		expect(resolve("http://localhost:8000/api/v1", "https://evil.example")).toThrow(/does not match API origin/);
		expect(resolve("https://platform.elnora.ai/api/v1", "http://localhost:8000")).toThrow(/does not match API origin/);
	});

	test.each([
		["1", true],
		["true", true],
		["0", false],
		["false", false],
	])("ELNORA_ALLOW_CROSS_ORIGIN_STREAM=%s", (value, allowed) => {
		process.env.ELNORA_ALLOW_CROSS_ORIGIN_STREAM = value;
		const aiServerBaseUrl = "https://ai.staging.elnora.ai";
		const resolve = () => resolveStreamAiServerUrl("https://staging.elnora.ai/api/v1", { aiServerBaseUrl });
		if (allowed) expect(resolve()).toBe(aiServerBaseUrl);
		else expect(resolve).toThrow(/does not match API origin/);
	});

	test("blocks redirects during API-key stream token exchange", async () => {
		const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 302 });
		globalThis.fetch = fetchMock;

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events[0]).toMatchObject({ type: "error" });
		expect(fetchMock).toHaveBeenCalledWith(
			expect.stringContaining("stream-token"),
			expect.objectContaining({ redirect: "manual", headers: expect.objectContaining({ "X-API-Key": "key" }) }),
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	test("parses multiple events in single chunk", async () => {
		const combined =
			sseEvent({ type: "think", content: "Searching...", turn: 0 }) +
			sseEvent({ type: "token", content: "Hi" }) +
			sseEvent({ type: "completed" });

		globalThis.fetch = mockFetchSSE([combined]);

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events).toHaveLength(3);
		expect(events[0].type).toBe("think");
		expect(events[1].type).toBe("token");
		expect(events[2].type).toBe("completed");
	});

	test("handles event split across chunks", async () => {
		const fullEvent = `data: {"type":"token","content":"split"}\n\n`;
		const chunk1 = fullEvent.slice(0, 20);
		const chunk2 = fullEvent.slice(20);

		globalThis.fetch = mockFetchSSE([chunk1, chunk2, sseEvent({ type: "completed" })]);

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events.length).toBeGreaterThanOrEqual(1);
		const tokenEvent = events.find((e) => e.type === "token");
		expect(tokenEvent).toBeDefined();
		expect((tokenEvent as { content: string }).content).toBe("split");
	});

	test("stops on completed event", async () => {
		globalThis.fetch = mockFetchSSE([
			sseEvent({ type: "token", content: "before" }),
			sseEvent({ type: "completed" }),
			sseEvent({ type: "token", content: "after" }),
		]);

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events).toHaveLength(2);
		expect(events[1].type).toBe("completed");
	});

	test("stops on error event", async () => {
		globalThis.fetch = mockFetchSSE([
			sseEvent({ type: "error", content: "something failed" }),
			sseEvent({ type: "token", content: "should not appear" }),
		]);

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events).toHaveLength(1);
		expect(events[0].type).toBe("error");
	});

	const questions = ["ask_user", "approval_required", "awaiting_input", "awaiting_approval"];
	test.each(questions)("%s ends the stream and carries its question", async (type) => {
		const fetchMock = mockFetchSSE([
			sseEvent({ type: "token", content: "", replace: true }),
			sseEvent({ type, content: "Which cell line?" }),
		]);
		globalThis.fetch = fetchMock;

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events.at(-1)).toEqual({ type, content: "Which cell line?" });
		// One token exchange and one stream: no reconnect.
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	test("yields error on failed HTTP response", async () => {
		globalThis.fetch = mockFetchSSE([], 401);

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events).toHaveLength(1);
		expect(events[0].type).toBe("error");
		expect((events[0] as { content: string }).content).toContain("401");
	});

	test("handles event: prefix in SSE", async () => {
		globalThis.fetch = mockFetchSSE([`event: token\ndata: {"content":"typed"}\n\n`, sseEvent({ type: "completed" })]);

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events[0].type).toBe("token");
		expect((events[0] as { content: string }).content).toBe("typed");
	});

	test("skips malformed JSON events", async () => {
		globalThis.fetch = mockFetchSSE([
			"data: not-json\n\n",
			sseEvent({ type: "token", content: "valid" }),
			sseEvent({ type: "completed" }),
		]);

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events).toHaveLength(2);
		expect(events[0].type).toBe("token");
	});

	test("a slow token exchange is an error, not the end of the whole wait", async () => {
		globalThis.fetch = vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError"));

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "key", LOCAL_OPTS)) {
			events.push(event);
		}

		expect(events).toEqual([{ type: "error", content: "Failed to get stream token: timed out" }]);
	});

	test("exchanges API key for JWT before connecting to SSE", async () => {
		const mockFn = mockFetchSSE([sseEvent({ type: "completed" })]);
		globalThis.fetch = mockFn;

		const events: StreamEvent[] = [];
		for await (const event of streamTask("task-1", "my-api-key", LOCAL_OPTS)) {
			events.push(event);
		}

		// First call: token exchange
		expect(mockFn).toHaveBeenCalledWith(
			expect.stringContaining("stream-token"),
			expect.objectContaining({ method: "POST" }),
		);

		// Second call: SSE connection with JWT (not API key)
		expect(mockFn).toHaveBeenCalledWith(
			"http://localhost:8000/api/v1/tasks/task-1/stream",
			expect.objectContaining({
				headers: {
					Authorization: "Bearer mock-jwt-token",
					Accept: "text/event-stream",
				},
			}),
		);
	});
});

describe("collectStreamResponse", () => {
	const originalFetch = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	test("collects all token content into string", async () => {
		globalThis.fetch = mockFetchSSE([
			sseEvent({ type: "token", content: "Hello " }),
			sseEvent({ type: "token", content: "World" }),
			sseEvent({ type: "completed" }),
		]);

		const result = await collectStreamResponse("task-1", "key", LOCAL_OPTS);
		expect(result).toBe("Hello World");
	});

	test("a replace token discards the earlier draft", async () => {
		globalThis.fetch = mockFetchSSE([
			sseEvent({ type: "token", content: "I will search now." }),
			sseEvent({ type: "token", content: "The answer is ", replace: true }),
			sseEvent({ type: "token", content: "42." }),
			sseEvent({ type: "completed" }),
		]);

		const result = await collectStreamResponse("task-1", "key", LOCAL_OPTS);
		expect(result).toBe("The answer is 42.");
	});

	test("completed content wins over the collected tokens", async () => {
		globalThis.fetch = mockFetchSSE([
			sseEvent({ type: "token", content: "The answer is 42." }),
			sseEvent({ type: "completed", content: "The answer is 42.\n\nOne file was not saved." }),
		]);

		const result = await collectStreamResponse("task-1", "key", LOCAL_OPTS);
		expect(result).toBe("The answer is 42.\n\nOne file was not saved.");
	});

	test.each([
		["a question", { type: "ask_user", content: "Which cell line?" }],
		["an approval", { type: "approval_required", content: "Approve this?" }],
		["a large-job plan", { type: "completed", content: "The plan.", big_job_plan: { id: "j1" } }],
		["a cut-off reply", { type: "completed", content: "Half.", partial: true, stop_reason: "stall" }],
		["open helpers", { type: "completed", content: "I started 2 helpers.", background_jobs: 2 }],
	])("leaves %s to the saved reply, which carries the status", async (_name, last) => {
		globalThis.fetch = mockFetchSSE([sseEvent({ type: "token", content: "Some text." }), sseEvent(last)]);

		const result = await collectStreamResponse("task-1", "key", LOCAL_OPTS);
		expect(result).toBe("");
	});

	test("throws on error event", async () => {
		globalThis.fetch = mockFetchSSE([sseEvent({ type: "error", content: "Pipeline failed" })]);

		await expect(collectStreamResponse("task-1", "key", LOCAL_OPTS)).rejects.toThrow("Pipeline failed");
	});

	test("scrubs sensitive tokens, SQLAlchemy URLs, presigned query strings, and stack traces in SSE error events", async () => {
		globalThis.fetch = mockFetchSSE([
			sseEvent({
				type: "error",
				content:
					"Upstream failed with Bearer secret_jwt_token_12345 db=postgresql+asyncpg://svc:PgAsyncSecret99@db.internal:5432/prod key=elnora_live_orgA_abcdefgh12345678 url=https://bucket.s3.amazonaws.com/a.pdf?X-Amz-Signature=deadbeef&X-Amz-Security-Token=tok789\n    at Worker.run (/app/worker.ts:42:9)",
			}),
		]);

		let caught: Error | undefined;
		try {
			await collectStreamResponse("task-1", "key", LOCAL_OPTS);
		} catch (err) {
			caught = err as Error;
		}
		expect(caught).toBeDefined();
		expect(caught?.message).not.toContain("secret_jwt_token_12345");
		expect(caught?.message).not.toContain("PgAsyncSecret99");
		expect(caught?.message).not.toContain("elnora_live_orgA_abcdefgh12345678");
		expect(caught?.message).not.toContain("deadbeef");
		expect(caught?.message).not.toContain("tok789");
		expect(caught?.message).not.toContain("at Worker.run");
		expect(caught?.message).toContain("Bearer [REDACTED]");
		expect(caught?.message).toContain("postgresql+asyncpg://svc:[REDACTED]@db.internal:5432/prod");
		expect(caught?.message).toContain("https://bucket.s3.amazonaws.com/a.pdf?[REDACTED]");
	});

	test("yields timeout and cancels reader cleanly when stream stalls mid-draft", async () => {
		const cancelSpy = vi.fn().mockResolvedValue(undefined);
		const stallingBody = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(sseEvent({ type: "token", content: "Draft..." })));
				// Deliberately never close or emit terminal event.
			},
			cancel: cancelSpy,
		});

		globalThis.fetch = vi.fn().mockImplementation((url: string) => {
			if (typeof url === "string" && url.includes("stream-token")) {
				return Promise.resolve({
					ok: true,
					status: 200,
					json: () => Promise.resolve({ token: "mock-jwt-token" }),
				});
			}
			return Promise.resolve({ ok: true, status: 200, body: stallingBody });
		});

		await expect(
			collectStreamResponse("task-1", "key", {
				...LOCAL_OPTS,
				timeoutMs: 500,
			}),
		).rejects.toMatchObject({ code: "RESPONSE_TIMEOUT" });
		expect(cancelSpy).toHaveBeenCalled();
	});
});
