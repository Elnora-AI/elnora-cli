/**
 * Terminal renderer for SSE stream events.
 *
 * Design: status (thinking, tools) → stderr, content (tokens) → stdout.
 * This makes streaming pipeable: elnora tasks send ... --stream > response.txt
 */

import pc from "picocolors";
import { sanitizeErrorMessage, scrub } from "./errors.js";
import type { StreamEvent } from "./stream.js";
import { isColorEnabled, stripControlChars } from "./tty.js";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_INTERVAL_MS = 80;

export class StreamRenderer {
	private spinnerInterval: ReturnType<typeof setInterval> | null = null;
	private spinnerFrame = 0;
	private currentLabel = "";
	private useColor: boolean;
	private quiet: boolean;
	private scrubLineBuffered: boolean;
	private tokenBuffer = "";

	constructor(opts?: { quiet?: boolean; scrubLineBuffered?: boolean }) {
		this.useColor = isColorEnabled();
		this.quiet = opts?.quiet ?? false;
		this.scrubLineBuffered = opts?.scrubLineBuffered ?? false;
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
				const clean = stripControlChars(event.content, true);
				if (this.scrubLineBuffered) {
					this.tokenBuffer += clean;
					const lastNewline = this.tokenBuffer.lastIndexOf("\n");
					if (lastNewline !== -1) {
						const ready = this.tokenBuffer.slice(0, lastNewline + 1);
						this.tokenBuffer = this.tokenBuffer.slice(lastNewline + 1);
						process.stdout.write(scrub(ready));
					}
				} else {
					process.stdout.write(scrub(clean));
				}
				break;
			}

			case "completed":
			case "done":
			case "awaiting_input":
			case "awaiting_approval":
				this.stopSpinner();
				this.flushTokenBuffer();
				process.stdout.write("\n");
				break;

			case "error":
				this.stopSpinner();
				this.flushTokenBuffer();
				process.stderr.write(
					`\n${this.useColor ? pc.red("Error:") : "Error:"} ${sanitizeErrorMessage(event.content)}\n`,
				);
				break;

			case "timeout":
				this.stopSpinner();
				this.flushTokenBuffer();
				process.stderr.write(`\n${this.useColor ? pc.yellow("Stream timed out.") : "Stream timed out."}\n`);
				break;
		}
	}

	flushTokenBuffer(): void {
		if (this.tokenBuffer.length > 0) {
			const remaining = this.tokenBuffer;
			this.tokenBuffer = "";
			process.stdout.write(scrub(remaining));
		}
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
