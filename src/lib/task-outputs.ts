/** Save the files that a task produced: safe names, a safe folder, and limits on the size. */

import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, lstatSync } from "node:fs";
import { extname, join, parse, resolve, sep } from "node:path";
import type { BinaryResponse, ElnoraApiClient } from "./client.js";
import { ElnoraError, NotFoundError, sanitizeErrorMessage, ValidationError } from "./errors.js";
import {
	isErrnoCode,
	normalizeSystemRootAlias,
	prepareSafeOutputDirSync,
	writeContainedFileExclusiveSync,
} from "./fs-safe.js";
import { metadataOf } from "./run-outcome.js";

const MAX_DOWNLOAD_FILE_BYTES = 104_857_600; // 100 MB per file
const MAX_DOWNLOAD_TOTAL_BYTES = 524_288_000; // 500 MB total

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

export const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;
export const DANGEROUS_OUTPUT_NAMES = new Set(["desktop.ini", "autorun.inf"]);
export const UNICODE_BIDI_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

function sha256(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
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

export function validateOutputDirUpfront(dirPath: string): void {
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
