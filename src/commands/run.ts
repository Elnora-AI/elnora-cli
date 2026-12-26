/**
 * Headless single-command runner for CI, automation, and benchmarks.
 *
 * Examples:
 *   elnora run "Analyze sample.csv and produce summary.pdf" --attach ./sample.csv --download-outputs ./out --trace-out ./trace.json
 *   cat prompt.md | elnora run - --workdir ./inputs --timeout 1800 --json
 */

import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join, parse, resolve, sep } from "node:path";
import type { Command } from "commander";
import { attachGlobalOptions, resolveGlobalOptions } from "../adapters/cli.js";
import { ElnoraApiClient } from "../lib/client.js";
import { VERSION } from "../lib/config.js";
import {
	ElnoraError,
	formatErrorForHuman,
	formatErrorPayload,
	getExitCode,
	sanitizeErrorMessage,
	scrub,
	scrubData,
	ValidationError,
} from "../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../lib/formats.generated.js";
import {
	assertNoSymlinkSegments,
	normalizeSystemRootAlias,
	prepareSafeOutputDirSync,
	readBoundedFileSync,
	writeContainedFileExclusiveSync,
	writeFileAtomicNoFollowSync,
} from "../lib/fs-safe.js";
import { pollForResponse } from "../lib/poll.js";
import { resolveApiKey } from "../lib/profiles.js";
import { readStdin } from "../lib/stdin.js";
import { resolveStreamAiServerUrl, streamTask } from "../lib/stream.js";
import { StreamRenderer } from "../lib/stream-renderer.js";

const MAX_PROMPT_CHARS = 100_000;
export const MAX_UPLOAD_BYTES = 104_857_600; // 100 MB per file
export const MAX_WORKDIR_FILES = 500;
export const MAX_WORKDIR_TOTAL_BYTES = 524_288_000; // 500 MB total
export const MAX_DOWNLOAD_FILE_BYTES = 104_857_600; // 100 MB per file
export const MAX_DOWNLOAD_TOTAL_BYTES = 524_288_000; // 500 MB total
export const MAX_MODEL_CALL_PAGES = 20;

export interface UploadedArtifact {
	fileId: string;
	versionId: string;
	fileName: string;
	localPath: string;
	sizeBytes: number;
	sha256: string;
}

export interface DownloadedArtifact {
	fileId: string;
	fileName: string;
	localPath: string;
	sizeBytes: number;
	sha256: string;
	contentType: string;
}

export interface DownloadFailure {
	id: string;
	fileName: string;
	error: string;
}

export interface CollectedModelCalls {
	items: Record<string, unknown>[];
	used: unknown;
	servedModels: string[];
	hasMore: boolean;
	pagesFetched: number;
}

export interface CollectWorkdirOptions {
	maxFiles?: number;
	maxFileBytes?: number;
	maxTotalBytes?: number;
}

export interface DownloadOutputsOptions {
	maxFileBytes?: number;
	maxTotalBytes?: number;
}

const IGNORED_WORKDIR_DIRS = new Set([".git", ".ssh", ".aws", ".gnupg", ".kube", "node_modules", "__pycache__"]);

const SENSITIVE_FILE_EXTENSIONS = new Set([
	".env",
	".pem",
	".key",
	".p12",
	".pfx",
	".jks",
	".keystore",
	".kdbx",
	".ovpn",
	".tfvars",
]);
const SENSITIVE_EXACT_NAMES = new Set([
	".env",
	"profiles.toml",
	"kubeconfig",
	"netrc",
	"_netrc",
	"htpasswd",
	"shadow",
	"master.key",
	"sa-key.json",
	"sa_key.json",
	"application_default_credentials.json",
	"terraform.tfstate",
	"tokens.json",
	"auth.json",
	"id_rsa",
	"id_ed25519",
	"private_key",
	"private-key",
	"credentials",
	"apikey",
	"api_key",
	"api-key",
	"password",
	"passwords",
	"passwd",
	"secret",
	"secrets",
	"token",
]);
const SENSITIVE_PREFIXES = [
	".env.",
	".credentials",
	".secrets",
	"id_rsa.",
	"id_ed25519.",
	"id_ed25519_",
	"id_ecdsa",
	"id_dsa",
	"private_key.",
	"private-key.",
	"privatekey",
	"terraform.tfstate.",
	"passwd",
	"apikey.",
	"api_key.",
	"api-key.",
	"password.",
	"passwords.",
	"credentials.",
	"secret.",
	"secrets.",
	"token.",
];
const SENSITIVE_WORD_SEGMENTS = new Set([
	"secret",
	"secrets",
	"token",
	"credential",
	"credentials",
	"apikey",
	"password",
	"passwords",
	"passwd",
	"passphrase",
	"kubeconfig",
]);

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const DANGEROUS_OUTPUT_NAMES = new Set(["desktop.ini", "autorun.inf"]);
const UNICODE_BIDI_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const FAILED_RUN_STATUSES = new Set(["error", "failed", "cancelled", "canceled"]);
const WAITING_RUN_STATUSES = new Set(["awaiting_input", "awaiting_approval"]);
const NON_TERMINAL_RUN_STATUSES = new Set(["streaming", "running", "pending", "in_progress", "draft", "queued"]);

function isErrnoCode(err: unknown, code: string): boolean {
	return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === code;
}

/**
 * Explicit denylist for sensitive credential, key, and configuration files when
 * scanning a local directory via `--workdir`.
 *
 * Uses exact filenames, extensions, prefixes, and camelCase/separator-bounded
 * word tokens so `clientSecret.json`, `serviceAccountKey.json`, `profiles.toml`,
 * `apiKey.txt`, and `dbPassword.yaml` are blocked while legitimate life-sciences
 * files (`secretion_assay.csv`, `secretory_pathway.md`, `tokenizer_config.json`)
 * are never dropped.
 */
