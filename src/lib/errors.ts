/**
 * Error hierarchy and credential scrubbing for the Elnora CLI.
 *
 * Port of: elnora-cli/src/elnora/lib/errors.py (220 lines)
 *
 * Output contract:
 *   Success: JSON to stdout, exit 0
 *   Error:   JSON to stderr, exit 1-6
 *   Warning: JSON to stderr, exit 0
 */

import { z } from "zod";

// ---------------------------------------------------------------------------
// Error hierarchy
// ---------------------------------------------------------------------------

export interface ElnoraErrorOptions {
	suggestion?: string;
	code?: string;
}

export class ElnoraError extends Error {
	readonly code: string;
	readonly suggestion: string | undefined;

	constructor(message: string, options?: ElnoraErrorOptions) {
		super(message);
		this.name = "ElnoraError";
		this.code = options?.code ?? "ELNORA_ERROR";
		this.suggestion = options?.suggestion;
	}
}

export class AuthError extends ElnoraError {
	constructor(message?: string, options?: { suggestion?: string }) {
		super(message ?? "No Elnora API key found. Set ELNORA_API_KEY environment variable.", {
			code: "AUTH_FAILED",
			suggestion: options?.suggestion ?? "Get your API key from platform.elnora.ai > Settings > API Keys",
		});
		this.name = "AuthError";
	}
}

export class NotFoundError extends ElnoraError {
	constructor(entity: string, identifier: string) {
		super(`${entity} not found: ${identifier}`, {
			code: "NOT_FOUND",
			suggestion: "Check the identifier and try again.",
		});
		this.name = "NotFoundError";
	}
}

export class RateLimitError extends ElnoraError {
	constructor(message?: string) {
		super(message ?? "Elnora API rate limit exceeded.", {
			code: "RATE_LIMITED",
			suggestion: "Wait a moment and retry.",
		});
		this.name = "RateLimitError";
	}
}

export class ValidationError extends ElnoraError {
	constructor(message: string, suggestion?: string) {
		super(message, { code: "VALIDATION_ERROR", suggestion });
		this.name = "ValidationError";
	}
}

export class ServerError extends ElnoraError {
	constructor(message?: string) {
		super(message ?? "Elnora API server error.", {
			code: "SERVER_ERROR",
			suggestion: "Try again later. If the issue persists, contact support@elnora.ai.",
		});
		this.name = "ServerError";
	}
}

/**
 * Network-layer failure (DNS resolution, connection refused, timeout, etc.).
 *
 * Unlike a bare `fetch failed`, this names the actual host the CLI tried to
 * reach and the underlying cause, and points the user at `elnora doctor` for
 * connectivity diagnostics — so the next agent or human sees ground truth in
 * the error itself. Mirrors the AuthError pattern above.
 */
export class NetworkError extends ElnoraError {
	readonly host: string | undefined;

	constructor(host?: string, cause?: string) {
		const target = host ? ` reaching ${host}` : "";
		const reason = cause ? ` (${cause})` : "";
		super(`Network error${target}${reason}`, {
			code: "NETWORK_ERROR",
			suggestion: host
				? `Run 'elnora doctor' to diagnose connectivity, then confirm ${host} is reachable from this machine.`
				: "Run 'elnora doctor' to diagnose connectivity.",
		});
		this.name = "NetworkError";
		this.host = host;
	}
}

/** Distinct exit codes per error type — matches Python CLI exactly. */
export const EXIT_CODES = new Map<new (...args: never[]) => ElnoraError, number>([
	[ValidationError, 2],
	[AuthError, 3],
	[NotFoundError, 4],
	[RateLimitError, 5],
	[ServerError, 6],
]);

// ---------------------------------------------------------------------------
// Credential scrubbing
// ---------------------------------------------------------------------------

export interface ScrubOptions {
	/** Redact email addresses (PII) — enabled for trace exports. */
	redactEmails?: boolean;
}

