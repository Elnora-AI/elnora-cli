import { randomBytes } from "node:crypto";
import {
	closeSync,
	constants,
	fchmodSync,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	realpathSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, parse, relative, resolve, sep } from "node:path";
import { ValidationError } from "./errors.js";

const DARWIN_ROOT_ALIASES = ["/var", "/tmp", "/etc"] as const;
const CASE_INSENSITIVE_PLATFORM = process.platform === "darwin" || process.platform === "win32";

function pathsEqual(a: string, b: string): boolean {
	return CASE_INSENSITIVE_PLATFORM ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function isErrnoCode(err: unknown, code: string): boolean {
	return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === code;
}

/**
 * On macOS, /var, /tmp, and /etc are OS-managed symlinks into /private/{var,tmp,etc}.
 * Normalize ONLY those verified root-level OS aliases so user paths under tmpdir() or /tmp
 * still pass strict symlink-segment checks without permitting user-created symlinks.
 */
export function normalizeSystemRootAlias(absPath: string): string {
	if (process.platform !== "darwin") return absPath;
	for (const prefix of DARWIN_ROOT_ALIASES) {
		if (absPath === prefix || absPath.startsWith(`${prefix}/`)) {
			try {
				if (lstatSync(prefix).isSymbolicLink() && realpathSync(prefix) === `/private${prefix}`) {
					return `/private${absPath}`;
				}
			} catch {
				/* fall through to unmodified path */
			}
		}
	}
	return absPath;
}

/**
 * Walk every path segment from root to target using lstatSync and reject any symlink
 * (including symlinked parent directories). Also cross-checks realpathSync on the parent
 * directory to guarantee containment.
 */
export function assertNoSymlinkSegments(
	targetPath: string,
	opts?: {
		allowMissingLeaf?: boolean;
		label?: string;
	},
): string {
	const label = opts?.label ?? "path";
	const resolved = normalizeSystemRootAlias(resolve(targetPath));
	const parsed = parse(resolved);
	const segments = resolved.slice(parsed.root.length).split(sep).filter(Boolean);

	let cur = parsed.root;
	for (let i = 0; i < segments.length; i++) {
		cur = join(cur, segments[i]);
		const isLeaf = i === segments.length - 1;
		let st: ReturnType<typeof lstatSync>;
		try {
			st = lstatSync(cur);
		} catch (err) {
			if (isErrnoCode(err, "ENOENT")) {
				if (isLeaf && opts?.allowMissingLeaf) {
					break;
				}
				throw new ValidationError(`${label} does not exist: '${cur}'.`);
			}
			throw err;
		}
		if (st.isSymbolicLink()) {
			throw new ValidationError(`Refusing ${label} containing symlink '${cur}'.`);
		}
		if (!isLeaf && !st.isDirectory()) {
			throw new ValidationError(`${label} parent is not a directory: '${cur}'.`);
		}
	}

	const parentDir = dirname(resolved);
	if (parentDir && parentDir !== resolved) {
		const realParent = realpathSync(parentDir);
		if (!pathsEqual(realParent, parentDir)) {
			throw new ValidationError(`Refusing ${label} with symlinked parent directory '${parentDir}'.`);
		}
	}

	return resolved;
}

/**
 * Atomically open, fstat, validate bounds, and read a local file through a single file descriptor,
 * avoiding TOCTOU file-system races between statSync(path) and readFileSync(path).
 *
 * When `rejectSymlinks` is true, rejects symlinks in both parent segments and the leaf file
 * using lstatSync/realpathSync and O_NOFOLLOW (where supported by the platform).
 */
export function readBoundedFileSync(
	filePath: string,
	maxBytes: number,
	opts?: {
		allowEmpty?: boolean;
		emptyMessage?: string;
		tooLargeMessage?: (size: number) => string;
		rejectSymlinks?: boolean;
		rejectHardlinks?: boolean;
		label?: string;
	},
): Buffer {
	const targetPath = opts?.rejectSymlinks
		? assertNoSymlinkSegments(filePath, { allowMissingLeaf: false, label: opts.label ?? "file" })
		: filePath;

	const openFlags = opts?.rejectSymlinks ? constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) : constants.O_RDONLY;

	let fd: number;
	try {
		fd = openSync(targetPath, openFlags);
	} catch (err) {
		if (opts?.rejectSymlinks && isErrnoCode(err, "ELOOP")) {
			throw new ValidationError(`Refusing to follow symlink for ${opts.label ?? "file"}: '${filePath}'.`);
		}
		throw err;
	}

	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) {
			throw new ValidationError("Path is not a regular file.");
		}
		if (opts?.rejectHardlinks && stat.nlink > 1) {
			throw new ValidationError(
				`Refusing hardlinked ${opts.label ?? "file"} (nlink=${stat.nlink} > 1): '${filePath}'.`,
			);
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

/**
 * Atomically write a file without ever following symlinks in the target or parent directories.
 * Creates a unique sibling temp file with O_CREAT | O_EXCL | O_NOFOLLOW and explicit permissions
 * (default 0o600), verifies the destination is not a symlink, and renames atomically into place.
 */
export function writeFileAtomicNoFollowSync(
	targetPath: string,
	data: string | Uint8Array,
	opts?: {
		mode?: number;
		label?: string;
	},
): string {
	const mode = opts?.mode ?? 0o600;
	const label = opts?.label ?? "output file";
	const safePath = assertNoSymlinkSegments(targetPath, { allowMissingLeaf: true, label });

	// Reject existing symlink or non-regular file at the destination.
	try {
		const existing = lstatSync(safePath);
		if (existing.isSymbolicLink()) {
			throw new ValidationError(`Refusing to overwrite symlink for ${label}: '${safePath}'.`);
		}
		if (!existing.isFile()) {
			throw new ValidationError(`${label} exists and is not a regular file: '${safePath}'.`);
		}
	} catch (err) {
		if (!isErrnoCode(err, "ENOENT")) throw err;
	}

	const parentDir = dirname(safePath);
	const realParent = realpathSync(parentDir);
	if (!pathsEqual(realParent, parentDir)) {
		throw new ValidationError(`Refusing ${label} with symlinked parent directory '${parentDir}'.`);
	}

	const tmpPath = join(realParent, `.elnora-tmp-${process.pid}-${randomBytes(8).toString("hex")}`);
	const createFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);

	let tmpCreated = false;
	try {
		const fd = openSync(tmpPath, createFlags, mode);
		tmpCreated = true;
		try {
			writeFileSync(fd, data);
			if (process.platform !== "win32") {
				fchmodSync(fd, mode);
			}
		} finally {
			closeSync(fd);
		}

		// Re-check destination immediately before atomic rename.
		try {
			const recheck = lstatSync(safePath);
			if (recheck.isSymbolicLink()) {
				throw new ValidationError(`Refusing to overwrite symlink for ${label}: '${safePath}'.`);
			}
			if (!recheck.isFile()) {
				throw new ValidationError(`${label} exists and is not a regular file: '${safePath}'.`);
			}
		} catch (err) {
			if (!isErrnoCode(err, "ENOENT")) throw err;
		}

		renameSync(tmpPath, safePath);
		tmpCreated = false;
		return safePath;
	} finally {
		if (tmpCreated) {
			try {
				unlinkSync(tmpPath);
			} catch {
				/* best-effort cleanup */
			}
		}
	}
}

