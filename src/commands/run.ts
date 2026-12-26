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
	NotFoundError,
	scrubData,
	ValidationError,
} from "../lib/errors.js";
import { extractExtension, guessMimeType, isHazardFilename } from "../lib/formats.generated.js";
import { readBoundedFileSync } from "../lib/fs-safe.js";
import { pollForResponse } from "../lib/poll.js";
import { resolveApiKey } from "../lib/profiles.js";
import { exitCodeOf, outcomeOf, type RunOutcome, reportOutcome, TIMEOUT_EXIT_CODE } from "../lib/run-outcome.js";
import { readStdin } from "../lib/stdin.js";
import { streamReply } from "../lib/stream-reply.js";
import { stripControlChars } from "../lib/tty.js";

const MAX_PROMPT_CHARS = 100_000;
const MAX_TITLE_CHARS = 100;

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

interface FailedDownload {
	/** Empty when a whole list could not be read. */
	fileId: string;
	fileName: string;
	error: string;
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

function sha256(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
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

			const trace: Record<string, unknown> = {
				cliVersion: VERSION,
				startedAt,
				status: "failed",
				exitCode: 1,
				uploadedFiles: [] as UploadedArtifact[],
				downloadedOutputs: [] as DownloadedArtifact[],
				failedDownloads: [] as FailedDownload[],
			};

			const flushTrace = () => {
				if (!opts.traceOut) return;
				trace.endedAt = new Date().toISOString();
				trace.durationMs = Date.now() - startMs;
				try {
					writeFileSync(opts.traceOut as string, JSON.stringify(scrubData(trace), null, 2), "utf-8");
				} catch (err) {
					process.stderr.write(
						`Warning: failed to write trace file: ${err instanceof Error ? err.message : String(err)}\n`,
					);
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

				const givenTitle = opts.title as string | undefined;
				if (givenTitle && givenTitle.length > MAX_TITLE_CHARS) {
					throw new ValidationError(`--title exceeds ${MAX_TITLE_CHARS} characters (got ${givenTitle.length}).`);
				}

				const timeoutSec = Number.parseInt(String(opts.timeout ?? "1800"), 10);
				if (!Number.isFinite(timeoutSec) || timeoutSec < 10 || timeoutSec > 86_400) {
					throw new ValidationError("--timeout must be between 10 and 86400 seconds.");
				}
				const timeoutMs = timeoutSec * 1000;

				const apiKey = resolveApiKey(profileName);
				const client = new ElnoraApiClient(apiKey);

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

				// 3. Upload any --attach / --workdir inputs
				const attachPaths: string[] = [...((opts.attach as string[]) ?? [])];
				if (opts.workdir) {
					attachPaths.push(...collectFilesFromDir(opts.workdir as string));
				}
				const uploaded: UploadedArtifact[] = [];
				for (const p of attachPaths) {
					// No task id here: the platform would file the upload as an output of the task. The message below
					// names the files in referencedFileIds, which links them as inputs.
					uploaded.push(await uploadLocalFile(client, p, { folderId: opts.folder as string | undefined }));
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

				// 5. Stream or poll; the saved reply decides the text and the outcome
				let finalMessage: Record<string, unknown>;
				let outcome: RunOutcome;
				if (opts.stream !== false && !jsonMode) {
					({ message: finalMessage, outcome } = await streamReply(client, {
						taskId,
						afterSequence: afterSeq,
						apiKey,
						timeoutMs,
						quiet,
					}));
				} else {
					finalMessage = (await pollForResponse(client, taskId, afterSeq, { timeoutMs })) as Record<string, unknown>;
					outcome = outcomeOf(finalMessage, taskId);
					if (!jsonMode && finalMessage.content) {
						process.stdout.write(`${stripControlChars(String(finalMessage.content), true)}\n`);
					}
				}
				reportOutcome(outcome);

				trace.finalMessage = finalMessage;

				// 6. Collect benchmark provenance (best-effort so missing optional endpoints never break run)
				const failedDownloads: FailedDownload[] = [];
				let outputsMissing = false;
				const failDownload = (fileId: string, fileName: string, err: unknown, mayBeGone = false) => {
					const { error } = formatErrorPayload(err instanceof Error ? err : new Error(String(err)));
					failedDownloads.push({ fileId, fileName, error });
					process.stderr.write(`Download failed: ${stripControlChars(`${fileName}: ${error}`)}\n`);
					// A file of an earlier run may have been deleted on purpose.
					if (!(mayBeGone && err instanceof NotFoundError)) outputsMissing = true;
				};
				const unknownList = (list: string) => (err: unknown) => {
					if (opts.downloadOutputs) failDownload("", `(${list} of the task)`, err);
					return null;
				};
				const [whoami, taskDetail, modelCalls, usage, workRecord, attachments] = await Promise.all([
					earlyWhoami ?? readWhoami(),
					client
						.get<Record<string, unknown>>("task", {
							pathParams: { id: taskId },
							queryParams: { includeMessages: false },
						})
						.catch(unknownList("file list")),
					client
						.get<Record<string, unknown>>("task_model_calls", {
							pathParams: { id: taskId },
							queryParams: { used: true, limit: 100 },
						})
						.catch(() => null),
					client.get("task_usage", { pathParams: { id: taskId } }).catch(() => null),
					client.get("task_work_record", { pathParams: { id: taskId } }).catch(() => null),
					client.get("task_attachments", { pathParams: { id: taskId } }).catch(unknownList("attachment list")),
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
				// Collects the files uploaded by this run that the agent changed, the agent-created workspace outputs
				// (task.fileReferences where referenceType === "output"), and the task attachments
				// (downloaded via task_attachment_content).
				const downloaded: DownloadedArtifact[] = [];
				if (opts.downloadOutputs) {
					const outDir = resolve(opts.downloadOutputs as string);
					mkdirSync(outDir, { recursive: true });
					const seenIds = new Set<string>();
					const usedNames = new Set<string>();
					const continuesTask = Boolean(opts.task);

					const save = (fileId: string, name: string, bytes: Buffer, contentType: string) => {
						const { fileName, dest } = uniqueDestPath(outDir, name, usedNames);
						writeFileSync(dest, bytes, { flag: "wx" });
						downloaded.push({
							fileId,
							fileName,
							localPath: dest,
							sizeBytes: bytes.byteLength,
							sha256: sha256(bytes),
							contentType,
						});
					};

					// First, because the list below calls an edited input an input and would skip it.
					for (const input of uploaded) {
						seenIds.add(input.fileId);
						try {
							const { bytes, contentType } = await client.getBytes("file_download", {
								pathParams: { id: input.fileId },
							});
							if (sha256(bytes) !== input.sha256) save(input.fileId, input.fileName, bytes, contentType);
						} catch (err) {
							failDownload(input.fileId, input.fileName, err);
						}
					}

					const fileRefs = Array.isArray(taskDetail?.fileReferences)
						? (taskDetail.fileReferences as Record<string, unknown>[])
						: [];
					for (const ref of fileRefs) {
						const refType = String(ref.referenceType ?? "").toLowerCase();
						if (refType && refType !== "output") continue;
						const fid = String(ref.fileId ?? ref.id ?? "");
						if (!fid || seenIds.has(fid)) continue;
						seenIds.add(fid);
						const rawName = String(ref.fileName ?? ref.name ?? `${fid}.bin`);
						const cleanName = safeFileName(rawName, `${fid}.bin`);
						try {
							const { bytes, contentType } = await client.getBytes("file_download", { pathParams: { id: fid } });
							save(fid, cleanName, bytes, contentType);
						} catch (err) {
							failDownload(fid, cleanName, err, continuesTask);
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
						if (!aid || (linkedFileId && seenIds.has(linkedFileId))) continue;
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
								throw new ElnoraError("The platform gave no download link.");
							}
							save(linkedFileId || aid, cleanName, bytes, contentType);
						} catch (err) {
							failDownload(linkedFileId || aid, cleanName, err, continuesTask);
						}
					}
				}
				const exitCode = exitCodeOf(outcome) || (outputsMissing ? 1 : 0);
				const result = { status: outcome.status, partial: outcome.partial, stopReason: outcome.stopReason };
				trace.downloadedOutputs = downloaded;
				trace.failedDownloads = failedDownloads;
				Object.assign(trace, result, { exitCode });
				flushTrace();
				if (exitCode !== 0) process.exitCode = exitCode;

				if (jsonMode) {
					console.log(
						JSON.stringify(
							{
								taskId,
								...result,
								content: finalMessage.content ?? "",
								uploadedFiles: uploaded,
								downloadedOutputs: downloaded,
								failedDownloads,
								usage,
							},
							null,
							parentOpts.compact ? 0 : 2,
						),
					);
				}
			} catch (err) {
				const error = err instanceof Error ? err : new Error(String(err));
				const code =
					error instanceof ElnoraError && error.code === "RESPONSE_TIMEOUT" ? TIMEOUT_EXIT_CODE : getExitCode(error);
				trace.status = code === TIMEOUT_EXIT_CODE ? "timeout" : "failed";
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