export function isSensitiveWorkdirFile(fileName: string): boolean {
	const lower = fileName.toLowerCase();
	if (SENSITIVE_EXACT_NAMES.has(lower)) return true;
	for (const ext of SENSITIVE_FILE_EXTENSIONS) {
		if (lower.endsWith(ext)) return true;
	}
	for (const prefix of SENSITIVE_PREFIXES) {
		if (lower.startsWith(prefix)) return true;
	}
	if (lower.startsWith("gcloud") && lower.endsWith(".json")) {
		return true;
	}
	if ((lower.startsWith("service-account") || lower.startsWith("service_account")) && lower.endsWith(".json")) {
		return true;
	}
	const camelSplit = fileName
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
		.toLowerCase();
	const segments = camelSplit.split(/[._-]+/).filter(Boolean);
	for (let i = 0; i < segments.length; i++) {
		if (SENSITIVE_WORD_SEGMENTS.has(segments[i])) return true;
		if (segments[i] === "api" && segments[i + 1] === "key") return true;
		if (segments[i] === "private" && segments[i + 1] === "key") return true;
		if (segments[i] === "sa" && segments[i + 1] === "key") return true;
		if (segments[i] === "service" && segments[i + 1] === "account") return true;
	}
	return false;
}

/**
 * Recursively collect regular, non-sensitive files inside `--workdir`.
 * Rejects symlinked workdir roots, skips internal symlinks/dotfiles/secret files/ignored dirs,
 * and enforces file-count, per-file byte, and total byte limits.
 */
export function collectFilesFromDir(dir: string, opts?: CollectWorkdirOptions): string[] {
	const maxFiles = opts?.maxFiles ?? MAX_WORKDIR_FILES;
	const maxFileBytes = opts?.maxFileBytes ?? MAX_UPLOAD_BYTES;
	const maxTotalBytes = opts?.maxTotalBytes ?? MAX_WORKDIR_TOTAL_BYTES;

	const safeRoot = assertNoSymlinkSegments(dir, { allowMissingLeaf: false, label: "--workdir" });
	const rootStat = lstatSync(safeRoot);
	if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
		throw new ValidationError(`--workdir must be a real directory (symlinks are not allowed): '${dir}'.`);
	}
	const realRoot = realpathSync(safeRoot);
	const realRootPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;

	const files: string[] = [];
	let totalBytes = 0;

	const walk = (cur: string) => {
		for (const entry of readdirSync(cur, { withFileTypes: true })) {
			const lowerName = entry.name.toLowerCase();
			if (entry.name.startsWith(".") || entry.isSymbolicLink() || IGNORED_WORKDIR_DIRS.has(lowerName)) {
				continue;
			}
			const full = join(cur, entry.name);
			let st: ReturnType<typeof lstatSync>;
			try {
				st = lstatSync(full);
			} catch {
				continue;
			}
			if (st.isSymbolicLink()) continue;

			if (st.isDirectory()) {
				const relDir = full.slice(realRootPrefix.length).replace(/\\/g, "/").toLowerCase();
				if (relDir === ".config/gcloud" || relDir === "config/gcloud") continue;
				walk(full);
			} else if (st.isFile()) {
				if (st.nlink > 1) continue;
				if (isSensitiveWorkdirFile(entry.name)) continue;
				const realFile = realpathSync(full);
				if (!realFile.startsWith(realRootPrefix)) continue;

				if (files.length >= maxFiles) {
					throw new ValidationError(`--workdir exceeds maximum file limit (${maxFiles} files).`);
				}
				if (st.size > maxFileBytes) {
					throw new ValidationError(
						`File '${entry.name}' in --workdir exceeds the per-file size limit (${st.size} > ${maxFileBytes} bytes).`,
					);
				}
				totalBytes += st.size;
				if (totalBytes > maxTotalBytes) {
					throw new ValidationError(
						`--workdir total size exceeds maximum limit (${totalBytes} > ${maxTotalBytes} bytes).`,
					);
				}
				files.push(full);
			}
		}
	};

	walk(realRoot);
	return files.sort();
}

/**
 * Strictly validate an output filename received from the API before writing inside `--download-outputs`.
 * Rejects path traversal (`..`), path separators (`/` or `\`), dotfiles (`.bashrc`, `.env`, etc.),
 * control characters, Unicode bidi overrides, Windows reserved names, and dangerous auto-run filenames.
 */
export function validateOutputFileName(raw: string): string {
	if (typeof raw !== "string" || raw.length === 0) {
		throw new ValidationError("Output filename is empty.");
	}
	if (Buffer.byteLength(raw, "utf-8") > 255) {
		throw new ValidationError("Output filename exceeds 255 bytes.");
	}
	if (raw === "." || raw === ".." || raw.startsWith(".")) {
		throw new ValidationError(`Refusing unsafe dotfile/hidden output filename: '${sanitizeErrorMessage(raw, 80)}'.`);
	}
	if (raw.includes("/") || raw.includes("\\") || raw.includes(":")) {
		throw new ValidationError(
			`Refusing output filename containing path separator or drive qualifier: '${sanitizeErrorMessage(raw, 80)}'.`,
		);
	}
	if (raw.includes("..")) {
		throw new ValidationError(`Refusing output filename containing '..': '${sanitizeErrorMessage(raw, 80)}'.`);
	}
	if (raw.endsWith(".") || raw.endsWith(" ") || raw.startsWith(" ")) {
		throw new ValidationError(
			`Refusing output filename with leading/trailing space or trailing dot: '${sanitizeErrorMessage(raw, 80)}'.`,
		);
	}
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i);
		if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
			throw new ValidationError("Refusing output filename containing control characters.");
		}
	}
	if (UNICODE_BIDI_RE.test(raw)) {
		throw new ValidationError("Refusing output filename containing bidirectional control characters.");
	}
	if (WINDOWS_RESERVED_NAME_RE.test(raw) || DANGEROUS_OUTPUT_NAMES.has(raw.toLowerCase())) {
		throw new ValidationError(`Refusing reserved or unsafe output filename: '${sanitizeErrorMessage(raw, 80)}'.`);
	}
	return raw;
}

function sanitizeFallbackId(id: string): string {
	const cleaned = id.replace(/[^A-Za-z0-9_-]/g, "_").replace(/^\.+/, "");
	return cleaned.length > 0 ? cleaned.slice(0, 120) : "output";
}

function resolveCandidateOutputName(rawName: unknown, fallbackId: string): string {
	if (typeof rawName === "string" && rawName.length > 0) {
		return validateOutputFileName(rawName);
	}
	return validateOutputFileName(`${sanitizeFallbackId(fallbackId)}.dat`);
}

