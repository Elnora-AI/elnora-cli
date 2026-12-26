/**
 * Headless single-command runner for CI, automation, and benchmarks.
 *
 * Examples:
 *   elnora run "Analyze sample.csv and produce summary.pdf" --attach ./sample.csv --download-outputs ./out --trace-out ./trace.json
 *   cat prompt.md | elnora run - --workdir ./inputs --timeout 1800 --json
 */

import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join, parse, relative, resolve, sep } from "node:path";
import type { Command } from "commander";
import { attachGlobalOptions, resolveGlobalOptions } from "../adapters/cli.js";
import { type BinaryResponse, ElnoraApiClient } from "../lib/client.js";
import { VERSION } from "../lib/config.js";
import {
	ElnoraError,
	formatErrorForHuman,
	formatErrorPayload,
	getExitCode,
	NotFoundError,
	sanitizeErrorMessage,
	scrub,
	scrubData,
	ValidationError,
} from "../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../lib/formats.generated.js";
import {
	assertNoSymlinkSegments,
	isErrnoCode,
	normalizeSystemRootAlias,
	prepareSafeOutputDirSync,
	readBoundedFileSync,
	writeContainedFileExclusiveSync,
	writeFileAtomicNoFollowSync,
} from "../lib/fs-safe.js";
import { finishAfterClosedPipe } from "../lib/pipe.js";
import { pollForResponse, repliesAfter } from "../lib/poll.js";
import { resolveApiKey } from "../lib/profiles.js";
import { exitCodeOf, metadataOf, outcomeOf, type RunOutcome, withTaskStatus } from "../lib/run-outcome.js";
import { readStdin } from "../lib/stdin.js";
import { resolveStreamAiServerUrl } from "../lib/stream.js";
import { streamReply } from "../lib/stream-reply.js";
import { stripControlChars } from "../lib/tty.js";
import { mayHaveArrived } from "./_shared/lost-send.js";

const MAX_PROMPT_CHARS = 100_000;
const MAX_TITLE_CHARS = 100;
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

export interface FailedDownload {
	/** Empty when a whole list could not be read. */
	fileId: string;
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

export type SkipReason = "secret" | "hardlink" | "empty" | "blocked" | "hidden" | "symlink";

export interface CollectWorkdirOptions {
	/** The option that named the directory, for the error messages. */
	label?: string;
	/** Called for every file, link and folder that stays out. */
	onSkip?: (path: string, reason: SkipReason) => void;
	maxFiles?: number;
	maxFileBytes?: number;
	maxTotalBytes?: number;
}

export interface DownloadOutputsOptions {
	/** The task had runs before this one, so a listed file may have been deleted on purpose. */
	continuesTask?: boolean;
	/** The agent's saved replies of this run, newest first. Their sources name the files that it made. */
	replies?: Record<string, unknown>[];
	/** The list that gets each saved file, so that the trace of an interrupted run has it. */
	downloaded?: DownloadedArtifact[];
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
	"id_rsa",
	"id_ed25519",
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
/** A word of the name that ends like this names a secret: `secret`, `clientsecret`, `authtoken`. */
const SENSITIVE_WORD_RE = /(?:secrets?|token|credentials?|apikey|passwords?|passwd|passphrase|kubeconfig)$/;
/** `tokens` alone can be data (`tokens.csv`), but not after one of these words. */
const TOKEN_KINDS = new Set(["access", "api", "auth", "id", "oauth", "refresh"]);

export const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
export const DANGEROUS_OUTPUT_NAMES = new Set(["desktop.ini", "autorun.inf"]);
export const UNICODE_BIDI_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

function sha256(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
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
	const segments = camelSplit.split(/[^a-z0-9]+/).filter(Boolean);
	for (let i = 0; i < segments.length; i++) {
		if (SENSITIVE_WORD_RE.test(segments[i])) return true;
		if (TOKEN_KINDS.has(segments[i]) && segments[i + 1] === "tokens") return true;
		if (segments[i] === "api" && segments[i + 1] === "key") return true;
		if (segments[i] === "private" && segments[i + 1] === "key") return true;
		if (segments[i] === "sa" && segments[i + 1] === "key") return true;
		if (segments[i] === "service" && segments[i + 1] === "account") return true;
	}
	return false;
}

/**
 * Recursively collect regular, non-sensitive files inside `--workdir` (or `bulk files-upload --dir`).
 * Rejects symlinked workdir roots, skips internal symlinks/dotfiles/secret files/ignored dirs,
 * and enforces file-count, per-file byte, and total byte limits.
 */
export function collectFilesFromDir(dir: string, opts?: CollectWorkdirOptions): string[] {
	const maxFiles = opts?.maxFiles ?? MAX_WORKDIR_FILES;
	const maxFileBytes = opts?.maxFileBytes ?? MAX_UPLOAD_BYTES;
	const maxTotalBytes = opts?.maxTotalBytes ?? MAX_WORKDIR_TOTAL_BYTES;
	const label = opts?.label ?? "--workdir";

	const safeRoot = assertNoSymlinkSegments(dir, { allowMissingLeaf: false, label });
	const rootStat = lstatSync(safeRoot);
	if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
		throw new ValidationError(`${label} must be a real directory (symlinks are not allowed): '${dir}'.`);
	}
	const realRoot = realpathSync(safeRoot);
	const realRootPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;

