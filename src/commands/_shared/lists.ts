import { ValidationError } from "../../lib/errors.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** File ids from a comma-separated flag or an MCP array. */
export function parseFileRefs(fileRefs: string | string[] | undefined): string[] | undefined {
	if (!fileRefs) return undefined;
	const raw = Array.isArray(fileRefs) ? fileRefs : fileRefs.split(",");
	const uuids = raw.map((s) => s.trim()).filter(Boolean);
	const bad = uuids.find((s) => !UUID_RE.test(s));
	if (bad) throw new ValidationError(`Invalid file id in --file-refs: '${bad}'.`);
	return uuids.length > 0 ? uuids : undefined;
}

/** Tags from a comma-separated flag or an MCP array. An empty list clears them. */
export function parseTags(tags: string | string[] | undefined): string[] | undefined {
	if (tags === undefined) return undefined;
	return (Array.isArray(tags) ? tags : tags.split(",")).map((t) => t.trim()).filter(Boolean);
}
