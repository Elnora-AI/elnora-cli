/**
 * Headless single-command runner for CI, automation, and benchmarks.
 *
 * Examples:
 *   elnora run "Analyze sample.csv and produce summary.pdf" --attach ./sample.csv --download-outputs ./out --trace-out ./trace.json
 *   cat prompt.md | elnora run - --workdir ./inputs --timeout 1800 --json
 */

import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, lstatSync } from "node:fs";
import { basename, dirname } from "node:path";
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
import { contentTypeFor, extensionOf, isHazardFilename, MAX_UPLOAD_BYTES } from "../lib/formats.js";
import {
	assertNoSymlinkSegments,
	isErrnoCode,
	readBoundedFileSync,
	writeFileAtomicNoFollowSync,
} from "../lib/fs-safe.js";
import { finishAfterClosedPipe } from "../lib/pipe.js";
import { pollForResponse, repliesAfter } from "../lib/poll.js";
import { resolveApiKey } from "../lib/profiles.js";
import { exitCodeOf, outcomeOf, type RunOutcome, withTaskStatus } from "../lib/run-outcome.js";
import { readStdin } from "../lib/stdin.js";
import { resolveStreamAiServerUrl } from "../lib/stream.js";
import { streamReply } from "../lib/stream-reply.js";
import {
	type DownloadedArtifact,
	downloadTaskOutputs,
	type FailedDownload,
	type UploadedArtifact,
	validateOutputDirUpfront,
} from "../lib/task-outputs.js";
import { stripControlChars } from "../lib/tty.js";
import { collectFilesFromDir, isSensitiveWorkdirFile, type SkipReason, uploadNames } from "../lib/workdir-files.js";
import { mayHaveArrived } from "./_shared/lost-send.js";
import { sendUpload } from "./_shared/upload.js";

const MAX_PROMPT_CHARS = 100_000;
const MAX_TITLE_CHARS = 100;
export const MAX_MODEL_CALL_PAGES = 20;

export interface CollectedModelCalls {
	items: Record<string, unknown>[];
	used: unknown;
	servedModels: string[];
	hasMore: boolean;
	pagesFetched: number;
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
		throw new ValidationError(`File '${fileName}' has blocked hazard extension '${extensionOf(fileName)}'.`);
	}
	const bytes = readBoundedFileSync(safePath, MAX_UPLOAD_BYTES, {
		rejectSymlinks: true,
		rejectHardlinks: true,
		label: "--attach",
		emptyMessage: `Cannot attach empty 0-byte file '${fileName}'.`,
		tooLargeMessage: (size) => `File '${fileName}' exceeds the 100 MB upload limit (${size} bytes).`,
	});
	const { fileId, versionId } = await sendUpload(client, {
		fileName: opts.uploadName ?? fileName,
		bytes,
		contentType: contentTypeFor(fileName),
		folderId: opts.folderId,
	});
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
		sha256: createHash("sha256").update(bytes).digest("hex"),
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