	const files: string[] = [];
	let totalBytes = 0;

	const walk = (cur: string) => {
		for (const entry of readdirSync(cur, { withFileTypes: true })) {
			const lowerName = entry.name.toLowerCase();
			const full = join(cur, entry.name);
			if (entry.isSymbolicLink()) {
				opts?.onSkip?.(relative(realRoot, full), "symlink");
				continue;
			}
			if (entry.name.startsWith(".") || IGNORED_WORKDIR_DIRS.has(lowerName)) {
				opts?.onSkip?.(relative(realRoot, full), "hidden");
				continue;
			}
			let st: ReturnType<typeof lstatSync>;
			try {
				st = lstatSync(full);
			} catch {
				continue;
			}
			if (st.isSymbolicLink()) continue;

			if (st.isDirectory()) {
				const relDir = full.slice(realRootPrefix.length).replace(/\\/g, "/").toLowerCase();
				if (relDir === ".config/gcloud" || relDir === "config/gcloud") {
					opts?.onSkip?.(relative(realRoot, full), "secret");
					continue;
				}
				walk(full);
			} else if (st.isFile()) {
				const reason = skipReason(entry.name, st);
				if (reason) {
					opts?.onSkip?.(relative(realRoot, full), reason);
					continue;
				}
				const realFile = realpathSync(full);
				if (!realFile.startsWith(realRootPrefix)) continue;

				if (files.length >= maxFiles) {
					throw new ValidationError(`${label} exceeds maximum file limit (${maxFiles} files).`);
				}
				if (st.size > maxFileBytes) {
					throw new ValidationError(
						`File '${entry.name}' in ${label} exceeds the per-file size limit (${st.size} > ${maxFileBytes} bytes).`,
					);
				}
				totalBytes += st.size;
				if (totalBytes > maxTotalBytes) {
					throw new ValidationError(
						`${label} total size exceeds maximum limit (${totalBytes} > ${maxTotalBytes} bytes).`,
					);
				}
				files.push(full);
			}
		}
	};

