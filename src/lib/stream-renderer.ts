/**
 * Terminal renderer for SSE stream events.
 *
 * Design: status (thinking, tools) → stderr, content (tokens) → stdout.
 * This makes streaming pipeable: elnora tasks send ... --stream > response.txt
 *
 * The platform can withdraw a draft. A terminal shows the reply while it is written, line by line with
 * `scrubLineBuffered`, and the corrected text on a new line; a pipe or file gets only the final text,
 * from finish().
 */

import pc from "picocolors";
import { sanitizeErrorMessage, scrub } from "./errors.js";
import type { StreamEvent } from "./stream.js";
import { isColorEnabled, isTTY, stripControlChars } from "./tty.js";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_INTERVAL_MS = 80;

const PEM_BEGIN_LINE_RE = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/;
const PEM_END_LINE_RE = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/;
const PEM_BODY_LINE_RE = /[A-Za-z0-9+/]{20}|\b(?:Proc-Type|DEK-Info):/;
/** Two words, numbers or names on one line. In a key only the lines above can be like this. */
const PROSE_LINE_RE = /[A-Za-z0-9][^A-Za-z0-9+/=\\]+[A-Za-z0-9]/;
/** Complete line ending in a secret key label whose value may arrive on the next line. */
const MULTILINE_SECRET_KEY_LINE_RE =
	/(?<![A-Za-z0-9_.-])["']?(?:[A-Za-z0-9_.-]{0,64}(?:api[_-]?key|apikey|service[_-]?key|secret[_-]?(?:access[_-]?)?key(?:[_-]?base)?|access[_-]?key[_-]?id|(?:private|signing|encryption)[_-]?key|password|passwd|passphrase|secret|token)|authorization|set-cookie|cookie|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential|signature)["']?\s*[:=]\s*(?:(?:Bearer|Basic)\s*)?$/i;

/**
 * Return the largest complete-line prefix of `pending` that is safe to scrub and flush now.
 * Holds back an unclosed PEM private key block or a trailing secret key label (`password:\n`)
 * so header/key context stays attached when the following lines arrive or on mid-secret EOF.
 * A header that is followed by prose, and not by a key, is only a mention and holds back nothing.
 */
function safeFlushCutoff(pending: string): number {
	const lastNewline = pending.lastIndexOf("\n") + 1;
	if (lastNewline === 0) return 0;

	let openPemStart: number | null = null;
	let pemHasBody = false;
	let lastNonEmptyStart = -1;
	let lastNonEmptyLine = "";
	let pos = 0;

	while (pos < lastNewline) {
		const nl = pending.indexOf("\n", pos);
		const lineEnd = nl === -1 || nl >= lastNewline ? lastNewline : nl + 1;
		const line = pending.slice(pos, lineEnd).replace(/[\r\n]+$/, "");

		if (openPemStart === null) {
			if (line.includes("PRIVATE KEY") && PEM_BEGIN_LINE_RE.test(line)) {
				const closed = PEM_END_LINE_RE.test(line.slice(line.lastIndexOf("-----BEGIN ")));
				openPemStart = closed ? null : pos;
				pemHasBody = false;
			}
		} else if (line.includes("PRIVATE KEY") && PEM_END_LINE_RE.test(line)) {
			openPemStart = null;
		} else if (PEM_BODY_LINE_RE.test(line)) {
			pemHasBody = true;
		} else if (!pemHasBody && PROSE_LINE_RE.test(line)) {
			openPemStart = null;
		}

		if (line.trim().length > 0) {
			lastNonEmptyStart = pos;
			lastNonEmptyLine = line;
		}

		pos = lineEnd;
	}

	if (openPemStart !== null) return openPemStart;
	if (lastNonEmptyStart !== -1 && MULTILINE_SECRET_KEY_LINE_RE.test(lastNonEmptyLine)) {
		return lastNonEmptyStart;
	}
	return lastNewline;
}

export class StreamRenderer {
	private spinnerInterval: ReturnType<typeof setInterval> | null = null;
	private spinnerFrame = 0;
	private currentLabel = "";
	private useColor: boolean;
	private quiet: boolean;
	/** Print tokens as they come (stdout is a terminal). */
	private live: boolean;
	/** Print only whole lines while the reply is written: a secret can arrive in several tokens. */
	private scrubLineBuffered: boolean;
	/** The reply so far. */
	private reply = "";
	/** The part of the reply that is on stdout. */
	private printed = "";
	private lineEnded = false;

	constructor(opts?: { quiet?: boolean; scrubLineBuffered?: boolean }) {
		this.useColor = isColorEnabled();
		this.live = isTTY();
		this.quiet = opts?.quiet ?? false;
		this.scrubLineBuffered = opts?.scrubLineBuffered ?? false;
	}

	/** The reply as the stream told it so far. */
	get text(): string {
		return this.reply;
	}

	renderEvent(event: StreamEvent): void {
		switch (event.type) {
			case "think":
				this.startSpinner((event as { content: string }).content);
				break;

			case "tool_start": {
				const ev = event as { label?: string; tool: string };
				this.startSpinner(ev.label?.trim() ? ev.label : `Using ${ev.tool}…`);
				break;
			}

			case "tool_end":
				this.stopSpinner();
				break;

			case "progress":
				this.startSpinner((event as { content: string }).content);
				break;

			case "token": {
				this.stopSpinner();
				this.reply = event.replace ? event.content : this.reply + event.content;
				if (this.live) this.printReply(!this.scrubLineBuffered);
				break;
			}

			case "completed":
			case "done":
			case "awaiting_input":
			case "awaiting_approval":
			case "ask_user":
			case "approval_required":
				this.stopSpinner();
				if (event.content) this.reply = event.content;
				if (this.live) {
					this.printReply();
					this.endLine();
				}
				break;

			case "error":
				this.stopSpinner();
				process.stderr.write(
					`\n${this.useColor ? pc.red("Error:") : "Error:"} ${sanitizeErrorMessage(event.content)}\n`,
				);
				break;

			case "timeout":
				this.stopSpinner();
				process.stderr.write(`\n${this.useColor ? pc.yellow("Stream timed out.") : "Stream timed out."}\n`);
				break;
		}
	}

	/** Print what is still missing. The saved reply wins: the platform adds notices after the last token. */
	finish(finalText?: string): void {
		this.stopSpinner();
		if (finalText) this.reply = finalText;
		this.printReply();
		if (this.reply) this.endLine();
	}

	/** Stop without a saved reply. A terminal still gets the line that was open. */
	close(): void {
		this.stopSpinner();
		if (this.live) this.printReply();
	}

	private printReply(withOpenLine = true): void {
		let ready: string;
		if (withOpenLine) {
			ready = this.reply;
		} else if (this.reply.startsWith(this.printed)) {
			const pending = this.reply.slice(this.printed.length);
			ready = this.reply.slice(0, this.printed.length + safeFlushCutoff(pending));
		} else {
			ready = this.reply.slice(0, safeFlushCutoff(this.reply));
		}
		if (ready === this.printed) return;
		const continues = ready.startsWith(this.printed);
		if (!continues) this.endLine();
		const missing = continues ? ready.slice(this.printed.length) : ready;
		this.printed = ready;
		if (!missing) return;
		process.stdout.write(scrub(stripControlChars(missing, true), { isContent: true }));
		this.lineEnded = false;
	}

	private endLine(): void {
		if (!this.lineEnded) process.stdout.write("\n");
		this.lineEnded = true;
	}

	private startSpinner(label: string): void {
		// --quiet suppresses progress chrome; tokens (stdout) and errors still show.
		if (this.quiet) return;

		this.stopSpinner();
		this.currentLabel = scrub(stripControlChars(label));
		this.spinnerFrame = 0;

		// Only animate in TTY
		if (!process.stderr.isTTY) {
			process.stderr.write(`  ${this.currentLabel}\n`);
			return;
		}

		this.writeSpinnerFrame();
		this.spinnerInterval = setInterval(() => {
			this.spinnerFrame = (this.spinnerFrame + 1) % SPINNER_FRAMES.length;
			this.writeSpinnerFrame();
		}, SPINNER_INTERVAL_MS);
	}

	private writeSpinnerFrame(): void {
		const frame = SPINNER_FRAMES[this.spinnerFrame];
		const text = this.useColor ? pc.dim(`${frame} ${this.currentLabel}`) : `${frame} ${this.currentLabel}`;
		process.stderr.write(`\r  ${text}`);
	}

	stopSpinner(): void {
		if (this.spinnerInterval) {
			clearInterval(this.spinnerInterval);
			this.spinnerInterval = null;
			// Clear spinner line
			if (process.stderr.isTTY) {
				process.stderr.write("\r\x1b[K");
			}
		}
	}
}