function uniqueDestName(realOutDir: string, desiredName: string, usedNames: Set<string>): string {
	const ext = extname(desiredName);
	const stem = ext ? desiredName.slice(0, -ext.length) : desiredName;
	let candidate = desiredName;
	let n = 2;
	while (true) {
		const lower = candidate.toLowerCase();
		let exists = usedNames.has(lower);
		if (!exists) {
			try {
				const st = lstatSync(join(realOutDir, candidate));
				if (st.isSymbolicLink()) {
					throw new ValidationError(`Refusing to write output near existing symlink '${candidate}'.`);
				}
				exists = true;
			} catch (err) {
				if (!isErrnoCode(err, "ENOENT")) throw err;
			}
		}
		if (!exists) break;
		candidate = `${stem}-${n}${ext}`;
		n++;
	}
	usedNames.add(candidate.toLowerCase());
	return candidate;
}

function validateOutputDirUpfront(dirPath: string): void {
	const resolved = normalizeSystemRootAlias(resolve(dirPath));
	const parsed = parse(resolved);
	const segments = resolved.slice(parsed.root.length).split(sep).filter(Boolean);
	let cur = parsed.root;
	for (const seg of segments) {
		cur = join(cur, seg);
		try {
			const st = lstatSync(cur);
			if (st.isSymbolicLink()) {
				throw new ValidationError(`Refusing --download-outputs directory containing symlink '${cur}'.`);
			}
			if (!st.isDirectory()) {
				throw new ValidationError(`--download-outputs path exists and is not a directory: '${cur}'.`);
			}
		} catch (err) {
			if (isErrnoCode(err, "ENOENT")) {
				break;
			}
			throw err;
		}
	}
}

export function validateTraceOutPathUpfront(tracePath: string): string {
	const safePath = assertNoSymlinkSegments(tracePath, { allowMissingLeaf: true, label: "--trace-out" });
	try {
		const st = lstatSync(safePath);
		if (st.isSymbolicLink()) {
			throw new ValidationError(`Refusing to write --trace-out to symlink: '${safePath}'.`);
		}
		if (!st.isFile()) {
			throw new ValidationError(`--trace-out exists and is not a regular file: '${safePath}'.`);
		}
	} catch (err) {
		if (!isErrnoCode(err, "ENOENT")) throw err;
	}
	const parentDir = dirname(safePath);
	try {
		accessSync(parentDir, fsConstants.W_OK);
	} catch {
		throw new ValidationError(`--trace-out directory is not writable: '${parentDir}'.`);
	}
	return safePath;
}

export function writeTraceFileSafely(tracePath: string, trace: Record<string, unknown>): string {
	const scrubbed = scrubData(trace, { redactEmails: true });
	return writeFileAtomicNoFollowSync(tracePath, JSON.stringify(scrubbed, null, 2), {
		mode: 0o600,
		label: "--trace-out",
	});
}

/**
 * Fetch paginated `/tasks/{id}/model-calls` ledger rows up to `maxPages` and extract
 * deduplicated `items[].servedModel` strings (excluding tool/search entries in `used`).
 */
export async function collectTaskModelCalls(
	client: Pick<ElnoraApiClient, "get">,
	taskId: string,
	maxPages = MAX_MODEL_CALL_PAGES,
): Promise<CollectedModelCalls> {
	const allItems: Record<string, unknown>[] = [];
	const servedSet = new Set<string>();
	const seenCursors = new Set<string>();
	let used: unknown = null;
	let cursor: string | undefined;
	let pagesFetched = 0;
	let hasMore = false;

	for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
		const page = await client.get<Record<string, unknown>>("task_model_calls", {
			pathParams: { id: taskId },
			queryParams: {
				used: pageIndex === 0 ? true : undefined,
				limit: 100,
				...(cursor ? { cursor } : {}),
			},
		});

		if (!page || typeof page !== "object") break;
		pagesFetched++;

		const pageObj = Array.isArray(page) ? { items: page } : (page as Record<string, unknown>);
		if (pageIndex === 0 && "used" in pageObj) {
			used = pageObj.used;
		}

		const pageItems = Array.isArray(pageObj.items) ? pageObj.items : [];
		for (const rawItem of pageItems) {
			if (!rawItem || typeof rawItem !== "object") continue;
			const item = rawItem as Record<string, unknown>;
			allItems.push(item);
			const served = item.servedModel;
			if (typeof served === "string") {
				const trimmed = served.trim();
				if (trimmed.length > 0) servedSet.add(trimmed);
			}
		}

		const nextCursor =
			typeof pageObj.nextCursor === "string" && pageObj.nextCursor.length > 0 ? pageObj.nextCursor : undefined;
		const pageHasMore = pageObj.hasMore === true;

		if (!pageHasMore || !nextCursor || seenCursors.has(nextCursor)) {
			hasMore = false;
			break;
		}

		seenCursors.add(nextCursor);
		cursor = nextCursor;
		hasMore = pageIndex + 1 >= maxPages;
	}

	return {
		items: allItems,
		used,
		servedModels: [...servedSet],
		hasMore,
		pagesFetched,
	};
}

function extractRecordStatus(record: Record<string, unknown> | null | undefined): string | undefined {
	if (!record || typeof record !== "object") return undefined;
	const meta = record.metadata;
	if (
		meta &&
		typeof meta === "object" &&
		"status" in meta &&
		typeof (meta as { status?: unknown }).status === "string"
	) {
		return (meta as { status: string }).status.toLowerCase();
	}
	if (typeof meta === "string") {
		try {
			const parsed = JSON.parse(meta) as { status?: unknown };
			if (typeof parsed.status === "string") return parsed.status.toLowerCase();
		} catch {
			/* ignore */
		}
	}
	if (typeof record.status === "string") return record.status.toLowerCase();
	return undefined;
}

export interface TerminalFailure {
	status: string;
	code: "TASK_FAILED" | "TASK_AWAITING_INPUT" | "TASK_AWAITING_APPROVAL" | "TASK_INCOMPLETE";
	message: string;
}

