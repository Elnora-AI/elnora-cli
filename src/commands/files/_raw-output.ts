import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { z } from "zod";
import type { CommandContext } from "../../core/command.js";
import type { BinaryResponse } from "../../lib/client.js";
import { ElnoraError, ValidationError } from "../../lib/errors.js";
import { isBinaryFilename } from "../../lib/formats.generated.js";
import { isTTY, stripControlChars } from "../../lib/tty.js";

const MAX_INLINE_MCP_BYTES = 2 * 1024 * 1024;

export const outputFileInput = z.string().optional().describe("Local path to save downloaded bytes (binary-safe)");

type FileBytes = Pick<BinaryResponse, "bytes" | "contentType" | "exceededLimit" | "sizeBytes">;

/** An MCP answer carries the file inline, so it has a size cap. The command line has none. */
export function inlineLimit(ctx: CommandContext): number | undefined {
	return ctx.mode === "mcp" ? MAX_INLINE_MCP_BYTES : undefined;
}

/** The content routes answer with a short-lived signed link. Follow it here and never show it. */
export async function fetchLinkedFile(ctx: CommandContext, answer: unknown): Promise<FileBytes> {
	if (typeof answer === "string") return { bytes: Buffer.from(answer, "utf8"), contentType: "text/plain" };
	const link = (answer as { downloadUrl?: unknown } | undefined)?.downloadUrl;
	if (typeof link !== "string") throw new ElnoraError("The platform gave no download link.");
	return ctx.client.getPresignedBytes(link, { maxBytes: inlineLimit(ctx) });
}

function isTextFile({ bytes, contentType }: FileBytes, fileName: string | undefined): boolean {
	if (bytes.subarray(0, 8192).includes(0) || !isUtf8(bytes)) return false;
	return (
		contentType.startsWith("text/") ||
		contentType.includes("json") ||
		contentType.includes("xml") ||
		contentType.includes("yaml") ||
		!isBinaryFilename(fileName, contentType)
	);
}

/** Print a file as it is. Returns null, so the adapter prints nothing more. */
export function writeRawToStdout(bytes: Buffer, { isText }: { isText: boolean }): null {
	if (!isTTY()) {
		process.stdout.write(bytes);
	} else if (isText) {
		process.stdout.write(stripControlChars(bytes.toString("utf8"), true));
	} else {
		throw new ValidationError(
			"This file is binary, so it is not printed on a terminal.",
			"Save it with --output-file <path>.",
		);
	}
	return null;
}

/**
 * Give a file back: saved to --output-file, raw on stdout, or in a JSON wrapper
 * (MCP, and whenever the user chose an output format or an encoding).
 */
export function deliverFile(
	ctx: CommandContext,
	ids: Record<string, string | undefined>,
	file: FileBytes & { fileName?: string },
	options: {
		outputFile?: string;
		encoding?: "auto" | "utf8" | "base64";
		/** The CLI command that saves this file, for the hint over the MCP cap. */
		saveCommand: string;
	},
): Record<string, unknown> | null {
	const { bytes, contentType, fileName } = file;
	const { outputFile, encoding = "auto" } = options;

	if (file.exceededLimit || bytes.byteLength > (inlineLimit(ctx) ?? Number.POSITIVE_INFINITY)) {
		return {
			...ids,
			fileName,
			contentType,
			sizeBytes: file.sizeBytes ?? bytes.byteLength,
			truncated: true,
			hint: `File exceeds 2 MB inline MCP cap; run '${options.saveCommand} --output-file <path>' via CLI.`,
		};
	}

	const sizeBytes = bytes.byteLength;
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	if (outputFile && ctx.mode === "cli") {
		writeFileSync(outputFile, bytes);
		return { ...ids, fileName, savedTo: outputFile, contentType, sizeBytes, sha256 };
	}

	const isText = isTextFile(file, fileName);
	if (ctx.mode === "cli" && !ctx.output.explicit && encoding === "auto") {
		return writeRawToStdout(bytes, { isText });
	}

	const chosen = encoding === "auto" ? (isText ? "utf8" : "base64") : encoding;
	return { ...ids, fileName, contentType, sizeBytes, sha256, encoding: chosen, content: bytes.toString(chosen) };
}
