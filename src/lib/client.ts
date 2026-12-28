/**
 * HTTP client for the Elnora Platform API.
 *
 * Key guarantees:
 * - SSRF protection (hostname allowlist, HTTPS-only, userinfo detection) in production
 * - Redirect blocking (fetch with redirect: 'manual')
 * - Binary-safe downloads (getBytes) & verified presigned uploads (putPresignedBytes)
 * - Retry-After aware exponential backoff on 429 for concurrent benchmark runs
 * - Zero external HTTP dependencies (native fetch; node:https for storage uploads)
 */

import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { text as readText } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { BASE_URL, buildUrl, DEFAULT_HEADERS, ENDPOINTS, PRODUCTION_BASE_URL, VERSION } from "./config.js";
import {
	AuthError,
	ElnoraError,
	NetworkError,
	NotFoundError,
	RateLimitError,
	ServerError,
	scrub,
	ValidationError,
} from "./errors.js";
import { resolveApiKey } from "./profiles.js";
import { sleep } from "./sleep.js";

// ---------------------------------------------------------------------------
// SSRF protection
// ---------------------------------------------------------------------------

const ALLOWED_API_HOSTS = ["platform.elnora.ai"];
const ALLOWED_UPLOAD_EXACT_HOSTS = new Set(["storage.googleapis.com"]);
const ALLOWED_UPLOAD_SUFFIXES = [".amazonaws.com", ".storage.googleapis.com", ".blob.core.windows.net"];
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLoopbackHost(hostname: string): boolean {
	return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

function isLoopbackUrl(url: string): boolean {
	try {
		return isLoopbackHost(new URL(url).hostname);
	} catch {
		return false;
	}
}

/**
 * Validate any configured API or AI-server base/request URL before sending credentials.
 *
 * Enforces:
 * - Syntactically valid URL
 * - No embedded credentials (username/password userinfo)
 * - HTTPS required for all remote hosts; plaintext HTTP permitted ONLY for loopback
 *   addresses (localhost, 127.0.0.1, [::1]) for local development
 */
/**
 * The file name in a Content-Disposition header. `filename*` holds the real name. A plain `filename` beside it
 * has "_" for every letter outside ASCII.
 */
export function fileNameOf(contentDisposition: string | null | undefined): string | undefined {
	const encoded = contentDisposition?.match(/filename\*\s*=\s*UTF-8''([^;\s]+)/i)?.[1];
	if (encoded) {
		try {
			return decodeURIComponent(encoded);
		} catch {
			// Not valid: use the plain name.
		}
	}
	const plain = contentDisposition?.match(/filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\r\n]+))/i);
	return plain?.[1]?.replace(/\\(.)/g, "$1") ?? plain?.[2]?.trim();
}

export function validateBaseUrl(url: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new ElnoraError(`Invalid API URL: refusing malformed endpoint`, {
			code: "SSRF_BLOCKED",
		});
	}
	if (parsed.username || parsed.password) {
		throw new ElnoraError("SSRF blocked: URL contains userinfo (@)", {
			code: "SSRF_BLOCKED",
		});
	}
	if (parsed.protocol === "https:") {
		return parsed;
	}
	if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
		return parsed;
	}
	throw new ElnoraError(
		`SSRF blocked: refusing insecure '${parsed.protocol}' connection to non-loopback host '${parsed.hostname}'. Use HTTPS or a loopback host (localhost, 127.0.0.1, [::1]) for local development.`,
		{ code: "SSRF_BLOCKED" },
	);
}

export function validateApiUrl(url: string): void {
	const parsed = new URL(url);
	if (parsed.protocol !== "https:") {
		throw new ElnoraError(`SSRF blocked: refusing non-HTTPS connection to ${parsed.hostname}`, {
			code: "SSRF_BLOCKED",
		});
	}
	if (!ALLOWED_API_HOSTS.includes(parsed.hostname.toLowerCase())) {
		throw new ElnoraError(`SSRF blocked: refusing to connect to ${parsed.hostname}`, {
			code: "SSRF_BLOCKED",
		});
	}
	if (parsed.username || parsed.password) {
		throw new ElnoraError("SSRF blocked: URL contains userinfo (@)", { code: "SSRF_BLOCKED" });
	}
}

