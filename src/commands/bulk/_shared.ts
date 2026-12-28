import { z } from "zod";
import { getExitCode, ValidationError } from "../../lib/errors.js";
import type { OutputFormat } from "../../lib/output.js";

/** Maximum items per bulk invocation (matches elnora-mcp-server; bounds rate-limit fan-out). */
export const MAX_BULK_ITEMS = 50;

export const bulkConcurrencyInput = z.number().int().min(1).max(10).default(5).describe("Parallel workers (1-10)");

export const bulkDryRunInput = z
	.boolean()
	.default(false)
	.describe("Validate and report what would happen without calling the API");

export const bulkIdsInput = z.string().min(1).describe("Comma-separated UUIDs");

export interface BulkItemResult extends Record<string, unknown> {
	item: string;
	success: boolean;
	error?: string;
	/** The code the command would exit with for this error alone. */
	exitCode?: number;
}

export interface BulkSummary {
	action: string;
	total: number;
	succeededCount: number;
	failedCount: number;
	dryRun: boolean;
	results: BulkItemResult[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
	return UUID_RE.test(value);
}

export function parseCsvValues(value: string, flagName: string, maxItems = MAX_BULK_ITEMS): string[] {
	const values = value
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);
	if (values.length === 0) {
		throw new ValidationError(`No values were provided in --${flagName}.`);
	}
	if (values.length > maxItems) {
		throw new ValidationError(`--${flagName} accepts at most ${maxItems} items per call (got ${values.length}).`);
	}
	return values;
}

export function parseCsvIds(value: string, flagName = "ids", maxItems = MAX_BULK_ITEMS): string[] {
	const ids = parseCsvValues(value, flagName, maxItems);
	for (const id of ids) {
		if (!isUuid(id)) {
			throw new ValidationError(`Invalid UUID in --${flagName}: '${id}'.`);
		}
	}
	return ids;
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

interface RunBulkOptions<T> {
	action: string;
	items: T[];
	concurrency: number;
	dryRun: boolean;
	maxItems?: number;
	itemLabel?: (item: T) => string;
	plan?: (item: T) => Record<string, unknown> | undefined;
	operation: (item: T) => Promise<Record<string, unknown> | undefined>;
}

/**
 * Run one bounded worker pool, preserving input order and converting per-item
 * failures into a partial-failure summary instead of failing the whole batch.
 */
export async function runBulk<T>(options: RunBulkOptions<T>): Promise<BulkSummary> {
	const limit = options.maxItems ?? MAX_BULK_ITEMS;
	if (options.items.length > limit) {
		throw new ValidationError(
			`Bulk ${options.action} accepts at most ${limit} items per call (got ${options.items.length}).`,
		);
	}
	const results = new Array<BulkItemResult>(options.items.length);
	let next = 0;

	const worker = async () => {
		while (true) {
			const index = next++;
			if (index >= options.items.length) return;
			const item = options.items[index];
			const label = options.itemLabel?.(item) ?? String(item);
			try {
				const details = options.dryRun ? options.plan?.(item) : await options.operation(item);
				results[index] = { item: label, success: true, ...(options.dryRun ? { dryRun: true } : {}), ...details };
			} catch (error) {
				results[index] = {
					item: label,
					success: false,
					...(options.dryRun ? { dryRun: true } : {}),
					error: errorMessage(error),
					exitCode: getExitCode(error as Error),
				};
			}
		}
	};

	await Promise.all(Array.from({ length: Math.min(options.concurrency, options.items.length) }, worker));
	const succeededCount = results.filter((result) => result.success).length;
	return {
		action: options.action,
		total: results.length,
		succeededCount,
		failedCount: results.length - succeededCount,
		dryRun: options.dryRun,
		results,
	};
}

export function formatBulkOutput(output: unknown, format: OutputFormat): string {
	const summary = output as BulkSummary;
	if (format === "compact") {
		const suffix = summary.failedCount > 0 ? `, ${summary.failedCount} failed` : "";
		return `${summary.action}: ${summary.succeededCount}/${summary.total} succeeded${summary.dryRun ? " (dry run)" : ""}${suffix}`;
	}
	return JSON.stringify(output, null, 2);
}