	walk(realRoot);
	return files.sort();
}

function skipReason(name: string, file: { size: number; nlink: number }): SkipReason | undefined {
	if (isSensitiveWorkdirFile(name)) return "secret";
	if (file.nlink > 1) return "hardlink";
	if (isHazardFilename(name)) return "blocked";
	return file.size === 0 ? "empty" : undefined;
}

/**
 * The name that each file gets on the platform. The agent opens an attached file by its name, so files with the
 * same name also get the names of their folders: `plate1_data.csv` and `plate2_data.csv`.
 */
export function uploadNames(paths: readonly string[]): string[] {
	const nameAt = (path: string, folders: number) => {
		const parts = path.split(/[\\/]/).filter(Boolean);
		const file = parts.pop() ?? "";
		// The platform and validateOutputFileName refuse some characters of a folder name, and more than 255 bytes.
		const folder = (folders > 0 ? parts.slice(-folders).join("_") : "")
			.replace(/[:\p{Cc}\p{Cf}]/gu, "_")
			.replace(/\.{2,}/g, ".")
			.replace(/^[. ]+/, "");
		const name = folder ? `${folder}_${file}` : file;
		return Buffer.byteLength(name) > 255 ? file : name;
	};
	const names = paths.map((path) => nameAt(path, 0));
	const count = (name: string) => names.filter((other) => other.toLowerCase() === name.toLowerCase()).length;
	for (let folders = 1; folders <= 5 && names.some((name) => count(name) > 1); folders++) {
		const same = names.map((name) => count(name) > 1);
		for (const [i, path] of paths.entries()) if (same[i]) names[i] = nameAt(path, folders);
	}
	// "p1/d.csv" and "p1_d.csv" still share a name.
	const taken = new Set<string>();
	return names.map((name) => {
		let unique = name;
		for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = name.replace(/(\.[^.]*)?$/, `-${n}$1`);
		taken.add(unique.toLowerCase());
		return unique;
	});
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
	let existing = cur;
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
			existing = cur;
		} catch (err) {
			if (isErrnoCode(err, "ENOENT")) {
				break;
			}
			throw err;
		}
	}
	try {
		accessSync(existing, fsConstants.W_OK);
	} catch {
		throw new ValidationError(`--download-outputs directory is not writable: '${existing}'.`);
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
	const scrubbed = scrubData(trace, { redactEmails: true, isContent: true });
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

/**
 * Download what the run produced into a symlink-safe, contained directory with strict filename
 * validation, streaming byte caps, and fail-closed error tracking: the inputs the agent changed, the
 * workspace files the agent created (named by the reply, or referenceType "output"), and the task attachments.
 */
export async function downloadTaskOutputs(
	client: Pick<ElnoraApiClient, "get" | "getBytes" | "getPresignedBytes">,
	taskId: string,
	outDir: string,
	taskDetail: Record<string, unknown> | null,
	attachments: unknown,
	uploaded: Iterable<UploadedArtifact>,
	opts?: DownloadOutputsOptions,
): Promise<{ downloaded: DownloadedArtifact[]; errors: FailedDownload[]; outputsMissing: boolean }> {
	const maxFileBytes = opts?.maxFileBytes ?? MAX_DOWNLOAD_FILE_BYTES;
	const maxTotalBytes = opts?.maxTotalBytes ?? MAX_DOWNLOAD_TOTAL_BYTES;
	const realOutDir = prepareSafeOutputDirSync(outDir, "--download-outputs");

	const downloaded = opts?.downloaded ?? [];
	const errors: FailedDownload[] = [];
	const seenIds = new Set<string>();
	const usedNames = new Set<string>();
	let totalDownloadedBytes = 0;
	let outputsMissing = false;

	/** Run one download. An error is listed and does not stop the others. */
	const attempt = async (fileId: string, name: unknown, download: () => Promise<void>, mayBeGone = false) => {
		try {
			await download();
		} catch (err) {
			errors.push({ fileId, fileName: String(name ?? fileId), error: sanitizeErrorMessage(err) });
			if (!(mayBeGone && err instanceof NotFoundError)) outputsMissing = true;
		}
	};

	/** Read a file within the byte limits. */
	const read = async (name: string, get: (maxBytes: number) => Promise<BinaryResponse>): Promise<BinaryResponse> => {
		const limit = Math.min(maxFileBytes, maxTotalBytes - totalDownloadedBytes);
		if (limit <= 0) {
			throw new ValidationError(`Output download total byte limit (${maxTotalBytes} bytes) exceeded.`);
		}
		const file = await get(limit);
		if (file.exceededLimit || file.bytes.byteLength > limit) {
			throw new ValidationError(
				`Output '${name}' exceeds download size limit (${file.sizeBytes ?? file.bytes.byteLength} > ${limit} bytes).`,
			);
		}
		return file;
	};
	const readWorkspaceFile = (id: string, name: string) =>
		read(name, (maxBytes) => client.getBytes("file_download", { pathParams: { id }, maxBytes }));

	const save = (fileId: string, cleanName: string, { bytes, contentType }: BinaryResponse) => {
		const fileName = uniqueDestName(realOutDir, cleanName, usedNames);
		const localPath = writeContainedFileExclusiveSync(realOutDir, fileName, bytes);
		totalDownloadedBytes += bytes.byteLength;
		downloaded.push({
			fileId,
			fileName,
			localPath,
			sizeBytes: bytes.byteLength,
			sha256: sha256(bytes),
			contentType,
		});
	};

	// First, because the list below calls an edited input an input and would skip it.
	for (const input of uploaded) {
		seenIds.add(input.fileId);
		await attempt(input.fileId, input.fileName, async () => {
			const file = await readWorkspaceFile(input.fileId, input.fileName);
			if (sha256(file.bytes) !== input.sha256) save(input.fileId, validateOutputFileName(input.fileName), file);
		});
	}

	const fileRefs: Record<string, unknown>[] = Array.isArray(taskDetail?.fileReferences)
		? [...taskDetail.fileReferences]
		: [];
	// A file that the agent saved to the workspace is not in the task's own file list, only in its replies' sources.
	// A reply lists the files that it read first, and then those that it saved, the oldest first.
	const sources = (opts?.replies ?? []).flatMap((reply) => {
		const { sources: listed } = metadataOf(reply);
		return Array.isArray(listed) ? ([...listed].reverse() as Record<string, unknown>[]) : [];
	});
	// A later reply that only read the file does not mark it.
	const createdIds = new Set(sources.filter((source) => source?.created === true).map(({ fileId }) => String(fileId)));
	const checkedIds = new Set(seenIds);
	for (const source of sources) {
		const fid = String(source?.fileId ?? "");
		if (!fid || checkedIds.has(fid)) continue;
		checkedIds.add(fid);
		await attempt(fid, source.title, async () => {
			if (createdIds.has(fid) || (await isWrittenByTask(client, fid, taskId))) {
				fileRefs.push({ fileId: fid, fileName: source.title });
			}
		});
	}
	for (const ref of fileRefs) {
		const refType = String(ref.referenceType ?? "").toLowerCase();
		if (refType && refType !== "output") continue;
		const fid = String(ref.fileId ?? ref.id ?? "");
		if (!fid || seenIds.has(fid)) continue;
		seenIds.add(fid);
		const rawName = ref.fileName ?? ref.name;
		await attempt(
			fid,
			rawName,
			async () => {
				const cleanName = resolveCandidateOutputName(rawName, fid);
				save(fid, cleanName, await readWorkspaceFile(fid, cleanName));
			},
			opts?.continuesTask,
		);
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
		if (!aid || seenIds.has(aid) || (linkedFileId && seenIds.has(linkedFileId))) continue;
		seenIds.add(aid);
		const rawName = rec.filename ?? rec.fileName ?? rec.name;
		await attempt(
			linkedFileId || aid,
			rawName,
			async () => {
				const cleanName = resolveCandidateOutputName(rawName, aid);
				const link = (
					await client.get<{ downloadUrl?: string }>("task_attachment_content", { pathParams: { id: taskId, aid } })
				)?.downloadUrl;
				if (typeof link === "string") {
					save(
						linkedFileId || aid,
						cleanName,
						await read(cleanName, (maxBytes) => client.getPresignedBytes(link, { maxBytes })),
					);
				} else if (linkedFileId) {
					save(linkedFileId, cleanName, await readWorkspaceFile(linkedFileId, cleanName));
				} else {
					throw new ElnoraError("The platform gave no download link.");
				}
			},
			opts?.continuesTask,
		);
	}

	return { downloaded, errors, outputsMissing };
}

/** Whether the task wrote the file's current version. The reply does not mark a file that was read before it was rewritten. */
async function isWrittenByTask(client: Pick<ElnoraApiClient, "get">, id: string, taskId: string): Promise<boolean> {
	const file = await client
		.get<{ headVersion?: { sourceTaskId?: string } }>("file", { pathParams: { id } })
		.catch((err) => {
			// A file that is gone, or that this person may not read. The platform answers 403 for both.
			if (err instanceof NotFoundError || (err instanceof ElnoraError && err.code === "FORBIDDEN")) return null;
			throw err;
		});
	return file?.headVersion?.sourceTaskId === taskId;
}

export async function uploadLocalFile(
	client: Pick<ElnoraApiClient, "post" | "putPresignedBytes">,
	localPath: string,
	opts: { folderId?: string; enforceSecretDenylist?: boolean; uploadName?: string },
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
	const { folderId } = opts;
	const endpoint = folderId ? "folder_upload" : "file_upload";
	const body: Record<string, unknown> = {
		fileName: opts.uploadName ?? fileName,
		contentType: mime,
		fileSizeBytes: bytes.byteLength,
		...(folderId ? { folderId } : {}),
	};
	const init = await client.post<{
		fileId?: string;
		id?: string;
		versionId?: string;
		uploadUrl?: string;
		url?: string;
	}>(endpoint, body, folderId ? { pathParams: { id: folderId } } : undefined);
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
		fileName: opts.uploadName ?? fileName,
		localPath: safePath,
		sizeBytes: bytes.byteLength,
		sha256: sha256(bytes),
	};
}