export function validateUploadUrl(url: string): void {
	const parsed = new URL(url);
	if (parsed.protocol !== "https:") {
		throw new ValidationError(
			`Upload URL must use HTTPS, got '${parsed.protocol.replace(":", "")}'.`,
			"Contact support — the API returned an insecure upload URL.",
		);
	}
	if (parsed.username || parsed.password) {
		throw new ValidationError(
			"Upload URL contains userinfo (@).",
			"Contact support — the API returned a suspicious upload URL.",
		);
	}
	const hostname = parsed.hostname.toLowerCase();
	if (
		!ALLOWED_UPLOAD_EXACT_HOSTS.has(hostname) &&
		!ALLOWED_UPLOAD_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
	) {
		throw new ValidationError(
			`Upload URL hostname '${hostname}' is not an allowed storage provider.`,
			"Contact support — the API returned an unexpected upload URL host.",
		);
	}
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

const MIN_REQUEST_INTERVAL_MS = 100;
const REQUEST_TIMEOUT_MS = 60_000;
/** Shortest wait for the first answer of a storage host. */
const STORAGE_TIMEOUT_MS = 120_000;
/** A file transfer stops only when nothing has moved for this long. */
const IDLE_TIMEOUT_MS = 120_000;
const UPLOAD_PIECE_BYTES = 64 * 1024;
const MAX_RETRIES = 5;
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
const MAX_RETRY_AFTER_MS = 30_000;
const JITTER_FACTOR = 0.25;
/** How far apart requests start once the platform has asked the client to slow down. */
const PACED_INTERVAL_MS = 200;

export interface ClientOptions {
	baseUrl?: string;
	timeout?: number;
	/** Longest silence (ms) in a file upload or download. */
	idleTimeout?: number;
}

export interface RequestOptions {
	method?: string;
	body?: unknown;
	queryParams?: Record<string, string | number | boolean | undefined>;
	pathParams?: Record<string, string>;
	signal?: AbortSignal;
}

export interface BinaryResponse {
	bytes: Buffer;
	contentType: string;
	contentDisposition: string | null;
	headers: Headers;
	exceededLimit?: boolean;
	sizeBytes?: number;
}

/** Codes the platform sends instead of a sentence when another server holds the run. */
const RUN_CODE_MESSAGES = new Map([
	["run_elsewhere", "The run cannot be reached at this moment. Try again in a second."],
	["owner_unavailable", "The run could not be checked at this moment. Try again in a second."],
	["run_state_unavailable", "The run could not be checked at this moment. Try again in a second."],
]);

/** The text of an error field, which can be a text, an object with a message, or a list of these. */
function errorText(field: unknown): string {
	if (typeof field === "string") return field;
	if (Array.isArray(field)) return field.map(errorText).filter(Boolean).join(" ");
	const message = (field as { message?: unknown } | null | undefined)?.message;
	return typeof message === "string" ? message : "";
}

/** Aborts a request after `ms`. Unlike AbortSignal.timeout, it can switch to a limit on silence once a body arrives. */
function startDeadline(ms: number) {
	const controller = new AbortController();
	const abortAfter = (limit: number, reason: string) =>
		setTimeout(() => controller.abort(new DOMException(reason, "TimeoutError")), limit);
	let timer = abortAfter(ms, `timed out after ${ms}ms`);
	return {
		signal: controller.signal,
		/** Call it again for every chunk. */
		allowSilence(idleMs: number): void {
			clearTimeout(timer);
			timer = abortAfter(idleMs, `no data for ${idleMs}ms`);
		},
		clear(): void {
			clearTimeout(timer);
		},
	};
}

type Deadline = ReturnType<typeof startDeadline>;

function abortedError(): ElnoraError {
	return new ElnoraError("Request aborted by caller", { code: "ABORTED" });
}

/** Names the host and the cause, never the full URL: a storage link is signed. */
function toNetworkError(err: unknown, url: string): ElnoraError {
	if (err instanceof ElnoraError) return err;
	let host: string | undefined;
	try {
		host = new URL(url).hostname;
	} catch {
		host = undefined;
	}
	if (err instanceof DOMException && err.name === "TimeoutError") {
		return new NetworkError(host, err.message);
	}
	const causeCode =
		err instanceof Error && err.cause && typeof err.cause === "object" && "code" in err.cause
			? String((err.cause as { code?: unknown }).code)
			: err instanceof Error
				? err.message
				: String(err);
	return new NetworkError(host, scrub(causeCode));
}

async function readResponseBytesBounded(
	response: Response,
	onProgress: () => void,
	maxBytes = Number.POSITIVE_INFINITY,
): Promise<{ bytes: Buffer; exceededLimit: boolean; sizeBytes: number }> {
	onProgress();
	const declaredLen = Number.parseInt(response.headers.get("content-length") ?? "", 10);
	if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
		await response.body?.cancel().catch(() => {});
		return { bytes: Buffer.alloc(0), exceededLimit: true, sizeBytes: declaredLen };
	}
	if (!response.body) {
		return { bytes: Buffer.alloc(0), exceededLimit: false, sizeBytes: 0 };
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let received = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			onProgress();
			received += value.byteLength;
			if (received > maxBytes) {
				await reader.cancel().catch(() => {});
				return { bytes: Buffer.alloc(0), exceededLimit: true, sizeBytes: received };
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return { bytes: Buffer.concat(chunks, received), exceededLimit: false, sizeBytes: received };
}

/** Over TLS, one big buffer shows no progress on the socket, so a slow upload would look silent. */
function* uploadPieces(bytes: Uint8Array): Generator<Uint8Array> {
	for (let start = 0; start < bytes.byteLength; start += UPLOAD_PIECE_BYTES) {
		yield bytes.subarray(start, start + UPLOAD_PIECE_BYTES);
	}
}

function parseRetryAfterMs(header: string | null, fallbackMs: number): number {
	if (!header) return fallbackMs;
	const secs = Number(header.trim());
	if (Number.isFinite(secs) && secs >= 0) {
		return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
	}
	const dateMs = Date.parse(header);
	if (!Number.isNaN(dateMs)) {
		return Math.min(Math.max(0, dateMs - Date.now()), MAX_RETRY_AFTER_MS);
	}
	return fallbackMs;
}

export class ElnoraApiClient {
	private readonly apiKey: string;
	readonly baseUrl: string;
	private readonly baseOrigin: string;
	private readonly timeout: number;
	private readonly idleTimeout: number;
	private lastRequestTime = 0;
	/** Start of the next request, once the platform has refused one because of its rate limit. */
	private nextSlot: number | undefined;

	constructor(apiKey: string, options?: ClientOptions) {
		this.apiKey = apiKey;
		const candidate = options?.baseUrl !== undefined ? options.baseUrl : process.env.ELNORA_API_URL || BASE_URL;
		const normalized = candidate.trim().replace(/\/+$/, "");
		const parsedBase = validateBaseUrl(normalized);
		this.baseUrl = normalized;
		this.baseOrigin = parsedBase.origin;
		this.timeout = options?.timeout ?? REQUEST_TIMEOUT_MS;
		this.idleTimeout = options?.idleTimeout ?? IDLE_TIMEOUT_MS;
	}

	static fromEnv(profileName?: string, options?: ClientOptions): ElnoraApiClient {
		const key = resolveApiKey(profileName);
		return new ElnoraApiClient(key, options);
	}

	private buildRequestUrl(endpoint: string, options?: RequestOptions): string {
		let url: string;
		if (endpoint.startsWith("/")) {
			url = `${this.baseUrl}${endpoint}`;
		} else if (endpoint in ENDPOINTS) {
			url = buildUrl(endpoint, options?.pathParams, this.baseUrl);
		} else {
			url = `${this.baseUrl}${endpoint}`;
		}

		if (options?.queryParams) {
			const qs = new URLSearchParams();
			for (const [k, v] of Object.entries(options.queryParams)) {
				if (v !== undefined) qs.set(k, String(v));
			}
			const str = qs.toString();
			if (str) url = `${url}?${str}`;
		}

		const parsed = validateBaseUrl(url);
		if (parsed.origin !== this.baseOrigin) {
			throw new ElnoraError("SSRF blocked: resolved request URL changed origin", {
				code: "SSRF_BLOCKED",
			});
		}
		if (this.baseUrl === PRODUCTION_BASE_URL || parsed.hostname.toLowerCase() === "platform.elnora.ai") {
			validateApiUrl(url);
		}
		return url;
	}

	private async performFetch<T>(
		endpoint: string,
		options: (RequestOptions & { accept?: string }) | undefined,
		read: (response: Response, deadline: Deadline) => Promise<T>,
	): Promise<T> {
		const method = options?.method ?? "GET";
		const url = this.buildRequestUrl(endpoint, options);

		const now = Date.now();
		const elapsed = now - this.lastRequestTime;
		if (elapsed < MIN_REQUEST_INTERVAL_MS) {
			await new Promise((r) => setTimeout(r, MIN_REQUEST_INTERVAL_MS - elapsed));
		}
		this.lastRequestTime = Date.now();

		const headers: Record<string, string> = {
			...DEFAULT_HEADERS,
			"X-API-Key": this.apiKey,
			"User-Agent": `Elnora-CLI/${VERSION}`,
		};
		if (options?.accept) headers.Accept = options.accept;
		if (method === "GET" || method === "DELETE") {
			delete headers["Content-Type"];
		}

		for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
			await this.waitForSlot(options?.signal);
			if (options?.signal?.aborted) throw abortedError();
			const deadline = startDeadline(this.timeout);
			try {
				const response = await fetch(url, {
					method,
					headers,
					body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
					redirect: "manual",
					signal: options?.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal,
				});

				if (response.status >= 300 && response.status < 400) {
					const location = response.headers.get("location") ?? "unknown";
					let hostname: string;
					try {
						hostname = new URL(location, url).hostname;
					} catch {
						hostname = "unknown";
					}
					throw new ElnoraError(`Unexpected redirect to ${hostname} (blocked for security)`, {
						code: "UNEXPECTED_REDIRECT",
					});
				}

				if (response.ok) {
					return await read(response, deadline);
				}

				if (response.status === 429 && attempt < MAX_RETRIES) {
					this.nextSlot ??= Date.now();
					const baseDelay = parseRetryAfterMs(response.headers.get("retry-after"), RETRY_DELAYS_MS[attempt] ?? 4000);
					const jitter = baseDelay * JITTER_FACTOR * (2 * Math.random() - 1);
					await sleep(Math.max(100, baseDelay + jitter), options?.signal);
					continue;
				}

				await this.throwHttpError(response, method);
			} catch (err) {
				if (options?.signal?.aborted && !(err instanceof ElnoraError)) throw abortedError();
				throw toNetworkError(err, url);
			} finally {
				deadline.clear();
			}
		}

		throw new RateLimitError("Rate limit exceeded after retries");
	}

	/** Parallel requests that all try again at the same time would refuse each other until some give up. */
	private async waitForSlot(signal?: AbortSignal): Promise<void> {
		if (this.nextSlot === undefined) return;
		const wait = Math.max(0, this.nextSlot - Date.now());
		this.nextSlot = Date.now() + wait + PACED_INTERVAL_MS;
		if (wait > 0) await sleep(wait, signal);
	}

	private async throwHttpError(response: Response, method: string): Promise<never> {
		let bodyText = "";
		try {
			bodyText = scrub(await response.text());
		} catch {
			/* ignore */
		}

		let errorMessage = bodyText;
		try {
			const parsed = JSON.parse(bodyText) as { messages?: unknown; message?: unknown; error?: unknown };
			errorMessage = errorText(parsed.messages) || errorText(parsed.message) || errorText(parsed.error) || bodyText;
		} catch {
			/* raw text */
		}
		const runMessage = RUN_CODE_MESSAGES.get(errorMessage);
		errorMessage = runMessage ?? errorMessage;

		if (response.status === 401) {
			const suggestion =
				method !== "GET"
					? `Check your API key from platform.elnora.ai > Settings > API Keys. If that key works for other commands, the API may not route ${method} on this path (returns 401 instead of 405).`
					: undefined;
			throw new AuthError(errorMessage.slice(0, 200) || "Authentication failed", { suggestion });
		}
		if (response.status === 403) {
			throw new ElnoraError(errorMessage.slice(0, 250) || "Access denied", {
				code: "FORBIDDEN",
				suggestion:
					"You don't have permission or scope to access this resource. Run 'elnora whoami' to check your bound organization and granted scopes.",
			});
		}
		if (response.status === 404) {
			throw new NotFoundError("resource", errorMessage.slice(0, 200) || "not found");
		}
		if (response.status === 409) {
			throw new ElnoraError(errorMessage.slice(0, 300) || "Conflict", { code: "CONFLICT" });
		}
		if (response.status === 422 || response.status === 400) {
			throw new ValidationError(errorMessage.slice(0, 500) || "Validation error");
		}
		if (response.status === 429) {
			throw new RateLimitError();
		}
		if (response.status >= 500) {
			throw new ServerError(runMessage ?? `Server error (HTTP ${response.status}): ${bodyText.slice(0, 500)}`);
		}
		throw new ElnoraError(`API error (HTTP ${response.status}): ${bodyText.slice(0, 500)}`, {
			code: `HTTP_${response.status}`,
		});
	}

	async request<T = unknown>(endpoint: string, options?: RequestOptions): Promise<T> {
		const text = await this.performFetch(endpoint, options, (response) => response.text());
		if (!text) return undefined as T;
		try {
			return JSON.parse(text) as T;
		} catch {
			return text as T;
		}
	}

	async getWithHeaders<T = unknown>(
		endpoint: string,
		opts?: {
			queryParams?: Record<string, string | number | boolean | undefined>;
			pathParams?: Record<string, string>;
		},
	): Promise<{ data: T; headers: Headers }> {
		const { text, headers } = await this.performFetch(endpoint, { method: "GET", ...opts }, async (response) => ({
			text: await response.text(),
			headers: response.headers,
		}));
		let data: T;
		if (!text) {
			data = undefined as T;
		} else {
			try {
				data = JSON.parse(text) as T;
			} catch {
				data = text as T;
			}
		}
		return { data, headers };
	}

	/** Reads a file body for as long as bytes keep arriving. */
	private async readBinary(response: Response, deadline: Deadline, maxBytes?: number): Promise<BinaryResponse> {
		const { bytes, exceededLimit, sizeBytes } = await readResponseBytesBounded(
			response,
			() => deadline.allowSilence(this.idleTimeout),
			maxBytes,
		);
		return {
			bytes,
			contentType: response.headers.get("content-type") ?? "application/octet-stream",
			contentDisposition: response.headers.get("content-disposition"),
			headers: response.headers,
			exceededLimit,
			sizeBytes,
		};
	}

	/**
	 * Binary-safe GET — preserves raw bytes without UTF-8 text corruption.
	 * Pass `maxBytes` in MCP server mode to abort oversized streams before buffering into RAM.
	 */
	async getBytes(
		endpoint: string,
		opts?: {
			queryParams?: Record<string, string | number | boolean | undefined>;
			pathParams?: Record<string, string>;
			maxBytes?: number;
		},
	): Promise<BinaryResponse> {
		return this.performFetch(endpoint, { method: "GET", accept: "*/*", ...opts }, (response, deadline) =>
			this.readBinary(response, deadline, opts?.maxBytes),
		);
	}

	private validatePresignedStorageUrl(storageUrl: string): void {
		if (!isLoopbackUrl(this.baseUrl)) {
			validateUploadUrl(storageUrl);
			return;
		}
		const parsed = new URL(storageUrl);
		if (parsed.username || parsed.password) {
			throw new ValidationError("Storage URL must not contain userinfo.");
		}
		if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
			throw new ValidationError(`Storage URL must use HTTP(S), got '${parsed.protocol}'.`);
		}
		if (!isLoopbackUrl(storageUrl)) {
			validateUploadUrl(storageUrl);
		}
	}

	/**
	 * GET raw bytes from a validated presigned storage URL (never attaches X-API-Key).
	 * Pass `maxBytes` to enforce a streaming byte limit before buffering into RAM.
	 */
	async getPresignedBytes(presignedUrl: string, opts?: { maxBytes?: number }): Promise<BinaryResponse> {
		this.validatePresignedStorageUrl(presignedUrl);
		const deadline = startDeadline(Math.max(this.timeout, STORAGE_TIMEOUT_MS));
		try {
			const storageRes = await fetch(presignedUrl, {
				method: "GET",
				headers: { Accept: "*/*" },
				redirect: "manual",
				signal: deadline.signal,
			});
			if (storageRes.status >= 300 && storageRes.status < 400) {
				await storageRes.body?.cancel().catch(() => {});
				throw new ElnoraError("Unexpected redirect from storage URL (blocked for security)", {
					code: "UNEXPECTED_REDIRECT",
				});
			}
			if (!storageRes.ok) {
				const errBody = await storageRes.text().catch(() => "");
				throw new ElnoraError(`Storage download failed (HTTP ${storageRes.status}): ${scrub(errBody).slice(0, 300)}`, {
					code: "STORAGE_DOWNLOAD_FAILED",
				});
			}
			return await this.readBinary(storageRes, deadline, opts?.maxBytes);
		} catch (err) {
			throw toNetworkError(err, presignedUrl);
		} finally {
			deadline.clear();
		}
	}

	/**
	 * Binary-safe GET for endpoints that return a 302 redirect to a presigned storage URL
	 * (e.g. GET /organizations/{orgId}/exports/{jobId}/download). Never forwards X-API-Key
	 * across the redirect and validates the storage host against the allowlist.
	 */
	async getBytesFollowingStorageRedirect(
		endpoint: string,
		opts?: {
			queryParams?: Record<string, string | number | boolean | undefined>;
			pathParams?: Record<string, string>;
			maxBytes?: number;
		},
	): Promise<BinaryResponse> {
		const url = this.buildRequestUrl(endpoint, { method: "GET", ...opts });
		const headers: Record<string, string> = {
			...DEFAULT_HEADERS,
			Accept: "*/*",
			"X-API-Key": this.apiKey,
			"User-Agent": `Elnora-CLI/${VERSION}`,
		};
		delete headers["Content-Type"];

		const deadline = startDeadline(this.timeout);
		try {
			const response = await fetch(url, {
				method: "GET",
				headers,
				redirect: "manual",
				signal: deadline.signal,
			});

			if (response.status === 302 || response.status === 303 || response.status === 307) {
				await response.body?.cancel().catch(() => {});
				const location = response.headers.get("location");
				if (!location) {
					throw new ElnoraError("Storage redirect response missing Location header", { code: "UNEXPECTED_REDIRECT" });
				}
				deadline.clear();
				return await this.getPresignedBytes(new URL(location, url).toString(), { maxBytes: opts?.maxBytes });
			}

			if (response.status >= 300 && response.status < 400) {
				await response.body?.cancel().catch(() => {});
				throw new ElnoraError("Unexpected redirect status (blocked for security)", { code: "UNEXPECTED_REDIRECT" });
			}
			if (!response.ok) {
				await this.throwHttpError(response, "GET");
			}
			return await this.readBinary(response, deadline, opts?.maxBytes);
		} catch (err) {
			throw toNetworkError(err, url);
		} finally {
			deadline.clear();
		}
	}

	/**
	 * PUT raw bytes to a presigned storage URL, checking HTTP 2xx status.
	 * Enforces validateUploadUrl for all non-loopback targets; only permits loopback HTTP in local dev.
	 */
	async putPresignedBytes(presignedUrl: string, bytes: Uint8Array | Buffer, contentType: string): Promise<void> {
		this.validatePresignedStorageUrl(presignedUrl);
		const url = new URL(presignedUrl);
		const send = url.protocol === "http:" ? httpRequest : httpsRequest;
		// Not fetch: it gives up when an upload takes longer than its fixed wait for the answer.
		const req = send(url, {
			method: "PUT",
			headers: { "Content-Type": contentType, "Content-Length": String(bytes.byteLength) },
			timeout: this.idleTimeout,
		});
		req.on("timeout", () => req.destroy(new Error(`nothing moved for ${this.idleTimeout}ms`)));

		let response: IncomingMessage;
		try {
			response = await new Promise((resolve, reject) => {
				req.on("response", resolve);
				// pipeline is done when the body has gone out. Only the request reports a host that then never answers.
				req.on("error", reject);
				pipeline(Readable.from(uploadPieces(bytes)), req).catch(reject);
			});
		} catch (err) {
			const { code, message } = err as NodeJS.ErrnoException;
			throw new NetworkError(
				url.hostname,
				`${scrub(code ?? message)}. The upload link may have expired. Run the command again.`,
			);
		}

		const answer = await readText(response).catch(() => "");
		const status = response.statusCode ?? 0;
		if (status < 200 || status >= 300) {
			req.destroy();
			throw new ElnoraError(`Storage upload PUT failed (HTTP ${status}): ${scrub(answer).slice(0, 300)}`, {
				code: "UPLOAD_PUT_FAILED",
			});
		}
	}

	// Convenience methods
	async get<T = unknown>(
		endpoint: string,
		opts?: {
			queryParams?: Record<string, string | number | boolean | undefined>;
			pathParams?: Record<string, string>;
			signal?: AbortSignal;
		},
	): Promise<T> {
		return this.request<T>(endpoint, { method: "GET", ...opts });
	}

	async post<T = unknown>(
		endpoint: string,
		body?: unknown,
		opts?: {
			queryParams?: Record<string, string | number | boolean | undefined>;
			pathParams?: Record<string, string>;
		},
	): Promise<T> {
		return this.request<T>(endpoint, { method: "POST", body, ...opts });
	}

	async put<T = unknown>(
		endpoint: string,
		body?: unknown,
		opts?: {
			queryParams?: Record<string, string | number | boolean | undefined>;
			pathParams?: Record<string, string>;
		},
	): Promise<T> {
		return this.request<T>(endpoint, { method: "PUT", body, ...opts });
	}

	async patch<T = unknown>(
		endpoint: string,
		body?: unknown,
		opts?: {
			queryParams?: Record<string, string | number | boolean | undefined>;
			pathParams?: Record<string, string>;
		},
	): Promise<T> {
		return this.request<T>(endpoint, { method: "PATCH", body, ...opts });
	}

	async del<T = unknown>(
		endpoint: string,
		opts?: {
			queryParams?: Record<string, string | number | boolean | undefined>;
			pathParams?: Record<string, string>;
		},
	): Promise<T> {
		return this.request<T>(endpoint, { method: "DELETE", ...opts });
	}
}
