/**
 * Headless single-command runner for CI, automation, and benchmarks.
 *
 * Examples:
 *   elnora run "Analyze sample.csv and produce summary.pdf" --attach ./sample.csv --download-outputs ./out --trace-out ./trace.json
 *   cat prompt.md | elnora run - --workdir ./inputs --timeout 1800 --json
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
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
	scrubData,
	ValidationError,
} from "../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../lib/formats.generated.js";
import { readBoundedFileSync } from "../lib/fs-safe.js";
import { pollForResponse } from "../lib/poll.js";
import { resolveApiKey } from "../lib/profiles.js";
import { readStdin } from "../lib/stdin.js";
import { streamTask } from "../lib/stream.js";
import { StreamRenderer } from "../lib/stream-renderer.js";

const MAX_PROMPT_CHARS = 100_000;

interface UploadedArtifact {
	fileId: string;
	versionId: string;
	fileName: string;
	localPath: string;
	sizeBytes: number;
	sha256: string;
}

interface DownloadedArtifact {
	fileId: string;
	fileName: string;
	localPath: string;
	sizeBytes: number;
	sha256: string;
	contentType: string;
}

const IGNORED_WORKDIR_DIRS = new Set(["node_modules", "__pycache__"]);

function collectFilesFromDir(dir: string): string[] {
	const files: string[] = [];
	const walk = (cur: string) => {
		for (const entry of readdirSync(cur, { withFileTypes: true })) {
			if (entry.name.startsWith(".") || entry.isSymbolicLink() || IGNORED_WORKDIR_DIRS.has(entry.name)) continue;
			const full = join(cur, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile()) files.push(full);
		}
	};
	walk(resolve(dir));
	return files.sort();
}

function uniqueDestPath(
	outDir: string,
	desiredName: string,
	usedNames: Set<string>,
): { fileName: string; dest: string } {
	const ext = extname(desiredName);
	const stem = ext ? desiredName.slice(0, -ext.length) : desiredName;
	let candidate = desiredName;
	let n = 2;
	while (usedNames.has(candidate.toLowerCase()) || existsSync(join(outDir, candidate))) {
		candidate = `${stem}-${n}${ext}`;
		n++;
	}
	usedNames.add(candidate.toLowerCase());
	return { fileName: candidate, dest: join(outDir, candidate) };
}

function safeFileName(raw: string, fallback: string): string {
	const base = basename(raw || fallback);
	let clean = "";
	for (let i = 0; i < base.length; i++) {
		const code = base.charCodeAt(i);
		const ch = base[i];
		clean += code < 32 || ch === "/" || ch === "\\" ? "_" : ch;
	}
	return clean && clean !== "." && clean !== ".." ? clean : fallback;
}

const MAX_UPLOAD_BYTES = 104_857_600;

async function uploadLocalFile(
	client: ElnoraApiClient,
	localPath: string,
	opts: { folderId?: string; taskId?: string },
): Promise<UploadedArtifact> {
	const fileName = basename(localPath);
	if (isHazardFilename(fileName)) {
		throw new ValidationError(`File '${fileName}' has blocked hazard extension '${extractExtension(fileName)}'.`);
	}
	const bytes = readBoundedFileSync(localPath, MAX_UPLOAD_BYTES, {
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
		localPath,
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

			const trace: Record<string, unknown> = {
				cliVersion: VERSION,
				startedAt,
				status: "failed",
				exitCode: 1,
				uploadedFiles: [] as UploadedArtifact[],
				downloadedOutputs: [] as DownloadedArtifact[],
			};

			const flushTrace = () => {
				if (!opts.traceOut) return;
				trace.endedAt = new Date().toISOString();
				trace.durationMs = Date.now() - startMs;
				try {
					writeFileSync(opts.traceOut as string, JSON.stringify(scrubData(trace), null, 2), "utf-8");
				} catch (err) {
					process.stderr.write(`Warning: failed to write trace file: ${sanitizeErrorMessage(err)}\n`);
				}
			};

			try {
				// 1. Resolve prompt text
				let prompt = "";
				if (opts.promptFile) {
					const pfPath = opts.promptFile as string;
					prompt = readBoundedFileSync(pfPath, MAX_PROMPT_CHARS * 4, {
						allowEmpty: true,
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

				// 2. Create or reuse task
				let taskId = opts.task as string | undefined;
				if (!taskId) {
					const title = (opts.title as string | undefined) ?? prompt.replace(/\s+/g, " ").slice(0, 80);
					const created = await client.post<{ id: string }>("tasks", { title });
					taskId = created.id;
				}
				trace.taskId = taskId;

				// 3. Upload any --attach / --workdir inputs
				const attachPaths: string[] = [...((opts.attach as string[]) ?? [])];
				if (opts.workdir) {
					attachPaths.push(...collectFilesFromDir(opts.workdir as string));
				}
				const uploaded: UploadedArtifact[] = [];
				for (const p of attachPaths) {
					uploaded.push(await uploadLocalFile(client, p, { folderId: opts.folder as string | undefined, taskId }));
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
				if (opts.stream !== false && !jsonMode) {
					const renderer = new StreamRenderer({ quiet });
					let streamError: string | undefined;
					let sawTerminal = false;
					try {
						for await (const ev of streamTask(taskId, apiKey, { timeoutMs, apiBaseUrl: client.baseUrl })) {
							if (ev.type === "token") finalText += ev.content;
							if (ev.type === "completed" || ev.type === "done" || ev.type === "awaiting_input") {
								sawTerminal = true;
							}
							if (ev.type === "error") streamError = ev.content;
							if (ev.type === "timeout") {
								throw new ElnoraError(`Run timed out after ${timeoutSec}s`, { code: "RESPONSE_TIMEOUT" });
							}
							renderer.renderEvent(ev);
						}
					} finally {
						renderer.stopSpinner();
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
						if (typeof polled?.content === "string" && polled.content.length > finalText.length) {
							const suffix = finalText ? polled.content.slice(finalText.length) : polled.content;
							finalText = polled.content;
							if (suffix) process.stdout.write(`${suffix}\n`);
						}
					}
				} else {
					const polled = (await pollForResponse(client, taskId, afterSeq, { timeoutMs })) as Record<string, unknown>;
					finalMessage = polled;
					finalText = typeof polled?.content === "string" ? polled.content : "";
					if (!jsonMode && finalText) {
						process.stdout.write(`${finalText}\n`);
					}
				}

				trace.finalMessage = finalMessage ?? { content: finalText };

				// 6. Collect benchmark provenance (best-effort so missing optional endpoints never break run)
				const [whoami, taskDetail, modelCalls, usage, workRecord, attachments] = await Promise.all([
					client.get<Record<string, unknown>>("auth_whoami").catch(() => null),
					client
						.get<Record<string, unknown>>("task", {
							pathParams: { id: taskId },
							queryParams: { includeMessages: false },
						})
						.catch(() => null),
					client
						.get<Record<string, unknown>>("task_model_calls", {
							pathParams: { id: taskId },
							queryParams: { used: true, limit: 100 },
						})
						.catch(() => null),
					client.get("task_usage", { pathParams: { id: taskId } }).catch(() => null),
					client.get("task_work_record", { pathParams: { id: taskId } }).catch(() => null),
					client.get("task_attachments", { pathParams: { id: taskId } }).catch(() => null),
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
				trace.modelCalls = modelCalls;
				trace.servedModels =
					modelCalls && typeof modelCalls === "object" && "used" in modelCalls ? modelCalls.used : null;
				trace.usage = usage;
				trace.workRecord = workRecord;

				// 7. Download outputs binary-safely if --download-outputs was specified.
				// Collects BOTH agent-created workspace outputs (task.fileReferences where referenceType === "output")
				// AND non-uploaded task attachments (downloaded via task_attachment_content).
				const downloaded: DownloadedArtifact[] = [];
				if (opts.downloadOutputs) {
					const outDir = resolve(opts.downloadOutputs as string);
					mkdirSync(outDir, { recursive: true });
					const uploadedIds = new Set(uploaded.map((u) => u.fileId));
					const seenIds = new Set<string>();
					const usedNames = new Set<string>();

					const fileRefs = Array.isArray(taskDetail?.fileReferences)
						? (taskDetail.fileReferences as Record<string, unknown>[])
						: [];
					for (const ref of fileRefs) {
						const refType = String(ref.referenceType ?? "").toLowerCase();
						if (refType && refType !== "output") continue;
						const fid = String(ref.fileId ?? ref.id ?? "");
						if (!fid || uploadedIds.has(fid) || seenIds.has(fid)) continue;
						seenIds.add(fid);
						const rawName = String(ref.fileName ?? ref.name ?? `${fid}.bin`);
						const cleanName = safeFileName(rawName, `${fid}.bin`);
						try {
							const { bytes, contentType } = await client.getBytes("file_download", { pathParams: { id: fid } });
							const { fileName, dest } = uniqueDestPath(outDir, cleanName, usedNames);
							writeFileSync(dest, bytes, { flag: "wx" });
							downloaded.push({
								fileId: fid,
								fileName,
								localPath: dest,
								sizeBytes: bytes.byteLength,
								sha256: createHash("sha256").update(bytes).digest("hex"),
								contentType,
							});
						} catch {
							/* skip workspace references that are not downloadable */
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
						const rawName = String(rec.filename ?? rec.fileName ?? rec.name ?? `${aid}.bin`);
						const cleanName = safeFileName(rawName, `${aid}.bin`);
						try {
							const contentMeta = await client.get<{ downloadUrl?: string }>("task_attachment_content", {
								pathParams: { id: taskId, aid },
							});
							let bytes: Buffer;
							let contentType = String(rec.contentType ?? "application/octet-stream");
							if (contentMeta && typeof contentMeta === "object" && typeof contentMeta.downloadUrl === "string") {
								const dl = await client.getPresignedBytes(contentMeta.downloadUrl);
								bytes = dl.bytes;
								contentType = dl.contentType || contentType;
							} else if (linkedFileId) {
								const res = await client.getBytes("file_download", { pathParams: { id: linkedFileId } });
								bytes = res.bytes;
								contentType = res.contentType;
							} else {
								continue;
							}
							const { fileName, dest } = uniqueDestPath(outDir, cleanName, usedNames);
							writeFileSync(dest, bytes, { flag: "wx" });
							downloaded.push({
								fileId: linkedFileId || aid,
								fileName,
								localPath: dest,
								sizeBytes: bytes.byteLength,
								sha256: createHash("sha256").update(bytes).digest("hex"),
								contentType,
							});
						} catch {
							/* skip attachments that aren't downloadable */
						}
					}
				}
				trace.downloadedOutputs = downloaded;
				trace.status = "completed";
				trace.exitCode = 0;
				flushTrace();

				if (jsonMode) {
					console.log(
						JSON.stringify(
							{
								taskId,
								status: "completed",
								content: finalText,
								uploadedFiles: uploaded,
								downloadedOutputs: downloaded,
								usage,
							},
							null,
							parentOpts.compact ? 0 : 2,
						),
					);
				}
			} catch (err) {
				const error = err instanceof Error ? err : new Error(String(err));
				const code = error instanceof ElnoraError && error.code === "RESPONSE_TIMEOUT" ? 124 : getExitCode(error);
				trace.status = code === 124 ? "timeout" : "failed";
				trace.exitCode = code;
				trace.error = formatErrorPayload(error);
				flushTrace();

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
