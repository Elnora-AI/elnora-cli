/**
 * Poll for agent response — shared by tasks send, tasks create, and headless `elnora run`.
 *
 * Checks assistant message terminal metadata.status and task.isRunning
 * instead of returning an incomplete streaming draft or aborting early at 120s.
 */

import { ElnoraError } from "./errors.js";

const TERMINAL_MESSAGE_STATUSES = new Set(["completed", "done", "error", "failed", "awaiting_input", "cancelled"]);

export interface PollOptions {
	timeoutMs?: number;
	intervalMs?: number;
	signal?: AbortSignal;
}

function getMessageStatus(msg: Record<string, unknown>): string | undefined {
	const meta = msg.metadata;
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
	if (typeof msg.status === "string") return msg.status.toLowerCase();
	return undefined;
}

export async function pollForResponse(
	client: {
		get: <T = unknown>(
			endpoint: string,
			opts?: {
				pathParams?: Record<string, string>;
				queryParams?: Record<string, string | number | boolean | undefined>;
			},
		) => Promise<T>;
	},
	taskId: string,
	afterSequence = 0,
	timeoutOrOptions: number | PollOptions = 1_800_000,
): Promise<unknown> {
	const opts: PollOptions = typeof timeoutOrOptions === "number" ? { timeoutMs: timeoutOrOptions } : timeoutOrOptions;
	const timeoutMs = opts.timeoutMs ?? 1_800_000; // 30 minutes default for deep research runs
	const intervalMs = opts.intervalMs ?? 2_000;
	const deadline = Date.now() + timeoutMs;

	while (Date.now() < deadline) {
		if (opts.signal?.aborted) {
			throw new ElnoraError("Polling aborted by caller", { code: "ABORTED" });
		}

		// Inspect task running state when available (best-effort — never fail polling if task GET lacks permission).
		let isRunning: boolean | undefined;
		try {
			const task = await client.get<Record<string, unknown>>("task", {
				pathParams: { id: taskId },
				queryParams: { includeMessages: false },
			});
			if (task && typeof task.isRunning === "boolean") {
				isRunning = task.isRunning;
			}
		} catch {
			/* fall back to message inspection */
		}

		const messages = await client.get("task_messages", {
			pathParams: { id: taskId },
			queryParams: { limit: 20 },
		});

		const items = Array.isArray(messages)
			? messages
			: (((messages as Record<string, unknown>)?.items as unknown[]) ?? []);

		if (Array.isArray(items)) {
			// Find the latest assistant message after afterSequence.
			const assistants = items
				.filter((m): m is Record<string, unknown> => {
					if (!m || typeof m !== "object") return false;
					const msg = m as Record<string, unknown>;
					const seq = (msg.sequence as number) ?? (msg.sequenceNumber as number) ?? 0;
					return (msg.role === "assistant" || msg.role === "Assistant") && seq > afterSequence;
				})
				.sort((a, b) => {
					const sa = (a.sequence as number) ?? (a.sequenceNumber as number) ?? 0;
					const sb = (b.sequence as number) ?? (b.sequenceNumber as number) ?? 0;
					return sb - sa;
				});

			const latest = assistants[0];
			if (latest) {
				const status = getMessageStatus(latest);
				// Terminal when: metadata.status is explicitly terminal, OR task is explicitly not running,
				// OR no status field exists and content is non-empty (backwards compat with minimal mocks/APIs).
				const content = typeof latest.content === "string" ? latest.content : "";
				if (
					(status && TERMINAL_MESSAGE_STATUSES.has(status)) ||
					isRunning === false ||
					(status === undefined && isRunning === undefined && content.length > 0)
				) {
					return latest;
				}
			}
		}

		await new Promise<void>((resolve) => {
			if (opts.signal?.aborted) {
				resolve();
				return;
			}
			const onAbort = () => {
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(() => {
				opts.signal?.removeEventListener("abort", onAbort);
				resolve();
			}, intervalMs);
			opts.signal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	const secs = Math.round(timeoutMs / 1000);
	throw new ElnoraError(`Timed out waiting for agent response (${secs}s)`, {
		code: "RESPONSE_TIMEOUT",
		suggestion: `The agent may still be processing. Check with: elnora tasks messages ${taskId}`,
	});
}
