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

import { isUtf8 } from "node:buffer";
import { z } from "zod";
import { hasControlChar, stripControlChars } from "./tty.js";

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
	/** Object fields that stay as they are, at any depth: the user asked for exactly this value. */
	rawFields?: readonly string[];
	/**
	 * The text is an answer or data, not an error message. "Marketing authorization: EMA", `max_token = 4096` and
	 * `password=password` stay, because only a value that looks like a credential is hidden. Its name stays too.
	 */
	isContent?: boolean;
}

const PEM_BEGIN_MARKER = "-----BEGIN ";
const PEM_END_MARKER = "-----END ";
const PEM_HEADER_RE = /^-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----$/;
const PEM_FOOTER_RE = /^-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----$/;
const URL_HOST_START_RE =
	/^(?:\[[0-9a-fA-F:]+\]|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?(?:\.[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?){0,15}\.?)(?::\d{1,5})?(?![A-Za-z0-9_-])/;
const HTTP_HOST_PORT_USER_RE = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i;
const SENSITIVE_QUERY_KEYS = new Set([
	"signature",
	"sig",
	"token",
	"access_token",
	"api_key",
	"apikey",
	"auth",
	"googleaccessid",
	"awsaccesskeyid",
]);
/** `\"` inside a value is a quote, but in `password="abc\"; token="def"` the backslash is its last character. */
const SCRUB_KEY_VALUE_RE =
	/(?<![A-Za-z0-9_.-])(\\?["']?)([A-Za-z0-9_.-]{0,64}(?:api[_-]?key|apikey|service[_-]?key|secret[_-]?(?:access[_-]?)?key(?:[_-]?base)?|access[_-]?key[_-]?id|(?:private|signing|encryption)[_-]?key|password|passwd|passphrase|secret|token)|authorization|set-cookie|cookie|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential|signature)\1(\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?(\[REDACTED\]|\\"(?:[^"\\\r\n]|\\[^"\\\r\n]|\\\\(?:\\\\|\\"|[^"\\\r\n]))+\\"|\\"[^"\r\n]+\\"|"(?:[^"\\\r\n]|\\(?!"[\s;,&|][^"\r\n]*[:=]\s*["'])[^\r\n])+"|"[^"\r\n]+"|'[^'\r\n]+'|[^\s&,;)'"}\]]+)/gi;
