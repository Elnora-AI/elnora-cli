import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { ValidationError } from "./errors.js";

/**
 * Atomically open, fstat, validate bounds, and read a local file through a single file descriptor,
 * avoiding TOCTOU file-system races between statSync(path) and readFileSync(path).
 */
export function readBoundedFileSync(
	filePath: string,
	maxBytes: number,
	opts?: {
		allowEmpty?: boolean;
		emptyMessage?: string;
		tooLargeMessage?: (size: number) => string;
	},
): Buffer {
	const fd = openSync(filePath, "r");
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) {
			throw new ValidationError("Path is not a regular file.");
		}
		if (!opts?.allowEmpty && stat.size === 0) {
			throw new ValidationError(opts?.emptyMessage ?? "Cannot read an empty 0-byte file.");
		}
		if (stat.size > maxBytes) {
			throw new ValidationError(
				opts?.tooLargeMessage?.(stat.size) ?? `File exceeds maximum allowed size (${stat.size} > ${maxBytes} bytes).`,
			);
		}
		return readFileSync(fd);
	} finally {
		closeSync(fd);
	}
}