function waitingCodeForStatus(status: string): "TASK_AWAITING_INPUT" | "TASK_AWAITING_APPROVAL" {
	return status === "awaiting_approval" ? "TASK_AWAITING_APPROVAL" : "TASK_AWAITING_INPUT";
}

function extractLatestAssistantMessage(messages: unknown, afterSeq: number): Record<string, unknown> | undefined {
	const items = Array.isArray(messages)
		? messages
		: (((messages as Record<string, unknown>)?.items as unknown[]) ?? []);
	if (!Array.isArray(items)) return undefined;
	const assistants = items
		.filter((m): m is Record<string, unknown> => {
			if (!m || typeof m !== "object") return false;
			const msg = m as Record<string, unknown>;
			if (msg.role !== "assistant" && msg.role !== "Assistant") return false;
			const rawSeq = msg.sequence ?? msg.sequenceNumber;
			if (typeof rawSeq === "number") return rawSeq > afterSeq;
			return afterSeq === 0;
		})
		.sort((a, b) => {
			const sa = (a.sequence as number) ?? (a.sequenceNumber as number) ?? 0;
			const sb = (b.sequence as number) ?? (b.sequenceNumber as number) ?? 0;
			return sb - sa;
		});
	return assistants[0];
}

/**
 * Inspect final assistant message, task detail, and stream terminal/error state.
 * Returns a structured failure when the run ended in error/failed/cancelled or
 * awaiting_input/awaiting_approval state so `elnora run` never exits 0 as "completed".
 */
export function extractTerminalFailure(
	finalMessage: Record<string, unknown> | undefined,
	taskDetail: Record<string, unknown> | null | undefined,
	streamError?: string,
	streamTerminalEvent?: string,
): TerminalFailure | null {
	const msgStatus = extractRecordStatus(finalMessage);
	if (msgStatus && (FAILED_RUN_STATUSES.has(msgStatus) || WAITING_RUN_STATUSES.has(msgStatus))) {
		const meta =
			finalMessage?.metadata && typeof finalMessage.metadata === "object"
				? (finalMessage.metadata as Record<string, unknown>)
				: undefined;
		const detail =
			(typeof meta?.error === "string" && meta.error) ||
			(typeof finalMessage?.error === "string" && finalMessage.error) ||
			(typeof finalMessage?.content === "string" && finalMessage.content.trim()) ||
			streamError ||
			`Agent run ended with status '${msgStatus}'`;
		return {
			status: msgStatus,
			code: WAITING_RUN_STATUSES.has(msgStatus) ? waitingCodeForStatus(msgStatus) : "TASK_FAILED",
			message: sanitizeErrorMessage(detail),
		};
	}

	const taskStatus = extractRecordStatus(taskDetail);
	if (taskStatus && (FAILED_RUN_STATUSES.has(taskStatus) || WAITING_RUN_STATUSES.has(taskStatus))) {
		const detail =
			(typeof taskDetail?.error === "string" && taskDetail.error) ||
			(typeof finalMessage?.content === "string" && finalMessage.content.trim()) ||
			streamError ||
			`Task ended with status '${taskStatus}'`;
		return {
			status: taskStatus,
			code: WAITING_RUN_STATUSES.has(taskStatus) ? waitingCodeForStatus(taskStatus) : "TASK_FAILED",
			message: sanitizeErrorMessage(detail),
		};
	}

	if (streamTerminalEvent && WAITING_RUN_STATUSES.has(streamTerminalEvent)) {
		const detail =
			(typeof finalMessage?.content === "string" && finalMessage.content.trim()) ||
			`Agent run ended with status '${streamTerminalEvent}'`;
		return {
			status: streamTerminalEvent,
			code: waitingCodeForStatus(streamTerminalEvent),
			message: sanitizeErrorMessage(detail),
		};
	}

	if (msgStatus && NON_TERMINAL_RUN_STATUSES.has(msgStatus)) {
		return {
			status: msgStatus,
			code: "TASK_INCOMPLETE",
			message: sanitizeErrorMessage(`Persisted assistant message is still in non-terminal status '${msgStatus}'`),
		};
	}

	if (taskStatus && NON_TERMINAL_RUN_STATUSES.has(taskStatus)) {
		return {
			status: taskStatus,
			code: "TASK_INCOMPLETE",
			message: sanitizeErrorMessage(`Persisted task is still in non-terminal status '${taskStatus}'`),
		};
	}

	if (taskDetail && taskDetail.isRunning === true) {
		return {
			status: taskStatus ?? "running",
			code: "TASK_INCOMPLETE",
			message: "Persisted task still reports isRunning=true",
		};
	}

	if (streamError && (!msgStatus || !["completed", "done"].includes(msgStatus))) {
		return { status: "error", code: "TASK_FAILED", message: sanitizeErrorMessage(streamError) };
	}

	return null;
}

/**
 * Download all task outputs and non-uploaded attachments into a symlink-safe,
 * contained directory with strict filename validation, streaming byte caps,
 * and fail-closed error tracking.
 */
