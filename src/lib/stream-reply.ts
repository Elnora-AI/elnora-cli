/**
 * Show a live reply and return the saved one — shared by `elnora run`, tasks create, and tasks send.
 *
 * The stream is for the eyes. The saved reply decides the text and the outcome: the platform adds
 * notices after the last token, and some flags (no answer, for example) are only there.
 */

import type { ElnoraApiClient } from "./client.js";
import { ElnoraError } from "./errors.js";
import { pollForResponse, timeoutError } from "./poll.js";
import { awaitsHelpers, outcomeOf, type RunOutcome } from "./run-outcome.js";
import { outcomeOfEvent, type StreamEvent, streamTask } from "./stream.js";
import { StreamRenderer } from "./stream-renderer.js";

/** The platform saves the reply before it ends the stream, so a longer wait would not find it either. */
const SAVED_REPLY_WAIT_MS = 30_000;

export interface StreamReplyOptions {
	taskId: string;
	/** Sequence of the message that was sent; the reply is newer. */
	afterSequence: number;
	apiKey: string;
	timeoutMs: number;
	quiet?: boolean;
	signal?: AbortSignal;
}

export async function streamReply(
	client: ElnoraApiClient,
	{ taskId, afterSequence, apiKey, timeoutMs, quiet, signal }: StreamReplyOptions,
): Promise<{ message: Record<string, unknown>; outcome: RunOutcome }> {
	const start = Date.now();
	const renderer = new StreamRenderer({ quiet });
	try {
		let last: StreamEvent | undefined;
		for await (const event of streamTask(taskId, apiKey, { timeoutMs, apiBaseUrl: client.baseUrl, signal })) {
			renderer.renderEvent(event);
			last = event;
		}
		if (signal?.aborted) throw new ElnoraError("Streaming aborted by caller", { code: "ABORTED" });
		if (last?.type === "timeout") throw timeoutError(taskId, Date.now() - start);

		const ended = outcomeOfEvent(last, taskId);
		const remainingMs = timeoutMs - (Date.now() - start);
		let saved: Record<string, unknown> | undefined;
		if (ended && !awaitsHelpers(ended)) {
			try {
				saved = await readSaved({ timeoutMs: remainingMs, firstReplyMs: SAVED_REPLY_WAIT_MS });
			} catch (err) {
				// Helpers that outlast the limit are a timeout. A failed read leaves what the stream told.
				if (err instanceof ElnoraError && (err.code === "RESPONSE_TIMEOUT" || err.code === "ABORTED")) throw err;
			}
		} else {
			if (ended) {
				renderer.renderEvent({ type: "progress", content: `Waiting for ${ended.backgroundJobs} background helper(s)` });
			} else {
				process.stderr.write("Live output stopped. Waiting for the saved reply.\n");
			}
			saved = await readSaved({ timeoutMs: remainingMs });
		}

		renderer.finish(typeof saved?.content === "string" ? saved.content : undefined);
		const message = saved ?? { content: renderer.text };
		return { message, outcome: saved || !ended ? outcomeOf(message, taskId) : ended };
	} finally {
		renderer.stopSpinner();
	}

	async function readSaved(options: { timeoutMs: number; firstReplyMs?: number }) {
		return (await pollForResponse(client, taskId, afterSequence, { ...options, signal })) as
			| Record<string, unknown>
			| undefined;
	}
}