/**
 * Safely prepare an output directory by walking every segment from root with lstatSync,
 * refusing any symlink or non-directory component, creating missing directories safely,
 * and returning the verified canonical realpath.
 */
export function prepareSafeOutputDirSync(dirPath: string, label = "--download-outputs"): string {
	const resolved = normalizeSystemRootAlias(resolve(dirPath));
	const parsed = parse(resolved);
	const segments = resolved.slice(parsed.root.length).split(sep).filter(Boolean);

	let cur = parsed.root;
	for (const segment of segments) {
		cur = join(cur, segment);
		try {
			const st = lstatSync(cur);
			if (st.isSymbolicLink()) {
				throw new ValidationError(`Refusing ${label} directory containing symlink '${cur}'.`);
			}
			if (!st.isDirectory()) {
				throw new ValidationError(`${label} path exists and is not a directory: '${cur}'.`);
			}
		} catch (err) {
			if (!isErrnoCode(err, "ENOENT")) throw err;
			mkdirSync(cur, { mode: 0o755 });
			const created = lstatSync(cur);
			if (created.isSymbolicLink() || !created.isDirectory()) {
				throw new ValidationError(`Refusing ${label} directory containing symlink '${cur}'.`);
			}
		}
	}

	const realDir = realpathSync(resolved);
	const rootStat = lstatSync(realDir);
	if (rootStat.isSymbolicLink() || !rootStat.isDirectory() || !pathsEqual(realDir, resolved)) {
		throw new ValidationError(`Refusing ${label} directory: canonical containment check failed for '${dirPath}'.`);
	}
	return realDir;
}

/**
 * Exclusively create and write a single file strictly contained inside a verified output root,
 * using O_CREAT | O_EXCL | O_NOFOLLOW so symlinks and traversal escapes can never occur.
 */
export function writeContainedFileExclusiveSync(
	realOutDir: string,
	fileName: string,
	data: Uint8Array,
	mode = 0o644,
): string {
	const dirCheck = realpathSync(realOutDir);
	if (!pathsEqual(dirCheck, realOutDir) || lstatSync(realOutDir).isSymbolicLink()) {
		throw new ValidationError(`Output directory containment check failed for '${realOutDir}'.`);
	}

	const dest = resolve(realOutDir, fileName);
	if (!pathsEqual(dirname(dest), realOutDir) || relative(realOutDir, dest) !== fileName) {
		throw new ValidationError(`Refusing output path escaping root directory: '${fileName}'.`);
	}

	const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
	let fd: number;
	try {
		fd = openSync(dest, flags, mode);
	} catch (err) {
		if (isErrnoCode(err, "ELOOP")) {
			throw new ValidationError(`Refusing to write output through symlink '${fileName}'.`);
		}
		throw err;
	}
	try {
		writeFileSync(fd, data);
	} finally {
		closeSync(fd);
	}
	return dest;
}