export async function downloadTaskOutputs(
	client: Pick<ElnoraApiClient, "get" | "getBytes" | "getPresignedBytes">,
	taskId: string,
	outDir: string,
	taskDetail: Record<string, unknown> | null,
	attachments: unknown,
	uploadedIds: ReadonlySet<string>,
	opts?: DownloadOutputsOptions,
): Promise<{ downloaded: DownloadedArtifact[]; errors: DownloadFailure[] }> {
	const maxFileBytes = opts?.maxFileBytes ?? MAX_DOWNLOAD_FILE_BYTES;
	const maxTotalBytes = opts?.maxTotalBytes ?? MAX_DOWNLOAD_TOTAL_BYTES;
	const realOutDir = prepareSafeOutputDirSync(outDir, "--download-outputs");

	const downloaded: DownloadedArtifact[] = [];
	const errors: DownloadFailure[] = [];
	const seenIds = new Set<string>();
	const usedNames = new Set<string>();
	let totalDownloadedBytes = 0;

	const fileRefs = Array.isArray(taskDetail?.fileReferences)
		? (taskDetail.fileReferences as Record<string, unknown>[])
		: [];
	for (const ref of fileRefs) {
		const refType = String(ref.referenceType ?? "").toLowerCase();
		if (refType && refType !== "output") continue;
		const fid = String(ref.fileId ?? ref.id ?? "");
		if (!fid || uploadedIds.has(fid) || seenIds.has(fid)) continue;
		seenIds.add(fid);

		const rawName = ref.fileName ?? ref.name;
		let cleanName: string;
		try {
			cleanName = resolveCandidateOutputName(rawName, fid);
		} catch (err) {
			errors.push({ id: fid, fileName: String(rawName ?? fid), error: sanitizeErrorMessage(err) });
			continue;
		}

		const remainingTotal = maxTotalBytes - totalDownloadedBytes;
		if (remainingTotal <= 0) {
			errors.push({
				id: fid,
				fileName: cleanName,
				error: `Output download total byte limit (${maxTotalBytes} bytes) exceeded.`,
			});
			continue;
		}
		const limit = Math.min(maxFileBytes, remainingTotal);

		try {
			const res = await client.getBytes("file_download", { pathParams: { id: fid }, maxBytes: limit });
			if (res.exceededLimit || res.bytes.byteLength > limit) {
				throw new ValidationError(
					`Output '${cleanName}' exceeds download size limit (${res.sizeBytes ?? res.bytes.byteLength} > ${limit} bytes).`,
				);
			}
			const fileName = uniqueDestName(realOutDir, cleanName, usedNames);
			const dest = writeContainedFileExclusiveSync(realOutDir, fileName, res.bytes);
			totalDownloadedBytes += res.bytes.byteLength;
			downloaded.push({
				fileId: fid,
				fileName,
				localPath: dest,
				sizeBytes: res.bytes.byteLength,
				sha256: createHash("sha256").update(res.bytes).digest("hex"),
				contentType: res.contentType,
			});
		} catch (err) {
			errors.push({ id: fid, fileName: cleanName, error: sanitizeErrorMessage(err) });
		}
	}

	const attList = Array.isArray(attachments)
		? attachments
		: attachments && typeof attachments === "object"
			? (((attachments as Record<string, unknown>).items as unknown[]) ?? [])
			: [];
	for (const item of attList) {
		const rec = item as Record<string, unknown>;
		const aid = String(rec.id ?? rec.attachmentId ?? "");
		const linkedFileId = rec.fileId ? String(rec.fileId) : "";
		if (!aid || (linkedFileId && (uploadedIds.has(linkedFileId) || seenIds.has(linkedFileId)))) continue;
		if (seenIds.has(aid)) continue;
		seenIds.add(aid);

		const rawName = rec.filename ?? rec.fileName ?? rec.name;
		let cleanName: string;
		try {
			cleanName = resolveCandidateOutputName(rawName, aid);
		} catch (err) {
			errors.push({ id: linkedFileId || aid, fileName: String(rawName ?? aid), error: sanitizeErrorMessage(err) });
			continue;
		}

		const remainingTotal = maxTotalBytes - totalDownloadedBytes;
		if (remainingTotal <= 0) {
			errors.push({
				id: linkedFileId || aid,
				fileName: cleanName,
				error: `Output download total byte limit (${maxTotalBytes} bytes) exceeded.`,
			});
			continue;
		}
		const limit = Math.min(maxFileBytes, remainingTotal);

		try {
			const contentMeta = await client.get<{ downloadUrl?: string }>("task_attachment_content", {
				pathParams: { id: taskId, aid },
			});
			let bytes: Buffer;
			let contentType = String(rec.contentType ?? "application/octet-stream");
			if (contentMeta && typeof contentMeta === "object" && typeof contentMeta.downloadUrl === "string") {
				const dl = await client.getPresignedBytes(contentMeta.downloadUrl, { maxBytes: limit });
				if (dl.exceededLimit || dl.bytes.byteLength > limit) {
					throw new ValidationError(
						`Output '${cleanName}' exceeds download size limit (${dl.sizeBytes ?? dl.bytes.byteLength} > ${limit} bytes).`,
					);
				}
				bytes = dl.bytes;
				contentType = dl.contentType || contentType;
			} else if (linkedFileId) {
				const res = await client.getBytes("file_download", { pathParams: { id: linkedFileId }, maxBytes: limit });
				if (res.exceededLimit || res.bytes.byteLength > limit) {
					throw new ValidationError(
						`Output '${cleanName}' exceeds download size limit (${res.sizeBytes ?? res.bytes.byteLength} > ${limit} bytes).`,
					);
				}
				bytes = res.bytes;
				contentType = res.contentType;
			} else {
				throw new ElnoraError(`Attachment '${cleanName}' has no downloadable content URL or linked file ID.`);
			}

			const fileName = uniqueDestName(realOutDir, cleanName, usedNames);
			const dest = writeContainedFileExclusiveSync(realOutDir, fileName, bytes);
			totalDownloadedBytes += bytes.byteLength;
			downloaded.push({
				fileId: linkedFileId || aid,
				fileName,
				localPath: dest,
				sizeBytes: bytes.byteLength,
				sha256: createHash("sha256").update(bytes).digest("hex"),
				contentType,
			});
		} catch (err) {
			errors.push({ id: linkedFileId || aid, fileName: cleanName, error: sanitizeErrorMessage(err) });
		}
	}

	return { downloaded, errors };
}