/** A value that no credential has: a literal of a programming language, a decimal, or a number below 1000. */
const PLAIN_VALUE_RE = /^(?:none|null|nil|undefined|true|false|[+-]?(?:\d{1,3}|\d*\.\d+))$/i;
/** A special token of a language model: [PAD], <mask>, CLS or "*". */
const MODEL_TOKEN_RE = /^["']?(?:[<[]|.{1,3}["']?$|[A-Z_]{4,8}["']?$)/;
/** `tokenizer.eos_token` */
const CODE_NAME_RE = /^[A-Za-z_]+(?:\.[A-Za-z_]+)+$/;
/** `tokens[i]`, `os.environ["KEY"]` or `getpass.getpass()`. The value ends before the quote, the comma or the closing bracket. */
const CODE_CALL_RE = /^(?:[A-Za-z_]+|[A-Za-z_]\w*\.[\w.]*)[([]/;
const CODE_CALL_END_RE = /^(?:["']|,\s|[)\]](?:$|[\s.,:;()[\]]))/;
const FILE_HASH_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{56}|[0-9a-f]{64}|[0-9a-f]{96}|[0-9a-f]{128})$/i;
/** An id or a hash that is a part of a longer name: `batch-<uuid>`, `sha256-<hash>`, `results_<md5>`. */
const HEX_ID_RE = /(?<![A-Za-z0-9])(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32,128})(?![A-Za-z0-9])/gi;
/** $TOKEN, $env:TOKEN, ${TOKEN}, %(token)s, <your token> or {token} */
const PLACEHOLDER_RE = /^(?:\$[A-Za-z_][\w:]*(?:$|[[.])|[$#%]?[<{[(])/;
const SCRUB_BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const SCRUB_BASIC_AUTH_RE = /\bBasic\s+([A-Za-z0-9+/=]{8,})(?![A-Za-z0-9+/=])/gi;
const SCRUB_JWT_RE = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const SCRUB_KNOWN_SECRET_RE =
	/(?<![A-Za-z0-9_-])(?:elnora_(?:live|test|dev|pair|rt)_[A-Za-z0-9_-]+|github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{20,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|x(?:app|ox[bpears])-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})(?![A-Za-z0-9_-])/g;
/** Keys made of a fixed prefix and hex digits or a uuid. Without this list they look like `batch-<uuid>`, an id. */
const SCRUB_HEX_KEY_RE =
	/(?<![A-Za-z0-9_-])(?:(?:e2b|sbp|sntry[a-z]|do[opr]_v1|pul|rubygems|shippo_(?:live|test)|sgp(?:_(?:[0-9a-f]{16}|local))?)[_-][0-9a-f]{40,64}|lsv2_[a-z]{2}_[0-9a-f]{32}_[0-9a-f]{10}|PMAK-[0-9a-f]{24}-[0-9a-f]{34}|(?:pat-(?:na|eu|ap)\d|HRKU)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?![A-Za-z0-9_-])/gi;
const SCRUB_AWS_SECRET_RE = /(?<![A-Za-z0-9/+._-])[A-Za-z0-9/+]{39}[A-Za-z0-9/+=](?![A-Za-z0-9/+=_-]|\.[A-Za-z0-9])/g;
// Also after a slash or a dot, where webhook links carry their key.
const SCRUB_HIGH_ENTROPY_RE = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{40,}(?![\w/\\-]|\.[A-Za-z0-9])/g;
const PATH_WORD_SEGMENT_RE =
	/^(?:[a-z]+[0-9]*|[0-9]+|[A-Z][a-z]+[0-9]*|[a-z]+(?:[A-Z][a-z0-9]*)+|[A-Z][a-z]+(?:[A-Z][a-z0-9]*)+)$/;
const SCRUB_EMAIL_RE =
	/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,9}\.[A-Za-z]{2,24}(?![A-Za-z0-9-])/g;

const SENSITIVE_EXACT_KEYS = new Set([
	"password",
	"passwd",
	"passphrase",
	"pwd",
	"secret",
	"client_secret",
	"secret_key",
	"secret_key_base",
	"secret_access_key",
	"aws_secret_access_key",
	"api_key",
	"apikey",
	"x_api_key",
	"x_service_key",
	"access_token",
	"refresh_token",
	"id_token",
	"auth_token",
	"stream_token",
	"session_token",
	"bearer_token",
	"aws_session_token",
	"token",
	"private_key",
	"authorization",
	"cookie",
	"cookies",
	"set_cookie",
]);

const BENIGN_TOKEN_KEYS = new Set(["page_token", "next_page_token", "continuation_token", "cancel_token"]);

function normalizeObjectKey(key: string): string {
	return key
		.trim()
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/[\s-]+/g, "_");
}

function isSensitiveObjectKey(key: string): boolean {
	const norm = normalizeObjectKey(key);
	if (!norm || BENIGN_TOKEN_KEYS.has(norm)) return false;
	if (SENSITIVE_EXACT_KEYS.has(norm)) return true;
	return (
		norm.endsWith("password") ||
		norm.endsWith("passwd") ||
		norm.endsWith("passphrase") ||
		norm.endsWith("_secret") ||
		norm.endsWith("_secret_key") ||
		norm.endsWith("_secret_access_key") ||
		norm.endsWith("_api_key") ||
		norm.endsWith("_apikey") ||
		norm.endsWith("_private_key") ||
		norm.endsWith("_token")
	);
}

function isSchemeChar(code: number): boolean {
	return (
		(code >= 97 && code <= 122) || // a-z
		(code >= 65 && code <= 90) || // A-Z
		(code >= 48 && code <= 57) || // 0-9
		code === 43 || // +
		code === 45 || // -
		code === 46 // .
	);
}

function isAlphaCode(code: number): boolean {
	return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function isBase64PayloadCode(code: number): boolean {
	return (
		(code >= 65 && code <= 90) ||
		(code >= 97 && code <= 122) ||
		(code >= 48 && code <= 57) ||
		code === 43 || // +
		code === 47 || // /
		code === 61 // =
	);
}

function isWhitespaceCode(code: number): boolean {
	return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

/**
 * Linear O(n) PEM private key scrubber covering both complete BEGIN..END blocks
 * and truncated BEGIN + base64 payloads without regex backtracking.
 */
function scrubPemPrivateKeys(text: string): string {
	let pos = 0;
	let lastEmitted = 0;
	let noMoreEnd = false;
	const parts: string[] = [];

	while (pos < text.length) {
		const beginIdx = text.indexOf(PEM_BEGIN_MARKER, pos);
		if (beginIdx === -1) break;

		const headerClose = text.indexOf("-----", beginIdx + PEM_BEGIN_MARKER.length);
		if (headerClose === -1 || headerClose - beginIdx > 72) {
			pos = beginIdx + PEM_BEGIN_MARKER.length;
			continue;
		}
		const header = text.slice(beginIdx, headerClose + 5);
		if (!PEM_HEADER_RE.test(header)) {
			pos = beginIdx + PEM_BEGIN_MARKER.length;
			continue;
		}

		const bodyStart = headerClose + 5;
		let matchedEnd = -1;

		if (!noMoreEnd) {
			let searchFrom = bodyStart;
			while (searchFrom < text.length) {
				const endIdx = text.indexOf(PEM_END_MARKER, searchFrom);
				if (endIdx === -1) {
					noMoreEnd = true;
					break;
				}
				const endClose = text.indexOf("-----", endIdx + PEM_END_MARKER.length);
				if (endClose === -1) {
					noMoreEnd = true;
					break;
				}
				if (endClose - endIdx <= 72 && PEM_FOOTER_RE.test(text.slice(endIdx, endClose + 5))) {
					matchedEnd = endClose + 5;
					break;
				}
				searchFrom = endIdx + PEM_END_MARKER.length;
			}
		}

		if (matchedEnd !== -1) {
			parts.push(text.slice(lastEmitted, beginIdx), "[REDACTED]");
			lastEmitted = matchedEnd;
			pos = matchedEnd;
			continue;
		}

		// Truncated PEM key: redact any whitespace + base64 fragment (even <8 chars on mid-secret EOF)
		// or a bare header truncated right at end-of-stream.
		let scan = bodyStart;
		while (scan < text.length && isWhitespaceCode(text.charCodeAt(scan))) {
			scan++;
		}
		if (scan > bodyStart && scan < text.length && isBase64PayloadCode(text.charCodeAt(scan))) {
			const payloadStart = scan;
			scan++;
			while (scan < text.length) {
				const c = text.charCodeAt(scan);
				if (isBase64PayloadCode(c) || isWhitespaceCode(c)) {
					scan++;
				} else {
					break;
				}
			}
			// "-----BEGIN PRIVATE KEY----- in PEM form." is prose.
			const isKey =
				scan === text.length || scan - payloadStart >= 20 || /[\r\n]/.test(text.slice(bodyStart, payloadStart));
			if (isKey) {
				parts.push(text.slice(lastEmitted, beginIdx), "[REDACTED]");
				lastEmitted = scan;
				pos = scan;
				continue;
			}
		} else if (scan === text.length) {
			parts.push(text.slice(lastEmitted, beginIdx), "[REDACTED]");
			lastEmitted = scan;
			pos = scan;
			continue;
		}

		pos = Math.max(bodyStart, scan);
	}

	if (parts.length === 0) return text;
	parts.push(text.slice(lastEmitted));
	return parts.join("");
}

function hasSensitiveQuery(query: string, options?: ScrubOptions): boolean {
	const lower = query.toLowerCase();
	if (
		lower.includes("x-amz-") ||
		lower.includes("x-goog-") ||
		lower.includes("googleaccessid=") ||
		lower.includes("awsaccesskeyid=")
	) {
		return true;
	}
	let start = 0;
	while (start < lower.length) {
		const amp = lower.indexOf("&", start);
		const end = amp === -1 ? lower.length : amp;
		const eq = lower.indexOf("=", start);
		if (eq !== -1 && eq < end) {
			const key = lower.slice(start, eq);
			if (SENSITIVE_QUERY_KEYS.has(key) && (!options?.isContent || looksRandom(query.slice(eq + 1, end)))) return true;
		}
		if (amp === -1) break;
		start = amp + 1;
	}
	return false;
}

function findCredentialAtIndex(scheme: string, rest: string, colonIdx: number): number {
	if (colonIdx > 128) return -1;
	if (rest.slice(colonIdx, colonIdx + 3) === "://") return -1;
	for (let i = 0; i < colonIdx; i++) {
		const ch = rest[i];
		if (ch === "/" || ch === "?" || ch === "#" || ch === "@") return -1;
	}
	const user = rest.slice(0, colonIdx);
	if (
		(scheme === "http" || scheme === "https") &&
		HTTP_HOST_PORT_USER_RE.test(user) &&
		/^\d{1,5}\//.test(rest.slice(colonIdx + 1, colonIdx + 8))
	) {
		return -1;
	}

	// Scan right-to-left for the last '@' followed by a valid authority host[:port],
	// so passwords containing '@', '#', '/', or '?' are redacted in full.
	let searchFrom = rest.length - 1;
	while (searchFrom > colonIdx + 1) {
		const atIdx = rest.lastIndexOf("@", searchFrom);
		if (atIdx <= colonIdx + 1) break;
		const hostCandidate = rest.slice(atIdx + 1, atIdx + 265);
		if (hostCandidate.length > 0 && URL_HOST_START_RE.test(hostCandidate)) {
			return atIdx;
		}
		searchFrom = atIdx - 1;
	}
	return -1;
}

/**
 * Strictly O(n) linear `indexOf("://")` URL scrubber for both:
 *   1. Credentialed URLs (`scheme://user:password@host`), including passwords with `@`, `#`, `/`, or `?`.
 *   2. Presigned / credentialed HTTP(S) query strings (`?X-Amz-...`, `?X-Goog-...`, `?token=...`, etc.).
 */
function scrubUrls(text: string, options?: ScrubOptions): string {
	let pos = 0;
	let lastEmitted = 0;
	const parts: string[] = [];

	while (pos < text.length) {
		const sepIdx = text.indexOf("://", pos);
		if (sepIdx === -1) break;

		// Walk backwards up to 32 chars to find the URL scheme.
		let schemeStart = sepIdx;
		const minStart = Math.max(0, sepIdx - 32);
		while (schemeStart > minStart && isSchemeChar(text.charCodeAt(schemeStart - 1))) {
			schemeStart--;
		}
		if (
			schemeStart === sepIdx ||
			!isAlphaCode(text.charCodeAt(schemeStart)) ||
			(schemeStart > 0 && isSchemeChar(text.charCodeAt(schemeStart - 1)))
		) {
			pos = sepIdx + 3;
			continue;
		}

		const afterScheme = sepIdx + 3;
		let urlEnd = afterScheme;
		while (urlEnd < text.length) {
			const c = text.charCodeAt(urlEnd);
			if (c <= 32 || c === 34 || c === 39 || c === 60 || c === 62) {
				break;
			}
			urlEnd++;
		}

		const scheme = text.slice(schemeStart, sepIdx).toLowerCase();
		let rest = text.slice(afterScheme, urlEnd);
		let changed = false;
		let querySearchStart = 0;

		if (rest.includes("@")) {
			const colonIdx = rest.indexOf(":");
			if (colonIdx !== -1) {
				const atIdx = findCredentialAtIndex(scheme, rest, colonIdx);
				if (atIdx !== -1) {
					const prefix = `${rest.slice(0, colonIdx + 1)}[REDACTED]`;
					querySearchStart = prefix.length + 1;
					rest = `${prefix}${rest.slice(atIdx)}`;
					changed = true;
				}
			}
		}

		if (scheme === "http" || scheme === "https") {
			const qIdx = rest.indexOf("?", querySearchStart);
			if (qIdx > querySearchStart && qIdx + 1 < rest.length) {
				const query = rest.slice(qIdx + 1);
				if (hasSensitiveQuery(query, options)) {
					rest = `${rest.slice(0, qIdx + 1)}[REDACTED]`;
					changed = true;
				}
			}
		}

		if (changed) {
			parts.push(text.slice(lastEmitted, afterScheme), rest);
			lastEmitted = urlEnd;
		}
		pos = urlEnd;
	}

	if (parts.length === 0) return text;
	parts.push(text.slice(lastEmitted));
	return parts.join("");
}

function shannonEntropy(str: string): number {
	const freq = new Map<string, number>();
	for (let i = 0; i < str.length; i++) {
		const ch = str[i];
		freq.set(ch, (freq.get(ch) ?? 0) + 1);
	}
	let h = 0;
	for (const count of freq.values()) {
		const p = count / str.length;
		h -= p * Math.log2(p);
	}
	return h;
}

/**
 * Detect standalone 40-char AWS secret access keys containing '/' or '+'
 * while exempting filesystem paths whose segments are normal path words.
 */
function looksLikeAwsSecretKey(token: string): boolean {
	if (token.length !== 40) return false;
	if (token.startsWith("/") || token.endsWith("/") || token.includes("//")) {
		return false;
	}
	if (!token.includes("/") && !token.includes("+")) {
		return false;
	}
	let upper = 0;
	let lower = 0;
	let digits = 0;
	for (let i = 0; i < token.length; i++) {
		const code = token.charCodeAt(i);
		if (code >= 65 && code <= 90) upper++;
		else if (code >= 97 && code <= 122) lower++;
		else if (code >= 48 && code <= 57) digits++;
	}
	if (upper < 3 || lower < 3 || digits < 1) {
		return false;
	}
	if (token.includes("/") && !token.includes("+")) {
		const segments = token.split("/");
		if (segments.every((seg) => PATH_WORD_SEGMENT_RE.test(seg))) {
			return false;
		}
		if (segments.length >= 4) {
			const wordLike = segments.filter((seg) => seg.length >= 2 && PATH_WORD_SEGMENT_RE.test(seg)).length;
			if (wordLike >= Math.ceil(segments.length / 2)) {
				return false;
			}
		}
	}
	return shannonEntropy(token) >= 3.5;
}

/**
 * A random text with digits. Names are made of words and numbers, so their runs of letters and of digits are long:
 * `TCGA-BRCA_DESeq2_padj0-05`, `Clone12DifferentialExpression`, `ENSG00000141510`. In a random text they are short.
 */
function looksRandom(text: string): boolean {
	return text.split(/[^A-Za-z0-9]/).some((part) => part.length >= 12 && hasShortRuns(part));
}

function hasShortRuns(text: string): boolean {
	const chars = text.replace(/[^A-Za-z0-9]/g, "");
	const runs = chars.match(/[A-Z]?[a-z]+|[A-Z]+|\d+/g) ?? [];
	// In a text of one case only a digit ends a run of letters, so the runs are longer.
	const limit = /[a-z]/.test(chars) && /[A-Z]/.test(chars) ? 3.2 : 4.2;
	return /\d/.test(chars) && chars.length / runs.length < limit;
}

/** For a value whose place says that it is a token: dashes in it do not matter. */
function looksLikeToken(value: string): boolean {
	return value.length >= 16 && !/\s/.test(value) && (looksRandom(value) || hasShortRuns(value));
}

/**
 * A bare random text of 40 or more characters. File hashes stay (SHA-1, also of git, to SHA-512), and so do
 * formulas such as SMILES and CIGAR, which repeat a few letters.
 */
function looksLikeHighEntropySecret(token: string): boolean {
	if (FILE_HASH_RE.test(token)) return false;
	const rest = token.replace(HEX_ID_RE, (id) => (id === token ? id : ""));
	return rest.length >= 40 && looksRandom(rest) && hasShortRuns(rest) && shannonEntropy(rest) >= 3.5;
}

/** Whether the value after a name such as `password` or `token` in an answer is a credential. */
function looksLikeCredential(name: string, value: string): boolean {
	const text = value.replace(/^\\?["']|\\?["']$/g, "");
	if (PLACEHOLDER_RE.test(text)) return false;
	// A person chooses a password, so it can be short.
	if (/(?:password|passwd|passphrase)$/.test(name)) {
		return text.length >= 6 && (/\d/.test(text) || (/[!@#$%^&+~]/.test(text) && !/\s/.test(text)));
	}
	if (name.endsWith("token")) return looksLikeToken(text);
	// In code, a name such as `signing_key` is often followed by its type, for example AES256.
	if (/(?:private|signing|encryption)_?key$/.test(name)) return looksRandom(text);
	if (/(?:key|key_id|key_base|secret)$/.test(name)) return text.length >= 6 && /\d/.test(text) && /[A-Za-z]/.test(text);
	return text.length >= 20 && looksRandom(text);
}

/** `next`: the two characters after the value. */
function holdsNoCredential(name: string, separator: string, value: string, next: string): boolean {
	const isToken = name.endsWith("token");
	const isCode = CODE_NAME_RE.test(value) || (CODE_CALL_RE.test(value) && CODE_CALL_END_RE.test(next));
	return (
		PLAIN_VALUE_RE.test(value) ||
		(isToken && MODEL_TOKEN_RE.test(value)) ||
		(isCode && (isToken || /\s=\s/.test(separator)))
	);
}

/** Basic auth is base64 of `user:password`. "Basic DMEM/F12 medium" is not. */
function isBasicAuth(token: string): boolean {
	const bytes = Buffer.from(token, "base64");
	const text = bytes.toString("utf8");
	return isUtf8(bytes) && text.includes(":") && !hasControlChar(text);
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
	if (result.includes("PRIVATE KEY")) {
		result = scrubPemPrivateKeys(result);
	}
	if (result.includes("://")) {
		result = scrubUrls(result, options);
	}
	result = result.replace(
		SCRUB_KEY_VALUE_RE,
		(match, quote: string, keyName: string, sepPart: string, value: string, offset: number, whole: string) => {
			const norm = normalizeObjectKey(keyName);
			const end = offset + match.length;
			const next = whole.slice(end, end + 2);
			if (BENIGN_TOKEN_KEYS.has(norm) || holdsNoCredential(norm, sepPart, value, next)) return match;
			if (options?.isContent) {
				if (!looksLikeCredential(norm, value)) return match;
				const mark = /^\\?["']/.exec(value)?.[0] ?? "";
				return `${match.slice(0, match.length - value.length)}${mark}[REDACTED]${mark}`;
			}
			// "The gene signature: TP53" is prose. A link has Signature=abc, and JSON puts the name in quotes.
			if (norm === "signature" && !quote && sepPart !== "=") return match;
			if (norm === "token" || norm === "secret") {
				const isEq = sepPart.includes("=");
				const isQuotedKey = quote.length > 0;
				const isQuotedVal =
					(value.startsWith('"') && value.endsWith('"')) ||
					(value.startsWith("'") && value.endsWith("'")) ||
					(value.startsWith('\\"') && value.endsWith('\\"'));
				if (isEq || isQuotedKey || isQuotedVal) {
					return "[REDACTED]";
				}
				if (value === "[REDACTED]") {
					return `${keyName}${sepPart}[REDACTED]`;
				}
				if (norm === "token") {
					return /\d/.test(value) && value.length >= 16 ? `${keyName}${sepPart}[REDACTED]` : match;
				}
				// Bare unquoted `secret: <value>`: redact secret-like values, preserve plain prose words.
				if (
					/\d/.test(value) ||
					/[_/+=.-]/.test(value) ||
					(/[a-z]/.test(value) && /[A-Z]/.test(value) && value.length >= 8)
				) {
					return `${keyName}${sepPart}[REDACTED]`;
				}
				return match;
			}
			return "[REDACTED]";
		},
	);
	result = result.replace(SCRUB_BEARER_RE, (match) =>
		options?.isContent && !looksLikeToken(match.slice("Bearer".length).trim()) ? match : "Bearer [REDACTED]",
	);
	result = result.replace(SCRUB_BASIC_AUTH_RE, (match, token: string) =>
		isBasicAuth(token) ? "Basic [REDACTED]" : match,
	);
	if (result.includes("eyJ")) {
		result = result.replace(SCRUB_JWT_RE, "[REDACTED]");
	}
	result = result.replace(SCRUB_KNOWN_SECRET_RE, "[REDACTED]").replace(SCRUB_HEX_KEY_RE, "[REDACTED]");
	if (options?.redactEmails && result.includes("@")) {
		result = result.replace(SCRUB_EMAIL_RE, "[REDACTED]");
	}
	return result;
}

export function scrub(text: string, options?: ScrubOptions): string {
	let result = scrubKnownSecretsOnly(text, options);
	if (result.length >= 40) {
		if (result.includes("/") || result.includes("+")) {
			result = result.replace(SCRUB_AWS_SECRET_RE, (match) => (looksLikeAwsSecretKey(match) ? "[REDACTED]" : match));
		}
		result = result.replace(SCRUB_HIGH_ENTROPY_RE, (match) =>
			looksLikeHighEntropySecret(match) ? "[REDACTED]" : match,
		);
	}
	return result;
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
	const clean = raw
		.replace(/\r?\n[ \t]+at\s[\s\S]*$/m, "")
		.replace(/\r?\n?Traceback \(most recent call last\):[\s\S]*$/i, "")
		.replace(/\r?\n[ \t]+File ".*", line \d+[\s\S]*$/m, "");
	const scrubbed = scrub(stripControlChars(clean.replace(/\s+/g, " ")).trim());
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
			const scrubbedKey = scrub(k, options);
			// A paging marker looks like a key, and the next page needs it whole.
			if (options?.rawFields?.includes(k) || k === "nextCursor") {
				result[k] = v;
			} else if (isSensitiveObjectKey(k)) {
				const holdsText = v !== undefined && v !== null && typeof v !== "boolean" && typeof v !== "number";
				result[scrubbedKey] = holdsText ? "[REDACTED]" : v;
			} else if (typeof v === "string" && isBase64Payload && k === "content") {
				result[scrubbedKey] = scrubKnownSecretsOnly(v, options);
			} else {
				result[scrubbedKey] = scrubDataInternal(v, options, seen);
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
	const message = stripControlChars(scrub(err.message).replace(/\r?\n/g, " "));
	lines.push(`Error: ${message}`);

	if (err instanceof ElnoraError && err.suggestion) {
		const steps = stripControlChars(scrub(err.suggestion), true)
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
