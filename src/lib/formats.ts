/** What the platform's format catalog says about a file name. */

import {
	BINARY_CONTENT_TYPES,
	BINARY_EXTENSIONS,
	COMPOUND_EXTENSIONS,
	FORMAT_CONTENT_TYPES,
	HAZARD_EXTENSIONS,
} from "./formats.generated.js";

export { FORMAT_CATALOG_COUNT, MAX_UPLOAD_BYTES } from "./formats.generated.js";

function baseName(fileName: string): string {
	const trimmed = fileName.trim();
	const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

/** Extract canonical lowercase extension, matching compound extensions longest-first. */
export function extensionOf(fileName: string | null | undefined): string {
	if (!fileName) return "";
	const lower = baseName(fileName).toLowerCase();
	if (!lower || lower === "." || lower === "..") return "";
	for (const compound of COMPOUND_EXTENSIONS) {
		if (lower.endsWith(compound)) return compound;
	}
	const dot = lower.lastIndexOf(".");
	return dot > 0 ? lower.slice(dot) : "";
}

/** Reject blocked file extensions (including trailing dot/space stripping). */
export function isRejectedFormat(fileName: string | null | undefined): { rejected: boolean; reason?: string } {
	const name = fileName ? baseName(fileName) : "";
	if (!name || name === "." || name === "..") {
		return { rejected: true, reason: "A file must have a name." };
	}
	const probe = name.replace(/[. \t]+$/g, "");
	const ext = extensionOf(probe || name);
	if (ext && HAZARD_EXTENSIONS.has(ext)) {
		return {
			rejected: true,
			reason: `'${ext}' files are not accepted. Executable, macro-enabled and script formats are refused.`,
		};
	}
	return { rejected: false };
}

/** Canonical MIME type for a filename; falls back to application/octet-stream (default-accept). */
export function contentTypeFor(fileName: string | null | undefined): string {
	const ext = extensionOf(fileName);
	if (!ext) return "application/octet-stream";
	return FORMAT_CONTENT_TYPES[ext] ?? "application/octet-stream";
}

function normaliseMime(contentType: string | null | undefined): string | null {
	if (!contentType) return null;
	const semi = contentType.indexOf(";");
	const mime = (semi < 0 ? contentType : contentType.slice(0, semi)).trim().toLowerCase();
	return mime.length > 0 ? mime : null;
}

/** True when a text body must not be written to this file (checked in `__tests__/lib/formats.test.ts`). */
export function isBinaryFile(
	fileName: string | null | undefined,
	contentType?: string | null,
	storedExtension?: string | null,
): boolean {
	const ext = extensionOf(fileName);
	const stored = (storedExtension ?? "").toLowerCase();
	if ((ext && BINARY_EXTENSIONS.has(ext)) || (stored && BINARY_EXTENSIONS.has(stored))) {
		return true;
	}
	if ((ext && ext in FORMAT_CONTENT_TYPES) || (stored && stored in FORMAT_CONTENT_TYPES)) {
		return false;
	}
	const mime = normaliseMime(contentType);
	if (!mime || mime === "application/octet-stream") return false;
	if (BINARY_CONTENT_TYPES.has(mime)) return true;
	const slash = mime.indexOf("/");
	const top = slash < 0 ? mime : mime.slice(0, slash);
	if (top === "audio" || top === "video") return true;
	return top === "image" && !mime.endsWith("+xml");
}

export const isHazardFilename = (fileName: string | null | undefined): boolean => isRejectedFormat(fileName).rejected;