export async function uploadLocalFile(
	client: Pick<ElnoraApiClient, "post" | "putPresignedBytes">,
	localPath: string,
	opts: { folderId?: string; taskId?: string; enforceSecretDenylist?: boolean },
): Promise<UploadedArtifact> {
	const safePath = assertNoSymlinkSegments(localPath, { allowMissingLeaf: false, label: "--attach" });
	const fileName = basename(safePath);
	if (opts.enforceSecretDenylist !== false && isSensitiveWorkdirFile(fileName)) {
		throw new ValidationError(`Refusing to upload sensitive credential/config file '${fileName}'.`);
	}
	if (isHazardFilename(fileName)) {
		throw new ValidationError(`File '${fileName}' has blocked hazard extension '${extractExtension(fileName)}'.`);
	}
	const bytes = readBoundedFileSync(safePath, MAX_UPLOAD_BYTES, {
		rejectSymlinks: true,
		rejectHardlinks: true,
		label: "--attach",
		emptyMessage: `Cannot attach empty 0-byte file '${fileName}'.`,
		tooLargeMessage: (size) => `File '${fileName}' exceeds the 100 MB upload limit (${size} bytes).`,
	});
	const mime = guessMimeType(fileName);
	const endpoint = opts.folderId ? "folder_upload" : "file_upload";
	const body: Record<string, unknown> = {
		fileName,
		contentType: mime,
		fileSizeBytes: bytes.byteLength,
		...(opts.folderId ? { folderId: opts.folderId } : {}),
		...(opts.taskId ? { taskId: opts.taskId } : {}),
	};
	const init = await client.post<{
		fileId?: string;
		id?: string;
		versionId?: string;
		uploadUrl?: string;
		url?: string;
	}>(endpoint, body, opts.folderId ? { pathParams: { id: opts.folderId } } : undefined);
	const fileId = init.fileId ?? init.id;
	const versionId = init.versionId;
	const uploadUrl = init.uploadUrl ?? init.url;
	if (!fileId || !versionId || !uploadUrl) {
		throw new ElnoraError(`Upload initiation failed for '${fileName}': incomplete server response`);
	}
	await client.putPresignedBytes(uploadUrl, bytes, mime);
	await client.post("file_upload_confirm", undefined, {
		pathParams: { id: fileId },
		queryParams: { versionId },
	});
	return {
		fileId,
		versionId,
		fileName,
		localPath: safePath,
		sizeBytes: bytes.byteLength,
		sha256: createHash("sha256").update(bytes).digest("hex"),
	};
}