export function addRunCommand(program: Command): void {
	const runCmd = program
		.command("run")
		.argument("[prompt]", "Prompt text (use '-' to read from stdin)")
		.description("Headless end-to-end agent execution for CI, automation, and benchmarks")
		.option("--prompt-file <path>", "Read prompt text from a local file (up to 100K chars)")
		.option("--title <title>", "Task title, up to 100 chars (defaults to first 80 chars of prompt)")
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
				failedDownloads: [] as FailedDownload[],
			};

			/** Returns the error when the file cannot be written. */
			const flushTrace = (): ElnoraError | undefined => {
				if (!validatedTraceOutPath) return undefined;
				trace.endedAt = new Date().toISOString();
				trace.durationMs = Date.now() - startMs;
				try {
					writeTraceFileSafely(validatedTraceOutPath, trace);
					return undefined;
				} catch (err) {
					return new ElnoraError(`Failed to write --trace-out file: ${sanitizeErrorMessage(err)}`, {
						code: "TRACE_WRITE_FAILED",
					});
				}
			};

			const printError = (error: Error) => {
				const text =
					jsonMode || !process.stderr.isTTY
						? JSON.stringify(formatErrorPayload(error), null, 2)
						: formatErrorForHuman(error);
				process.stderr.write(`${text}\n`);
			};

			/** Report an error of a run that ended. The first one is the reason in the trace. */
			const reportError = (error: Error) => {
				trace.error ??= formatErrorPayload(error);
				printError(error);
			};

			finishAfterClosedPipe();
			let messageSent = false;
			const taskHint = () =>
				`Task ${trace.taskId} may still run. Read it with: elnora tasks messages ${trace.taskId}. Stop it with: elnora tasks cancel ${trace.taskId}`;
			const onSignal = (signal: NodeJS.Signals) => {
				const exitCode = signal === "SIGINT" ? 130 : 143;
				Object.assign(trace, { status: "cancelled", exitCode });
				flushTrace();
				if (messageSent) process.stderr.write(`\n${taskHint()}\n`);
				process.exit(exitCode);
			};
			// Not once(): npm and npx send Ctrl+C a second time, which would end the process in the middle of onSignal.
			process.on("SIGINT", onSignal);
			process.on("SIGTERM", onSignal);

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
					if (st.size === 0) throw new ValidationError(`Cannot attach empty 0-byte file '${basename(safePath)}'.`);
					if (isHazardFilename(basename(safePath))) {
						throw new ValidationError(`Elnora does not accept files of this type: '${basename(safePath)}'.`);
					}
					explicitAttachPaths.push(safePath);
				}
				// `hidden` is not reported: almost every folder has a .git or a .DS_Store.
				const skipped: Record<SkipReason, string[]> = {
					secret: [],
					hardlink: [],
					empty: [],
					blocked: [],
					hidden: [],
					symlink: [],
				};
				const workdirPaths = opts.workdir
					? collectFilesFromDir(opts.workdir as string, { onSkip: (path, reason) => skipped[reason].push(path) })
					: [];
				const reportSkipped = (paths: string[], why: string, advice = "") => {
					if (paths.length === 0) return;
					process.stderr.write(
						`Not attached from --workdir, because ${why}: ${stripControlChars(paths.join(", "))}. ${advice}`
							.trimEnd()
							.concat("\n"),
					);
				};
				reportSkipped(skipped.secret, "the name looks like a secret", "Use --attach for a file that is safe to send.");
				reportSkipped(skipped.hardlink, "the file has hard links", "Attach a copy of it instead.");
				reportSkipped(skipped.symlink, "it is a symbolic link", "Copy the file or folder there instead.");
				reportSkipped(skipped.empty, "the file is empty");
				reportSkipped(skipped.blocked, "Elnora does not accept files of this type");
				// By inode: macOS and Windows open "Inputs/a.csv" also as "inputs/a.csv".
				const seenFiles = new Set<string>();
				const attachItems = [
					...explicitAttachPaths.map((path) => ({ path, fromWorkdir: false })),
					...workdirPaths.map((path) => ({ path, fromWorkdir: true })),
				].filter(({ path }) => {
					const { dev, ino } = lstatSync(path, { bigint: true });
					const isNew = !seenFiles.has(`${dev}:${ino}`);
					seenFiles.add(`${dev}:${ino}`);
					return isNew;
				});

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

				const givenTitle = opts.title as string | undefined;
				if (givenTitle && givenTitle.length > MAX_TITLE_CHARS) {
					throw new ValidationError(`--title exceeds ${MAX_TITLE_CHARS} characters (got ${givenTitle.length}).`);
				}

				const timeoutSec = Number(opts.timeout ?? 1800);
				if (!Number.isInteger(timeoutSec) || timeoutSec < 10 || timeoutSec > 86_400) {
					throw new ValidationError("--timeout must be a whole number of seconds between 10 and 86400.");
				}
				const timeoutMs = timeoutSec * 1000;

				const apiKey = resolveApiKey(profileName);
				const client = new ElnoraApiClient(apiKey);
				if (opts.stream !== false && !jsonMode) {
					resolveStreamAiServerUrl(client.baseUrl);
				}

				// Without files:read the platform sends an empty file list, not an error, so check before the paid run.
				// No scope list (or an empty one) means that the scopes are unknown.
				const readWhoami = () => client.get<Record<string, unknown>>("auth_whoami").catch(() => null);
				const earlyWhoami = opts.downloadOutputs ? await readWhoami() : null;
				const scopes = earlyWhoami?.scopes;
				if (Array.isArray(scopes) && scopes.length > 0 && !scopes.includes("files:read") && !scopes.includes("*")) {
					throw new ElnoraError("--download-outputs needs an API key with the files:read scope.", {
						code: "FORBIDDEN",
						suggestion: "Run 'elnora whoami' to see the scopes of your key, or run again without --download-outputs.",
					});
				}

				// 2. Create or reuse task
				let taskId = opts.task as string | undefined;
				if (!taskId) {
					const title = givenTitle ?? prompt.replace(/\s+/g, " ").slice(0, 80);
					const created = await client.post<{ id: string }>("tasks", { title });
					taskId = created.id;
				}
				trace.taskId = taskId;

				// 3. Upload validated --attach / --workdir inputs
				const uploaded: UploadedArtifact[] = [];
				trace.uploadedFiles = uploaded;
				const names = uploadNames(attachItems.map((item) => item.path));
				for (const [i, item] of attachItems.entries()) {
					if (names[i] !== basename(item.path)) {
						process.stderr.write(`${stripControlChars(`Attached ${item.path} as ${names[i]}`)}\n`);
					}
					// No task id here: the platform would file the upload as an output of the task. The message below
					// names the files in referencedFileIds, which links them as inputs.
					uploaded.push(
						await uploadLocalFile(client, item.path, {
							folderId: opts.folder as string | undefined,
							enforceSecretDenylist: item.fromWorkdir,
							uploadName: names[i],
						}),
					);
				}

				// 4. Send message
				messageSent = true;
				const sent = await client
					.post<Record<string, unknown>>(
						"task_messages",
						{
							content: prompt,
							...(uploaded.length > 0 ? { referencedFileIds: uploaded.map((u) => u.fileId) } : {}),
						},
						{ pathParams: { id: taskId } },
					)
					.catch((err) => {
						// Any other refusal is an answer: the message did not arrive.
						messageSent = mayHaveArrived(err);
						throw err;
					});
				const afterSeq = (sent?.sequence as number) ?? (sent?.sequenceNumber as number) ?? 0;

				// 5. Stream or poll; the saved reply decides the text and the outcome
				let finalMessage: Record<string, unknown>;
				let outcome: RunOutcome;
				let unsaved: ElnoraError | undefined;
				if (opts.stream !== false && !jsonMode) {
					({
						message: finalMessage,
						outcome,
						unsaved,
					} = await streamReply(client, { taskId, afterSequence: afterSeq, apiKey, timeoutMs, quiet }));
				} else {
					finalMessage = (await pollForResponse(client, taskId, afterSeq, { timeoutMs })) as Record<string, unknown>;
					outcome = outcomeOf(finalMessage, taskId);
					if (!jsonMode && finalMessage.content) {
						process.stdout.write(
							`${scrub(stripControlChars(String(finalMessage.content), true), { isContent: true })}\n`,
						);
					}
				}
				trace.finalMessage = finalMessage;
				messageSent = false; // The run is over, so nothing is left to cancel.

				// 6. Collect benchmark provenance (best-effort so missing optional endpoints never break run).
				// The trace needs the model calls, and --download-outputs needs the two lists.
				let modelCallsError: unknown;
				const unreadLists: FailedDownload[] = [];
				const unknownList = (list: string) => (err: unknown) => {
					unreadLists.push({ fileId: "", fileName: `(${list} of the task)`, error: sanitizeErrorMessage(err) });
					return null;
				};
				const [whoami, taskDetail, collectedModelCalls, usage, workRecord, attachments, messages] = await Promise.all([
					earlyWhoami ?? readWhoami(),
					client
						.get<Record<string, unknown>>("task", {
							pathParams: { id: taskId },
							queryParams: { includeMessages: false },
						})
						.catch(unknownList("file list")),
					collectTaskModelCalls(client, taskId).catch((err) => {
						modelCallsError = err;
						return null;
					}),
					client.get("task_usage", { pathParams: { id: taskId } }).catch(() => null),
					client.get("task_work_record", { pathParams: { id: taskId } }).catch(() => null),
					client.get("task_attachments", { pathParams: { id: taskId } }).catch(unknownList("attachment list")),
					// Also the replies from before the background helpers ended: each names only the files of its own turn.
					opts.downloadOutputs
						? client
								.get("task_messages", { pathParams: { id: taskId }, queryParams: { limit: 100 } })
								.catch(unknownList("reply list"))
						: null,
				]);
				trace.whoami = whoami
					? {
							userId: whoami.userId,
							organizationId: whoami.organizationId,
							organizationSlug: whoami.organizationSlug,
							role: whoami.role,
							authType: whoami.authType,
						}
					: null;
				const { servedModels = null, ...modelCalls } = collectedModelCalls ?? {};
				trace.modelCalls = collectedModelCalls ? modelCalls : null;
				trace.servedModels = servedModels;
				trace.usage = usage;
				trace.workRecord = workRecord;

				// 6b. Only a finished reply that the platform saved counts as a success.
				outcome = withTaskStatus(outcome, taskDetail, taskId);
				if (unsaved && outcome.status === "completed") {
					outcome = { ...outcome, status: "failed" };
					reportError(unsaved);
				} else if (outcome.status === "needs_input") {
					const { code, notice: suggestion } = outcome;
					reportError(new ElnoraError(`Task ${taskId} waits for a person.`, { code, suggestion }));
				} else if (outcome.status === "failed" || outcome.status === "cancelled") {
					const reason = sanitizeErrorMessage(outcome.reason || finalMessage.content || "The agent gave no reason.");
					const end = outcome.code ? "did not finish" : outcome.status;
					const code = outcome.code ?? "TASK_FAILED";
					const suggestion = outcome.code && `Read the task with: elnora tasks messages ${taskId}`;
					reportError(new ElnoraError(`Task ${taskId} ${end}: ${reason}`, { code, suggestion }));
				} else if (outcome.notice) {
					process.stderr.write(`${outcome.notice}\n`);
				}
				// Only the trace shows the models that served the run, so only a run with --trace-out needs them.
				const modelsMissing = modelCallsError !== undefined && validatedTraceOutPath !== undefined;
				if (modelsMissing) {
					const reason = sanitizeErrorMessage(modelCallsError);
					reportError(
						new ElnoraError(`Cannot read the models that served task ${taskId}: ${reason}`, {
							code: "MODEL_CALLS_FAILED",
						}),
					);
				}

				// 7. Download outputs binary-safely if --download-outputs was specified. A missing file never exits 0.
				const downloaded: DownloadedArtifact[] = [];
				trace.downloadedOutputs = downloaded;
				let failedDownloads: FailedDownload[] = [];
				let outputsMissing = false;
				if (opts.downloadOutputs) {
					const result = await downloadTaskOutputs(
						client,
						taskId,
						opts.downloadOutputs as string,
						taskDetail,
						attachments,
						uploaded,
						{
							continuesTask: Boolean(opts.task),
							// Newest first: when two files have the same name, the last one that was saved keeps it.
							replies: [finalMessage, ...repliesAfter(messages, afterSeq)],
							downloaded,
						},
					).catch((err) => ({
						// The run is paid for, so its answer still comes out.
						errors: [{ fileId: "", fileName: String(opts.downloadOutputs), error: sanitizeErrorMessage(err) }],
						outputsMissing: true,
					}));
					failedDownloads = [...unreadLists, ...result.errors];
					outputsMissing = result.outputsMissing || unreadLists.length > 0;
					if (failedDownloads.length > 0) {
						const names = failedDownloads.map((f) => `${f.fileName}: ${f.error}`).join("; ");
						const summary = stripControlChars(`Failed to download ${failedDownloads.length} output(s): ${names}`);
						if (outputsMissing) printError(new ElnoraError(summary, { code: "OUTPUT_DOWNLOAD_FAILED" }));
						else process.stderr.write(`${summary}\n`);
					}
				}

				const exitCode = exitCodeOf(outcome) || (outputsMissing || modelsMissing ? 1 : 0);
				const result = { status: outcome.status, partial: outcome.partial, stopReason: outcome.stopReason };
				trace.failedDownloads = failedDownloads;
				Object.assign(trace, result, { exitCode });
				if (modelsMissing && outcome.status === "completed") trace.status = "failed";
				// Not thrown: the files are saved and the JSON result below must still come out.
				const traceError = flushTrace();
				if (traceError) printError(traceError);
				if (exitCode !== 0 || traceError) process.exitCode = exitCode || 1;

				if (jsonMode) {
					const payload = scrubData(
						{
							taskId,
							...result,
							content: finalMessage.content ?? "",
							uploadedFiles: uploaded,
							downloadedOutputs: downloaded,
							failedDownloads,
							usage,
						},
						{ isContent: true },
					);
					console.log(JSON.stringify(payload, null, parentOpts.compact ? 0 : 2));
				}
			} catch (err) {
				const error = err instanceof Error ? err : new Error(String(err));
				const code = getExitCode(error);
				trace.status = code === 124 ? "timeout" : "failed";
				trace.exitCode = code;
				const payload = formatErrorPayload(error);
				const shown =
					messageSent && !payload.suggestion?.includes(String(trace.taskId))
						? new ElnoraError(error.message, {
								code: payload.code,
								suggestion: [payload.suggestion, taskHint()].filter(Boolean).join(" "),
							})
						: error;
				trace.error = formatErrorPayload(shown);
				const traceError = flushTrace();
				if (traceError) process.stderr.write(`Warning: ${traceError.message}\n`);

				printError(shown);
				process.exit(code);
			} finally {
				process.off("SIGINT", onSignal);
				process.off("SIGTERM", onSignal);
			}
		});
	attachGlobalOptions(runCmd);
}