const SCRUB_PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const SCRUB_PEM_TRUNCATED_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s]+[A-Za-z0-9+/=\s]{20,}/g;
const SCRUB_DB_URL_RE =
	/\b((?:postgres(?:ql)?|rediss?|mongodb(?:\+srv)?|mysql|amqps?):\/\/)([^\s"'<>/:@]*):([^\s"'<>/@]+)@/gi;
const SCRUB_PRESIGNED_URL_RE =
	/(https?:\/\/[^\s"'<>?]+)\?([^\s"'<>]*?(?:X-Amz-|X-Goog-|GoogleAccessId=|AWSAccessKeyId=|(?:^|&)(?:Signature|sig|token|access_token|api_key|apiKey|auth)=)[^\s"'<>]*)/gi;
const SCRUB_KEY_VALUE_RE =
	/"?(?:ELNORA_API_KEY|ELNORA_MCP_API_KEY|ELNORA_MCP_SERVICE_KEY|AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|aws_access_key_id|aws_secret_access_key|aws_session_token|awsSecretAccessKey|secret_access_key|secretAccessKey|secret_key|private_key|api_key|apiKey|x-api-key|x-service-key|authorization|refresh_token|access_token|stream_token|streamToken|client_secret|X-Amz-Signature|X-Amz-Security-Token|X-Amz-Credential|X-Goog-Signature|X-Goog-Credential|Signature)"?\s*[=:]\s*"?(?:Bearer\s+)?([^\s"'&,;}\]]+)"?/gi;
const SCRUB_BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const SCRUB_KNOWN_SECRET_RE =
	/\b(?:elnora_(?:live|test|dev|pair|rt)_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g;
const SCRUB_AWS_SECRET_RE = /(?<![A-Za-z0-9/+=._-])[A-Za-z0-9/+]{39}[A-Za-z0-9/+=](?![A-Za-z0-9/+=_-]|\.[A-Za-z0-9])/g;
const SCRUB_HIGH_ENTROPY_RE = /(?<![./\\])[A-Za-z0-9_-]{40,}(?![.\w/\\])/g;
const SCRUB_EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

function shannonEntropy(str: string): number {
	const freq = new Map<string, number>();
	for (const ch of str) freq.set(ch, (freq.get(ch) ?? 0) + 1);
	let h = 0;
	for (const count of freq.values()) {
		const p = count / str.length;
		h -= p * Math.log2(p);
	}
	return h;
}

/**
 * Detect standalone 40-char AWS secret access keys containing '/' or '+'
 * while avoiding filesystem paths and URLs.
 */
function looksLikeAwsSecretKey(token: string): boolean {
	if (token.startsWith("/") || token.endsWith("/") || token.includes("//")) {
		return false;
	}
	if (!token.includes("/") && !token.includes("+")) {
		return false;
	}
	if (!/[A-Z]/.test(token) || !/[a-z]/.test(token) || !/[0-9]/.test(token)) {
		return false;
	}
	return shannonEntropy(token) >= 3.5;
}

/**
 * Heuristic guard: distinguish real random credentials from long
 * scientific kebab-case / snake-case identifiers or filenames that contain digits
 * (e.g. `2026-12-25_rna-seq-differential-expression-cohort-01`).
 */
function looksLikeHighEntropySecret(token: string): boolean {
	// Pure 64-char lowercase hex strings are SHA-256 digests (e.g. trace provenance), not secrets.
	if (/^[0-9a-f]{64}$/.test(token)) {
		return false;
	}
	if (!/\d/.test(token) || !/[a-zA-Z]/.test(token)) {
		return false;
	}
	// Multi-segment human words separated by hyphens/underscores (3+ delimiters) are identifiers/filenames.
	const delimiters = (token.match(/[-_]/g) ?? []).length;
	if (delimiters >= 3) {
		return false;
	}
	if (delimiters === 0) {
		// Pure alphanumeric 40+ char string with letters + digits (e.g. hex/base36/base62 secret).
		return shannonEntropy(token) >= 3.5;
	}
	// 1-2 delimiters: require mixed case + high entropy so hyphenated IDs aren't redacted.
	if (!/[a-z]/.test(token) || !/[A-Z]/.test(token)) {
		return false;
	}
	return shannonEntropy(token) >= 4.2;
}

function scrubKnownSecretsOnly(text: string, options?: ScrubOptions): string {
	let result = text;
	const envKeys = ["ELNORA_API_KEY", "ELNORA_MCP_API_KEY", "ELNORA_MCP_SERVICE_KEY"];
	for (const envVar of envKeys) {
		const key = process.env[envVar];
		if (key && result.includes(key)) {
			result = result.replaceAll(key, "[REDACTED]");
		}
	}
	result = result.replace(SCRUB_PEM_PRIVATE_KEY_RE, "[REDACTED]");
	result = result.replace(SCRUB_PEM_TRUNCATED_KEY_RE, "[REDACTED]");
	result = result.replace(SCRUB_DB_URL_RE, "$1$2:[REDACTED]@");
	result = result.replace(SCRUB_PRESIGNED_URL_RE, "$1?[REDACTED]");
	result = result.replace(SCRUB_KEY_VALUE_RE, "[REDACTED]");
	result = result.replace(SCRUB_BEARER_RE, "Bearer [REDACTED]");
	result = result.replace(SCRUB_KNOWN_SECRET_RE, "[REDACTED]");
	if (options?.redactEmails) {
		result = result.replace(SCRUB_EMAIL_RE, "[REDACTED]");
	}
	return result;
}

export function scrub(text: string, options?: ScrubOptions): string {
	let result = scrubKnownSecretsOnly(text, options);
	result = result.replace(SCRUB_AWS_SECRET_RE, (match) => (looksLikeAwsSecretKey(match) ? "[REDACTED]" : match));
	return result.replace(SCRUB_HIGH_ENTROPY_RE, (match) => (looksLikeHighEntropySecret(match) ? "[REDACTED]" : match));
}

/**
 * Sanitize an error or raw error message before writing to stderr or surfacing
 * across process/MCP boundaries: strips raw stack traces, removes control/ANSI
 * sequences, collapses to a single line, scrubs credentials/tokens/presigned
 * URL query strings, and bounds length.
 */
export function sanitizeErrorMessage(err: unknown, maxLength = 500): string {
	const raw = err instanceof Error ? err.message : String(err ?? "");
	// Drop JS/Node stack frames and Python tracebacks if present in the message.
	let clean = raw
		.replace(/\r?\n\s+at\s+[\s\S]*$/m, "")
		.replace(/\r?\n?Traceback \(most recent call last\):[\s\S]*$/i, "")
		.replace(/\r?\n\s+File ".*", line \d+[\s\S]*$/m, "");
	// Strip ANSI escape sequences and non-printable control chars, collapsing whitespace to single line.
	// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional sanitization of terminal escape/control sequences
	clean = clean.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
	clean = clean.replace(/[\r\n\t]+/g, " ");
	let singleLine = "";
	for (let i = 0; i < clean.length; i++) {
		const code = clean.charCodeAt(i);
		if (code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f)) {
			singleLine += clean[i];
		}
	}
	const scrubbed = scrub(singleLine.replace(/\s{2,}/g, " ").trim());
	if (scrubbed.length > maxLength) {
		return `${scrubbed.slice(0, maxLength - 1)}…`;
	}
	return scrubbed || "Unknown error";
}

function scrubDataInternal(obj: unknown, options: ScrubOptions | undefined, seen: WeakSet<object>): unknown {
	if (typeof obj === "string") return scrub(obj, options);
	if (obj === null || typeof obj !== "object") return obj;
	if (seen.has(obj)) return "[CIRCULAR]";
	seen.add(obj);
	try {
		if (Array.isArray(obj)) {
			return obj.map((item) => scrubDataInternal(item, options, seen));
		}
		if (obj instanceof Date) {
			return obj.toISOString();
		}
		const rec = obj as Record<string, unknown>;
		const isBase64Payload = rec.encoding === "base64";
		const result: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(rec)) {
			if (
				typeof v === "string" &&
				((isBase64Payload && k === "content") || (k === "sha256" && /^[0-9a-f]{64}$/i.test(v)))
			) {
				result[k] = scrubKnownSecretsOnly(v, options);
			} else {
				result[k] = scrubDataInternal(v, options, seen);
			}
		}
		return result;
	} finally {
		seen.delete(obj);
	}
}

export function scrubData(obj: unknown, options?: ScrubOptions): unknown {
	return scrubDataInternal(obj, options, new WeakSet<object>());
}

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

export function getExitCode(err: Error): number {
	if (err instanceof ElnoraError && err.code === "RESPONSE_TIMEOUT") return 124;
	for (const [ErrorClass, code] of EXIT_CODES) {
		if (err instanceof ErrorClass) return code;
	}
	return 1;
}

export function formatErrorPayload(err: Error): Record<string, string> {
	const payload: Record<string, string> = { error: scrub(err.message) };
	if (err instanceof ElnoraError) {
		payload.code = err.code;
		if (err.suggestion) payload.suggestion = scrub(err.suggestion);
	} else {
		payload.code = err.constructor.name;
	}
	return payload;
}

/**
 * Human-friendly error output for TTY terminals.
 * Renders the same data as formatErrorPayload but as readable text, not JSON.
 */
export function formatErrorForHuman(err: Error): string {
	const lines: string[] = [];
	const message = scrub(err.message);
	lines.push(`Error: ${message}`);

	if (err instanceof ElnoraError && err.suggestion) {
		const steps = scrub(err.suggestion)
			.split("\n")
			.map((s) => s.trim())
			.filter(Boolean);
		if (steps.length === 1) {
			lines.push("", `  ${steps[0]}`);
		} else {
			lines.push("", "Next steps:");
			for (const step of steps) {
				lines.push(`  ${step}`);
			}
		}
	}

	return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Zod → ValidationError
// ---------------------------------------------------------------------------

/**
 * Convert a thrown error into a clean ValidationError when it is a Zod parse
 * failure, so a mistyped argument surfaces as e.g. "projectId: Invalid UUID"
 * (exit code 2) instead of a wall of serialized ZodError JSON. Non-Zod errors
 * are returned unchanged.
 */
export function toValidationError(err: unknown): Error {
	if (err instanceof z.ZodError) {
		const first = err.issues[0];
		const field = first?.path.length ? first.path.join(".") : "input";
		const message = first?.message ?? "Invalid input";
		const more = err.issues.length > 1 ? ` (+${err.issues.length - 1} more)` : "";
		return new ValidationError(
			`${field}: ${message}${more}`,
			"Run the command with --help to see the expected inputs.",
		);
	}
	return err instanceof Error ? err : new Error(String(err));
}