export function addRunCommand(program: Command): void {
	const runCmd = program
		.command("run")
		.argument("[prompt]", "Prompt text (use '-' to read from stdin)")
		.description("Headless end-to-end agent execution for CI, automation, and benchmarks")
		.option("--prompt-file <path>", "Read prompt text from a local file (up to 100K chars)")
		.option("--title <title>", "Task title (defaults to first 80 chars of prompt)")
		.option("--task <taskId>", "Continue an existing task UUID instead of creating a new one")
		.option("--folder <folderId>", "Destination KB folder UUID for attached files")
		.option(
			"--attach <path>",
			"Attach a local file (repeatable)",
			(val: string, acc: string[]) => [...acc, val],
			[] as string[],
		)
		.option("--workdir <dir>", "Attach all files recursively from a local directory")
		.option("--timeout <seconds>", "Max wait time in seconds (default: 1800)", "1800")
		.option("--no-stream", "Use polling instead of SSE streaming")
		.option("--download-outputs <dir>", "Download all task outputs/attachments binary-safely into <dir>")
		.option("--trace-out <path>", "Write structured JSON execution trace with served-model provenance")
		.action(async (promptArg: string | undefined, opts, cmd: Command) => {
			const parentOpts = resolveGlobalOptions(cmd);
			const profileName = parentOpts.profile ?? "default";
			const jsonMode = parentOpts.json || parentOpts.output === "json";
			const quiet = parentOpts.quiet;
			const startedAt = new Date().toISOString();
			const startMs = Date.now();

			let validatedTraceOutPath: string | undefined;

			const trace: Record<string, unknown> = {
				cliVersion: VERSION,
				startedAt,
				status: "failed",
				exitCode: 1,
				uploadedFiles: [] as UploadedArtifact[],
				downloadedOutputs: [] as DownloadedArtifact[],
			};

			const flushTrace = (strict = false) => {
				if (!validatedTraceOutPath) return;
				trace.endedAt = new Date().toISOString();
				trace.durationMs = Date.now() - startMs;
				try {
					writeTraceFileSafely(validatedTraceOutPath, trace);
				} catch (err) {
					if (strict) {
						throw new ElnoraError(`Failed to write --trace-out file: ${sanitizeErrorMessage(err)}`, {
							code: "TRACE_WRITE_FAILED",
						});
					}
					process.stderr.write(`Warning: failed to write trace file: ${sanitizeErrorMessage(err)}\n`);
				}
			};

			try {
				// 0. Validate local filesystem targets upfront before creating any remote task.
				if (opts.traceOut) {
					validatedTraceOutPath = validateTraceOutPathUpfront(opts.traceOut as string);
				}
				if (opts.downloadOutputs) {
					validateOutputDirUpfront(opts.downloadOutputs as string);
				}

				const explicitAttachPaths: string[] = [];
				for (const rawAttach of (opts.attach as string[]) ?? []) {
					const safePath = assertNoSymlinkSegments(rawAttach, { allowMissingLeaf: false, label: "--attach" });
					const st = lstatSync(safePath);
					if (st.isSymbolicLink() || !st.isFile()) {
						throw new ValidationError(`--attach must be a regular file (symlinks are not allowed): '${rawAttach}'.`);
					}
					if (st.nlink > 1) {
						throw new ValidationError(`Refusing hardlinked --attach file (nlink=${st.nlink} > 1): '${rawAttach}'.`);
					}
					explicitAttachPaths.push(safePath);
				}
				const workdirPaths = opts.workdir ? collectFilesFromDir(opts.workdir as string) : [];
				const attachItems = [
					...explicitAttachPaths.map((path) => ({ path, fromWorkdir: false })),
					...workdirPaths.map((path) => ({ path, fromWorkdir: true })),
				];

				// 1. Resolve prompt text
				let prompt = "";
				if (opts.promptFile) {
					const pfPath = opts.promptFile as string;
					prompt = readBoundedFileSync(pfPath, MAX_PROMPT_CHARS * 4, {
						allowEmpty: true,
						rejectSymlinks: true,
						rejectHardlinks: true,
						label: "--prompt-file",
						tooLargeMessage: () => `Prompt file exceeds maximum allowed size (${MAX_PROMPT_CHARS * 4} bytes).`,
					}).toString("utf-8");
				} else if (promptArg === "-") {
					prompt = await readStdin();
				} else if (promptArg) {
					prompt = promptArg;
				} else if (!process.stdin.isTTY) {
					prompt = await readStdin();
				}
				prompt = prompt.trim();
				if (!prompt) {
					throw new ValidationError("A prompt is required (positional argument, --prompt-file, or stdin).");
				}
				if (prompt.length > MAX_PROMPT_CHARS) {
					throw new ValidationError(`Prompt exceeds ${MAX_PROMPT_CHARS} characters (got ${prompt.length}).`);
				}
				trace.promptChars = prompt.length;

				const timeoutSec = Number.parseInt(String(opts.timeout ?? "1800"), 10);
				if (!Number.isFinite(timeoutSec) || timeoutSec < 10 || timeoutSec > 86_400) {
					throw new ValidationError("--timeout must be between 10 and 86400 seconds.");
				}
				const timeoutMs = timeoutSec * 1000;

				const apiKey = resolveApiKey(profileName);
				const client = new ElnoraApiClient(apiKey);
				if (opts.stream !== false && !jsonMode) {
					resolveStreamAiServerUrl(client.baseUrl);
				}

				// 2. Create or reuse task
				let taskId = opts.task as string | undefined;
				if (!taskId) {
					const title = (opts.title as string | undefined) ?? prompt.replace(/\s+/g, " ").slice(0, 80);
					const created = await client.post<{ id: string }>("tasks", { title });
					taskId = created.id;
				}
				trace.taskId = taskId;

				// 3. Upload validated --attach / --workdir inputs
				const uploaded: UploadedArtifact[] = [];
				for (const item of attachItems) {
					uploaded.push(
						await uploadLocalFile(client, item.path, {
							folderId: opts.folder as string | undefined,
							taskId,
							enforceSecretDenylist: item.fromWorkdir,
						}),
					);
				}
				trace.uploadedFiles = uploaded;

				// 4. Send message
				const sent = await client.post<Record<string, unknown>>(
					"task_messages",
					{
						content: prompt,
						...(uploaded.length > 0 ? { referencedFileIds: uploaded.map((u) => u.fileId) } : {}),
					},
					{ pathParams: { id: taskId } },
				);
				const afterSeq = (sent?.sequence as number) ?? (sent?.sequenceNumber as number) ?? 0;

				// 5. Stream (with silent-empty & premature-EOF fallback) or poll
				const deadline = Date.now() + timeoutMs;
				let finalText = "";
				let finalMessage: Record<string, unknown> | undefined;
				let streamError: string | undefined;
				let streamTerminalEvent: string | undefined;
				if (opts.stream !== false && !jsonMode) {
					const renderer = new StreamRenderer({ quiet, scrubLineBuffered: true });
					let sawTerminal = false;
					try {
						for await (const ev of streamTask(taskId, apiKey, { timeoutMs, apiBaseUrl: client.baseUrl })) {
							if (ev.type === "token") finalText += ev.content;
							if (
								ev.type === "completed" ||
								ev.type === "done" ||
								ev.type === "awaiting_input" ||
								ev.type === "awaiting_approval"
							) {
								sawTerminal = true;
								streamTerminalEvent = ev.type;
							}
							if (ev.type === "error") streamError = ev.content;
							if (ev.type === "timeout") {
								throw new ElnoraError(`Run timed out after ${timeoutSec}s`, { code: "RESPONSE_TIMEOUT" });
							}
							renderer.renderEvent(ev);
						}
					} finally {
						renderer.stopSpinner();
						renderer.flushTokenBuffer();
					}
					if (!sawTerminal || streamError || !finalText.trim()) {
						// Fall back to persisted final assistant message on premature EOF, error, or empty stdout,
						// strictly bounded by the remaining caller timeout.
						const remainingMs = deadline - Date.now();
						if (remainingMs <= 0) {
							throw new ElnoraError(`Run timed out after ${timeoutSec}s`, {
								code: "RESPONSE_TIMEOUT",
								suggestion: `The agent may still be processing. Check with: elnora tasks messages ${taskId}`,
							});
						}
						const polled = (await pollForResponse(client, taskId, afterSeq, { timeoutMs: remainingMs })) as Record<
							string,
							unknown
						>;
						finalMessage = polled;
						const polledFailure = extractTerminalFailure(polled, null, undefined, streamTerminalEvent);
						if (!polledFailure && typeof polled?.content === "string" && polled.content.length > finalText.length) {
							const suffix = finalText ? polled.content.slice(finalText.length) : polled.content;
							finalText = polled.content;
							if (suffix) process.stdout.write(`${scrub(suffix)}\n`);
						} else if (typeof polled?.content === "string" && !finalText) {
							finalText = polled.content;
						}
					}
				} else {
					const polled = (await pollForResponse(client, taskId, afterSeq, { timeoutMs })) as Record<string, unknown>;
					finalMessage = polled;
					finalText = typeof polled?.content === "string" ? polled.content : "";
					if (!jsonMode && finalText && !extractTerminalFailure(polled, null)) {
						process.stdout.write(`${scrub(finalText)}\n`);
					}
				}

				trace.finalMessage = finalMessage ?? { content: finalText };

				// 6. Collect benchmark provenance & verify persisted assistant message status even after SSE completion
				let taskDetailError: unknown;
				let persistedMessagesError: unknown;
				let modelCallsError: unknown;
				let attachmentsError: unknown;
				const [whoami, taskDetail, persistedMessages, collectedModelCalls, usage, workRecord, attachments] =
					await Promise.all([
						client.get<Record<string, unknown>>("auth_whoami").catch(() => null),
						client
							.get<Record<string, unknown>>("task", {
								pathParams: { id: taskId },
								queryParams: { includeMessages: false },
							})
							.catch((err) => {
								taskDetailError = err;
								return null;
							}),
						finalMessage
							? Promise.resolve(null)
							: client
									.get("task_messages", {
										pathParams: { id: taskId },
										queryParams: { limit: 20 },
									})
									.catch((err) => {
										persistedMessagesError = err;
										return null;
									}),
						collectTaskModelCalls(client, taskId).catch((err) => {
							modelCallsError = err;
							return null;
						}),
						client.get("task_usage", { pathParams: { id: taskId } }).catch(() => null),
						client.get("task_work_record", { pathParams: { id: taskId } }).catch(() => null),
						client.get("task_attachments", { pathParams: { id: taskId } }).catch((err) => {
							attachmentsError = err;
							return null;
						}),
					]);
				if (!finalMessage && persistedMessages) {
					const latestPersisted = extractLatestAssistantMessage(persistedMessages, afterSeq);
					if (latestPersisted) {
						finalMessage = latestPersisted;
						trace.finalMessage = finalMessage;
						if (!finalText && typeof latestPersisted.content === "string") {
							finalText = latestPersisted.content;
						}
					}
				}
				trace.whoami = whoami
					? {
							userId: whoami.userId,
							organizationId: whoami.organizationId,
							organizationSlug: whoami.organizationSlug,
							role: whoami.role,
							authType: whoami.authType,
						}
					: null;
				trace.modelCalls = collectedModelCalls
					? {
							items: collectedModelCalls.items,
							used: collectedModelCalls.used,
							hasMore: collectedModelCalls.hasMore,
							pagesFetched: collectedModelCalls.pagesFetched,
						}
					: null;
				trace.servedModels = collectedModelCalls ? collectedModelCalls.servedModels : null;
				trace.usage = usage;
				trace.workRecord = workRecord;

				// 6b. Fail closed on terminal task failures, waiting/incomplete persisted states,
				// missing persisted assistant replies, or failed status/model-calls checks.
				const terminalFailure = extractTerminalFailure(finalMessage, taskDetail, streamError, streamTerminalEvent);
				if (terminalFailure) {
					if (terminalFailure.code === "TASK_AWAITING_INPUT") {
						throw new ElnoraError(`Task ${taskId} is awaiting input: ${terminalFailure.message}`, {
							code: "TASK_AWAITING_INPUT",
							suggestion: `Inspect or respond with: elnora tasks messages ${taskId}`,
						});
					}
					if (terminalFailure.code === "TASK_AWAITING_APPROVAL") {
						throw new ElnoraError(`Task ${taskId} is awaiting approval: ${terminalFailure.message}`, {
							code: "TASK_AWAITING_APPROVAL",
							suggestion: `Review and approve or inspect with: elnora tasks messages ${taskId}`,
						});
					}
					if (terminalFailure.code === "TASK_INCOMPLETE") {
						throw new ElnoraError(
							`Task ${taskId} is not in a terminal completed state (${terminalFailure.status}): ${terminalFailure.message}`,
							{
								code: "TASK_INCOMPLETE",
								suggestion: `Inspect task status with: elnora tasks messages ${taskId}`,
							},
						);
					}
					throw new ElnoraError(`Task ${taskId} failed (${terminalFailure.status}): ${terminalFailure.message}`, {
						code: "TASK_FAILED",
					});
				}
				if (taskDetailError) {
					throw new ElnoraError(
						`Failed to verify persisted task status for ${taskId}: ${sanitizeErrorMessage(taskDetailError)}`,
						{ code: "PERSISTED_STATE_UNAVAILABLE" },
					);
				}
				if (persistedMessagesError) {
					throw new ElnoraError(
						`Failed to verify persisted task messages for ${taskId}: ${sanitizeErrorMessage(persistedMessagesError)}`,
						{ code: "PERSISTED_STATE_UNAVAILABLE" },
					);
				}
				if (!finalMessage) {
					throw new ElnoraError(`Persisted assistant reply is missing for task ${taskId} after stream completion.`, {
						code: "TASK_INCOMPLETE",
						suggestion: `Inspect task messages with: elnora tasks messages ${taskId}`,
					});
				}
				if (modelCallsError) {
					throw new ElnoraError(
						`Failed to fetch served-model provenance for task ${taskId}: ${sanitizeErrorMessage(modelCallsError)}`,
						{ code: "MODEL_CALLS_FAILED" },
					);
				}

				// 7. Download outputs binary-safely if --download-outputs was specified (fail closed on any error).
				let downloaded: DownloadedArtifact[] = [];
				if (opts.downloadOutputs) {
					if (taskDetailError || attachmentsError) {
						const errMsg = sanitizeErrorMessage(taskDetailError ?? attachmentsError);
						throw new ElnoraError(`Failed to list task outputs for download: ${errMsg}`, {
							code: "OUTPUT_DOWNLOAD_FAILED",
						});
					}
					const uploadedIds = new Set(uploaded.map((u) => u.fileId));
					const result = await downloadTaskOutputs(
						client,
						taskId,
						opts.downloadOutputs as string,
						taskDetail,
						attachments,
						uploadedIds,
					);
					downloaded = result.downloaded;
					trace.downloadedOutputs = downloaded;
					if (result.errors.length > 0) {
						trace.downloadErrors = result.errors;
						const summary = result.errors.map((e) => `${e.fileName}: ${e.error}`).join("; ");
						throw new ElnoraError(`Failed to download ${result.errors.length} output(s): ${summary}`, {
							code: "OUTPUT_DOWNLOAD_FAILED",
						});
					}
				}
				trace.downloadedOutputs = downloaded;
				trace.status = "completed";
				trace.exitCode = 0;
				flushTrace(true);

				if (jsonMode) {
					const payload = scrubData({
						taskId,
						status: "completed",
						content: finalText,
						uploadedFiles: uploaded,
						downloadedOutputs: downloaded,
						usage,
					});
					console.log(JSON.stringify(payload, null, parentOpts.compact ? 0 : 2));
				}
			} catch (err) {
				const error = err instanceof Error ? err : new Error(String(err));
				const code = error instanceof ElnoraError && error.code === "RESPONSE_TIMEOUT" ? 124 : getExitCode(error);
				if (code === 124) {
					trace.status = "timeout";
				} else if (error instanceof ElnoraError && error.code === "TASK_AWAITING_INPUT") {
					trace.status = "awaiting_input";
				} else if (error instanceof ElnoraError && error.code === "TASK_AWAITING_APPROVAL") {
					trace.status = "awaiting_approval";
				} else {
					trace.status = "failed";
				}
				trace.exitCode = code;
				trace.error = formatErrorPayload(error);
				if (!(error instanceof ElnoraError && error.code === "TRACE_WRITE_FAILED")) {
					flushTrace(false);
				}

				if (jsonMode || !process.stderr.isTTY) {
					process.stderr.write(`${JSON.stringify(formatErrorPayload(error), null, 2)}\n`);
				} else {
					process.stderr.write(`${formatErrorForHuman(error)}\n`);
				}
				process.exit(code);
			}
		});
	attachGlobalOptions(runCmd);
}
