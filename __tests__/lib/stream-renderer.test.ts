import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StreamRenderer } from "../../src/lib/stream-renderer.js";

describe("StreamRenderer", () => {
	let stdoutWrite: ReturnType<typeof vi.spyOn>;
	let stderrWrite: ReturnType<typeof vi.spyOn>;
	const originalIsTTY = process.stdout.isTTY;

	/** What the spied stream received, as one text. */
	const written = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.map((c) => String(c[0])).join("");

	beforeEach(() => {
		process.stdout.isTTY = false;
		stdoutWrite = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		stderrWrite = vi.spyOn(process.stderr, "write").mockReturnValue(true);
	});

	afterEach(() => {
		stdoutWrite.mockRestore();
		stderrWrite.mockRestore();
		process.stdout.isTTY = originalIsTTY;
	});

	test("a piped reply holds only the final text", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "token", content: "I will search now." });
		renderer.renderEvent({ type: "token", content: "The answer is 41.", replace: true });
		renderer.renderEvent({ type: "completed", content: "The answer is 42." });
		expect(stdoutWrite).not.toHaveBeenCalled();
		renderer.finish("The answer is 42.");
		expect(written(stdoutWrite)).toBe("The answer is 42.\n");
		renderer.finish("The answer is 42.");
		expect(written(stdoutWrite)).toBe("The answer is 42.\n");
	});

	test("a piped reply without a saved text holds the collected tokens", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "token", content: "Hello " });
		renderer.renderEvent({ type: "token", content: "world" });
		renderer.finish();
		expect(written(stdoutWrite)).toBe("Hello world\n");
	});

	test("a terminal prints only the rest of a longer final text", () => {
		process.stdout.isTTY = true;
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "token", content: "The answer" });
		renderer.renderEvent({ type: "token", content: "The answer is", replace: true });
		renderer.finish("The answer is 42.");
		renderer.finish("The answer is 42.");
		expect(written(stdoutWrite)).toBe("The answer is 42.\n");
	});

	test("a terminal starts a new line for a text that differs from the draft", () => {
		process.stdout.isTTY = true;
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "token", content: "Let me check." });
		renderer.renderEvent({ type: "token", content: "", replace: true });
		renderer.renderEvent({ type: "ask_user", content: "Which cell line?" });
		renderer.finish("Which cell line?");
		expect(written(stdoutWrite)).toBe("Let me check.\nWhich cell line?\n");
	});

	test.each(["awaiting_input", "awaiting_approval"] as const)("a terminal shows the text of %s", (type) => {
		process.stdout.isTTY = true;
		new StreamRenderer({ scrubLineBuffered: true }).renderEvent({ type, content: "May I start?" });
		expect(written(stdoutWrite)).toBe("May I start?\n");
	});

	test("a piped question is printed once", () => {
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "approval_required", content: "Approve this?" });
		renderer.finish("Approve this?");
		expect(written(stdoutWrite)).toBe("Approve this?\n");
	});

	test("writes token content to stdout", () => {
		process.stdout.isTTY = true;
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "token", content: "Hello world" });
		renderer.stopSpinner();
		expect(stdoutWrite).toHaveBeenCalledWith("Hello world");
	});

	test("removes terminal control characters from streamed content", () => {
		process.stdout.isTTY = true;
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
		process.stdout.isTTY = true;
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
		process.stdout.isTTY = true;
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
		process.stdout.isTTY = true;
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

	test("a pipe gets no credentials either", () => {
		const fakeKey = ["elnora", "live", "pipeLeak12345"].join("_");
		const renderer = new StreamRenderer();
		renderer.renderEvent({ type: "token", content: "Key: elnora_" });
		renderer.renderEvent({ type: "completed" });
		renderer.finish(`Key: ${fakeKey}`);
		expect(written(stdoutWrite)).toBe("Key: [REDACTED]\n");
	});

	test("an open line waits for its end, and a stream error does not print half of a credential", () => {
		process.stdout.isTTY = true;
		const fakeKey = ["elnora", "live", "splitLeak12345"].join("_");
		const renderer = new StreamRenderer({ scrubLineBuffered: true });
		renderer.renderEvent({ type: "token", content: "First line\nKey: elnora_li" });
		expect(written(stdoutWrite)).toBe("First line\n");
		renderer.renderEvent({ type: "error", content: "lost" });
		renderer.finish(`First line\nKey: ${fakeKey}`);
		expect(written(stdoutWrite)).toBe("First line\nKey: [REDACTED]\n");
	});

	test("a terminal gets the open line when no saved reply comes, a pipe gets nothing", () => {
		for (const terminal of [true, false]) {
			stdoutWrite.mockClear();
			process.stdout.isTTY = terminal;
			const renderer = new StreamRenderer({ scrubLineBuffered: true });
			renderer.renderEvent({ type: "token", content: "Half a line" });
			renderer.renderEvent({ type: "timeout" });
			renderer.close();
			expect(written(stdoutWrite)).toBe(terminal ? "Half a line" : "");
		}
	});

	test("buffers multi-line PEM private keys and multiline password: values until closed, and scrubs on mid-secret EOF", () => {
		process.stdout.isTTY = true;

		// Complete PEM block streamed line-by-line
		const pemRenderer = new StreamRenderer({ scrubLineBuffered: true });
		pemRenderer.renderEvent({ type: "token", content: "Safe intro\n" });
		expect(written(stdoutWrite)).toBe("Safe intro\n");
		pemRenderer.renderEvent({ type: "token", content: "-----BEGIN RSA PRIVATE KEY-----\n" });
		expect(written(stdoutWrite)).toBe("Safe intro\n");
		pemRenderer.renderEvent({ type: "token", content: "MIIEowIBAAKCAQEA7SecretBodyLine1\n" });
		expect(written(stdoutWrite)).toBe("Safe intro\n");
		pemRenderer.renderEvent({ type: "token", content: "-----END RSA PRIVATE KEY-----\nSafe outro\n" });
		const pemOut = written(stdoutWrite);
		expect(pemOut).not.toContain("SecretBodyLine1");
		expect(pemOut).not.toContain("BEGIN RSA PRIVATE KEY");
		expect(pemOut).toContain("Safe intro\n[REDACTED]\nSafe outro\n");

		// Truncated PEM on mid-secret EOF preserves prior context and still scrubs the partial body
		stdoutWrite.mockClear();
		const truncPem = new StreamRenderer({ scrubLineBuffered: true });
		truncPem.renderEvent({ type: "token", content: "Before key\n-----BEGIN PRIVATE KEY-----\nMIIEowIBAAK99" });
		expect(written(stdoutWrite)).toBe("Before key\n");
		truncPem.close();
		const truncOut = written(stdoutWrite);
		expect(truncOut).toContain("Before key\n");
		expect(truncOut).not.toContain("MIIEowIBAAK99");
		expect(truncOut).toContain("[REDACTED]");

		// Multi-line password:\n<value> streamed across lines and on mid-secret EOF
		stdoutWrite.mockClear();
		const kvRenderer = new StreamRenderer({ scrubLineBuffered: true });
		kvRenderer.renderEvent({ type: "token", content: "Config:\npassword:\n" });
		expect(written(stdoutWrite)).toBe("Config:\n");
		kvRenderer.renderEvent({ type: "token", content: "  MyDbPass99!\nDone\n" });
		const kvOut = written(stdoutWrite);
		expect(kvOut).not.toContain("MyDbPass99!");
		expect(kvOut).toContain("Config:\npassword:\n  [REDACTED]\nDone\n");

		stdoutWrite.mockClear();
		const kvEof = new StreamRenderer({ scrubLineBuffered: true });
		kvEof.renderEvent({ type: "token", content: "Header\npassword:\n\nMidStreamSecret42" });
		expect(written(stdoutWrite)).toBe("Header\n");
		kvEof.close();
		const kvEofOut = written(stdoutWrite);
		expect(kvEofOut).toContain("Header\n");
		expect(kvEofOut).not.toContain("MidStreamSecret42");
		expect(kvEofOut).toContain("[REDACTED]");
	});

	test.each([
		["a sentence", "Check that the first line is `-----BEGIN PRIVATE KEY-----`.\n"],
		[
			"a key on one line",
			'{ "private_key": "-----BEGIN PRIVATE KEY-----\\nYOUR_KEY\\n-----END PRIVATE KEY-----\\n",\n"client_id": "113284720194857362910" }\n',
		],
	])("%s that names a private key header does not hold back the lines after it", (_what, mention) => {
		process.stdout.isTTY = true;
		const renderer = new StreamRenderer({ scrubLineBuffered: true });
		renderer.renderEvent({ type: "token", content: mention });
		renderer.renderEvent({ type: "token", content: "1. Heat the plate to 95 C.\n" });
		expect(written(stdoutWrite)).toContain("1. Heat the plate to 95 C.\n");
	});

	test("a key with header fields, indentation or line numbers is held until its end", () => {
		process.stdout.isTTY = true;
		const body = "MIIEowIBAAKCAQEA7bq0/8+Zk3v1xT9sYpLmN4cD6eF2gH5jK8nQ0rS1tU3vW5xY".slice(0, 64);
		const renderer = new StreamRenderer({ scrubLineBuffered: true });
		for (const line of [
			"-----BEGIN RSA PRIVATE KEY-----",
			"Proc-Type: 4,ENCRYPTED",
			"DEK-Info: AES-256-CBC,0F1E2D3C",
			"",
			`    "${body}\\n" +`,
			`12  ${body}`,
			"13  aB3xT9sYpLmN4c==",
		]) {
			renderer.renderEvent({ type: "token", content: `${line}\n` });
			expect(written(stdoutWrite)).toBe("");
		}
		renderer.renderEvent({ type: "token", content: "-----END RSA PRIVATE KEY-----\nDone.\n" });
		expect(written(stdoutWrite)).toBe("[REDACTED]\nDone.\n");
	});
});
