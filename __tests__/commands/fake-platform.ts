import { vi } from "vitest";

interface FakeRequest {
	body: Record<string, unknown>;
	headers: Record<string, string>;
}

/** What a route answers: a Response, a value that is sent as JSON, or a function that makes one of them. */
type Answer = unknown | ((request: FakeRequest) => unknown);

export const TASK_ID = "550e8400-e29b-41d4-a716-446655440000";

/** Give the answers in order, then repeat the last one. */
export function inOrder(...answers: unknown[]): () => unknown {
	let next = 0;
	return () => answers[Math.min(next++, answers.length - 1)];
}

export function status(code: number, message = "refused"): Response {
	return new Response(JSON.stringify({ message }), { status: code });
}

/** An event stream that ends after the given events. A client that reconnects gets only what it missed. */
export function sse(...events: Record<string, unknown>[]): (request: FakeRequest) => Response {
	return ({ headers }) => {
		const lastSeen = Number(headers["Last-Event-ID"] ?? -1);
		const frames = events.map((e, id) => `id: ${id}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
		return new Response(frames.slice(lastSeen + 1).join(""));
	};
}

/** A saved reply, newer than the message that was sent (sequence 1). */
export function saved(content: string, metadata: Record<string, unknown> = { status: "completed" }, sequence = 2) {
	return { items: [{ role: "assistant", sequence, content, metadata }] };
}

/** Waits of up to 15 seconds take no time, but the clock moves on as if they did. */
export function skipWaits() {
	const realSetTimeout = globalThis.setTimeout;
	const realNow = Date.now;
	let skipped = 0;
	vi.spyOn(Date, "now").mockImplementation(() => realNow() + skipped);
	vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms = 0) => {
		if (ms > 15_000) return realSetTimeout(fn, ms);
		return realSetTimeout(() => {
			skipped += ms;
			fn();
		}, 0);
	}) as typeof setTimeout);
}

/**
 * Replace the network with the given routes ("GET /tasks/x/messages"); anything else answers 404.
 * Waits between requests and retries take no time. Returns the requests that were made.
 */
export function fakePlatform(routes: Record<string, Answer>) {
	const all: Record<string, Answer> = {
		"POST /auth/stream-token": { token: "stream-token" },
		"POST /tasks": { id: TASK_ID },
		[`POST /tasks/${TASK_ID}/messages`]: { id: "m1", sequence: 1 },
		[`GET /tasks/${TASK_ID}/model-calls`]: { items: [], hasMore: false },
		...routes,
	};
	const requests: { route: string; body: Record<string, unknown> }[] = [];

	vi.stubEnv("ELNORA_API_KEY", "test-key");
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
			const route = `${init?.method ?? "GET"} ${new URL(input).pathname.replace(/^.*\/api\/v1/, "")}`;
			const body = init?.body ? JSON.parse(init.body) : {};
			requests.push({ route, body });
			const answer = all[route];
			const value = typeof answer === "function" ? answer({ body, headers: init?.headers ?? {} }) : answer;
			if (value === undefined) return status(404, "not found");
			return value instanceof Response ? value.clone() : new Response(JSON.stringify(value));
		}),
	);

	skipWaits();
	return { requests, routes: () => requests.map((r) => r.route) };
}

/** Catch what the command prints. */
export function captureOutput(terminal = false) {
	const wasTTY = process.stdout.isTTY;
	process.stdout.isTTY = terminal;
	const text = { out: "", err: "" };
	const out = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		text.out += String(chunk);
		return true;
	});
	const err = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		text.err += String(chunk);
		return true;
	});
	const log = vi.spyOn(console, "log").mockImplementation((line) => {
		text.out += `${line}\n`;
	});
	return {
		text,
		restore() {
			for (const spy of [out, err, log]) spy.mockRestore();
			process.stdout.isTTY = wasTTY;
		},
	};
}
