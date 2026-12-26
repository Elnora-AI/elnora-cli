import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StreamRenderer } from "../../src/lib/stream-renderer.js";

describe("StreamRenderer", () => {
	let stdoutWrite: ReturnType<typeof vi.spyOn>;
	let stderrWrite: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		stdoutWrite = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		stderrWrite = vi.spyOn(process.stderr, "write").mockReturnValue(true);
	});

	afterEach(() => {
		stdoutWrite.mockRestore();
		stderrWrite.mockRestore();
	});

	test("writes token content to stdout", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "token", content: "Hello world" });
		renderer.stopSpinner();
		expect(stdoutWrite).toHaveBeenCalledWith("Hello world");
	});

	test("removes terminal control characters from streamed content", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "think", content: "plan\u001bning" });
		renderer.renderEvent({ type: "progress", content: "work\u007fing" });
		renderer.renderEvent({ type: "tool_start", tool: "search\u009b" });
		renderer.renderEvent({ type: "token", content: "one\u001b\ntwo\u0007\tthree" });
		renderer.renderEvent({ type: "error", content: "fail\u0007ed" });
		renderer.stopSpinner();
		expect(stdoutWrite).toHaveBeenCalledWith("one\ntwo\tthree");
		const status = stderrWrite.mock.calls.map((c) => String(c[0])).join("");
		expect(status).toContain("planning");
		expect(status).toContain("working");
		expect(status).toContain("Using search…");
		expect(status).toContain("failed");
	});

	test("writes think event to stderr", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "think", content: "Planning approach..." });
		renderer.stopSpinner();
		// Spinner writes to stderr (either animated frame or plain text in non-TTY)
		expect(stderrWrite).toHaveBeenCalled();
	});

	test("quiet:true suppresses spinner/status chrome but still emits tokens", () => {
		const renderer = new StreamRenderer({ quiet: true });
		renderer.renderEvent({ type: "think", content: "Planning approach..." });
		renderer.renderEvent({ type: "tool_start", tool: "pubmed_search" });
		renderer.renderEvent({ type: "progress", content: "Found 8 papers" });
		expect(stderrWrite).not.toHaveBeenCalled();
		renderer.renderEvent({ type: "token", content: "result" });
		expect(stdoutWrite).toHaveBeenCalledWith("result");
	});

	test("writes tool_start event to stderr", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "tool_start", tool: "pubmed_search" });
		renderer.stopSpinner();
		expect(stderrWrite).toHaveBeenCalled();
	});

	test("writes progress event to stderr", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "progress", content: "Found 8 papers" });
		renderer.stopSpinner();
		expect(stderrWrite).toHaveBeenCalled();
	});

	test("writes newline on completed", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "completed" });
		expect(stdoutWrite).toHaveBeenCalledWith("\n");
	});

	test("writes error to stderr", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "error", content: "Pipeline failed" });
		const output = stderrWrite.mock.calls.map((c) => String(c[0])).join("");
		expect(output).toContain("Error:");
		expect(output).toContain("Pipeline failed");
	});

	test("scrubs tokens, presigned query strings, SQLAlchemy DB URLs, and stack traces on error and status events", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({
			type: "progress",
			content: "Connecting to postgresql+asyncpg://svc:StatusDbPass99@db.internal:5432/app",
		});
		renderer.renderEvent({
			type: "error",
			content:
				"Failed with Bearer secret_tok_abc123 and postgresql+asyncpg://svc:ErrDbPass99@db.internal:5432/app and https://bucket.s3.amazonaws.com/out.pdf?X-Amz-Signature=sig999\n    at run (/app/stream.ts:1:1)",
		});
		const output = stderrWrite.mock.calls.map((c) => String(c[0])).join("");
		expect(output).not.toContain("secret_tok_abc123");
		expect(output).not.toContain("StatusDbPass99");
		expect(output).not.toContain("ErrDbPass99");
		expect(output).not.toContain("sig999");
		expect(output).not.toContain("at run");
		expect(output).toContain("Bearer [REDACTED]");
		expect(output).toContain("postgresql+asyncpg://svc:[REDACTED]@db.internal:5432/app");
		expect(output).toContain("https://bucket.s3.amazonaws.com/out.pdf?[REDACTED]");
	});

	test("writes timeout to stderr", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "timeout" });
		const output = stderrWrite.mock.calls.map((c) => String(c[0])).join("");
		expect(output).toContain("timed out");
	});

	test("scrubs credentials in streamed token output (both immediate and line-buffered across chunks)", () => {
		const fakeKey = ["elnora", "live", "streamTokenLeak12345"].join("_");
		const immediate = new StreamRenderer();
		immediate.renderEvent({ type: "token", content: `Key: ${fakeKey} and postgres://u:p@ss@db.internal/app` });
		immediate.stopSpinner();
		const immOut = stdoutWrite.mock.calls.map((c) => String(c[0])).join("");
		expect(immOut).not.toContain(fakeKey);
		expect(immOut).not.toContain("p@ss");
		expect(immOut).toContain("Key: [REDACTED]");
		expect(immOut).toContain("postgres://u:[REDACTED]@db.internal/app");

		stdoutWrite.mockClear();
		const buffered = new StreamRenderer({ scrubLineBuffered: true });
		buffered.renderEvent({ type: "token", content: "Key: elnora_" });
		buffered.renderEvent({ type: "token", content: "live_streamTokenLeak12345\nDB: postgres://u:p@" });
		buffered.renderEvent({ type: "token", content: "ss@db.internal/app" });
		buffered.renderEvent({ type: "completed" });
		const bufOut = stdoutWrite.mock.calls.map((c) => String(c[0])).join("");
		expect(bufOut).not.toContain(fakeKey);
		expect(bufOut).not.toContain("p@ss");
		expect(bufOut).toContain("Key: [REDACTED]\n");
		expect(bufOut).toContain("DB: postgres://u:[REDACTED]@db.internal/app\n");
	});
});
