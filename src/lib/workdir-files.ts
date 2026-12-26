/** Which files of a local folder may be uploaded, and under which names. */

import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { ValidationError } from "./errors.js";
import { isHazardFilename, MAX_UPLOAD_BYTES } from "./formats.js";
import { assertNoSymlinkSegments } from "./fs-safe.js";

const MAX_WORKDIR_FILES = 500;
const MAX_WORKDIR_TOTAL_BYTES = 524_288_000; // 500 MB total

export type SkipReason = "secret" | "hardlink" | "empty" | "blocked" | "hidden" | "symlink";

export interface CollectWorkdirOptions {
	/** The option that named the directory, for the error messages. */
	label?: string;
	/** Called for every file, link and folder that stays out. */
	onSkip?: (path: string, reason: SkipReason) => void;
	maxFiles?: number;
	maxFileBytes?: number;
	maxTotalBytes?: number;
}

const IGNORED_WORKDIR_DIRS = new Set([".git", ".ssh", ".aws", ".gnupg", ".kube", "node_modules", "__pycache__"]);
const SENSITIVE_FILE_EXTENSIONS = new Set([
	".env",
	".pem",
	".key",
	".p12",
	".pfx",
	".p8",
	".ppk",
	".jks",
	".keystore",
	".kdbx",
	".ovpn",
	".tfvars",
]);
const SENSITIVE_EXACT_NAMES = new Set([
	".env",
	"profiles.toml",
	"kubeconfig",
	"netrc",
	"_netrc",
	"htpasswd",
	"shadow",
	"adc.json",
	"pgpass.conf",
	"rclone.conf",
	"rootkey.csv",
	"master.key",
	"sa-key.json",
	"sa_key.json",
	"application_default_credentials.json",
	"terraform.tfstate",
	"tokens.json",
	"auth.json",
	"private_key",
	"private-key",
	"credentials",
	"apikey",
	"api_key",
	"api-key",
	"password",
	"passwords",
	"passwd",
	"secret",
	"secrets",
	"token",
]);
const SENSITIVE_PREFIXES = [
	".env.",
	".credentials",
	".secrets",
	"id_rsa",
	"id_ed25519",
	"id_ecdsa",
	"id_dsa",
	"private_key.",
	"private-key.",
	"privatekey",
	"terraform.tfstate.",
	"passwd",
	"apikey.",
	"api_key.",
	"api-key.",
	"password.",
	"passwords.",
	"credentials.",
	"secret.",
	"secrets.",
	"token.",
];

/** A word of the name that ends like this names a secret: `secret`, `clientsecret`, `authtoken`. */
const SENSITIVE_WORD_RE = /(?:secrets?|token|credentials?|apikey|passwords?|passwd|passphrase|kubeconfig)$/;

/** `tokens` alone can be data (`tokens.csv`), but not after one of these words. */
const TOKEN_KINDS = new Set(["access", "api", "auth", "id", "oauth", "refresh"]);

/** `key` alone can be data (`key_genes.csv`), but not after one of these words. */
const KEY_KINDS = new Set(["access", "api", "private", "sa"]);
const SSH_KEY_TYPES = new Set(["rsa", "ed25519", "ecdsa", "dsa"]);

/**
 * Explicit denylist for sensitive credential, key, and configuration files when
 * scanning a local directory via `--workdir`.
 *
 * Uses exact filenames, extensions, prefixes, and camelCase/separator-bounded
 * word tokens so `clientSecret.json`, `serviceAccountKey.json`, `profiles.toml`,
 * `apiKey.txt`, and `dbPassword.yaml` are blocked while legitimate life-sciences
 * files (`secretion_assay.csv`, `secretory_pathway.md`, `tokenizer_config.json`)
 * are never dropped.
 */
export function isSensitiveWorkdirFile(fileName: string): boolean {
	const lower = fileName.toLowerCase();
	if (SENSITIVE_EXACT_NAMES.has(lower)) return true;
	for (const ext of SENSITIVE_FILE_EXTENSIONS) {
		if (lower.endsWith(ext)) return true;
	}
	for (const prefix of SENSITIVE_PREFIXES) {
		if (lower.startsWith(prefix)) return true;
	}
	if (lower.startsWith("gcloud") && lower.endsWith(".json")) {
		return true;
	}
	if ((lower.startsWith("service-account") || lower.startsWith("service_account")) && lower.endsWith(".json")) {
		return true;
	}
	const camelSplit = fileName
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
		.toLowerCase();
	const segments = camelSplit.split(/[^a-z0-9]+/).filter(Boolean);
	for (let i = 0; i < segments.length; i++) {
		if (SENSITIVE_WORD_RE.test(segments[i])) return true;
		if (TOKEN_KINDS.has(segments[i]) && segments[i + 1] === "tokens") return true;
		if (KEY_KINDS.has(segments[i]) && /^keys?$/.test(segments[i + 1] ?? "")) return true;
		if (segments[i] === "id" && SSH_KEY_TYPES.has(segments[i + 1])) return true;
		if (segments[i] === "adminsdk") return true;
		if (segments[i] === "service" && segments[i + 1] === "account") return true;
	}
	return false;
}

/**
 * Recursively collect regular, non-sensitive files inside `--workdir` (or `bulk files-upload --dir`).
 * Rejects symlinked workdir roots, skips internal symlinks/dotfiles/secret files/ignored dirs,
 * and enforces file-count, per-file byte, and total byte limits.
 */
export function collectFilesFromDir(dir: string, opts?: CollectWorkdirOptions): string[] {
	const maxFiles = opts?.maxFiles ?? MAX_WORKDIR_FILES;
	const maxFileBytes = opts?.maxFileBytes ?? MAX_UPLOAD_BYTES;
	const maxTotalBytes = opts?.maxTotalBytes ?? MAX_WORKDIR_TOTAL_BYTES;
	const label = opts?.label ?? "--workdir";

	const safeRoot = assertNoSymlinkSegments(dir, { allowMissingLeaf: false, label });
	const rootStat = lstatSync(safeRoot);
	if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
		throw new ValidationError(`${label} must be a real directory (symlinks are not allowed): '${dir}'.`);
	}
	const realRoot = realpathSync(safeRoot);
	const realRootPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;

	const files: string[] = [];
	let totalBytes = 0;

	const walk = (cur: string) => {
		for (const entry of readdirSync(cur, { withFileTypes: true })) {
			const lowerName = entry.name.toLowerCase();
			const full = join(cur, entry.name);
			if (entry.isSymbolicLink()) {
				opts?.onSkip?.(relative(realRoot, full), "symlink");
				continue;
			}
			if (entry.name.startsWith(".") || IGNORED_WORKDIR_DIRS.has(lowerName)) {
				opts?.onSkip?.(relative(realRoot, full), "hidden");
				continue;
			}
			let st: ReturnType<typeof lstatSync>;
			try {
				st = lstatSync(full);
			} catch {
				continue;
			}
			if (st.isSymbolicLink()) continue;

			if (st.isDirectory()) {
				if (lowerName === "gcloud") {
					opts?.onSkip?.(relative(realRoot, full), "secret");
					continue;
				}
				walk(full);
			} else if (st.isFile()) {
				const reason = skipReason(entry.name, st);
				if (reason) {
					opts?.onSkip?.(relative(realRoot, full), reason);
					continue;
				}
				const realFile = realpathSync(full);
				if (!realFile.startsWith(realRootPrefix)) continue;

				if (files.length >= maxFiles) {
					throw new ValidationError(`${label} exceeds maximum file limit (${maxFiles} files).`);
				}
				if (st.size > maxFileBytes) {
					throw new ValidationError(
						`File '${entry.name}' in ${label} exceeds the per-file size limit (${st.size} > ${maxFileBytes} bytes).`,
					);
				}
				totalBytes += st.size;
				if (totalBytes > maxTotalBytes) {
					throw new ValidationError(
						`${label} total size exceeds maximum limit (${totalBytes} > ${maxTotalBytes} bytes).`,
					);
				}
				files.push(full);
			}
		}
	};

	walk(realRoot);
	return files.sort();
}

function skipReason(name: string, file: { size: number; nlink: number }): SkipReason | undefined {
	if (isSensitiveWorkdirFile(name)) return "secret";
	if (file.nlink > 1) return "hardlink";
	if (isHazardFilename(name)) return "blocked";
	return file.size === 0 ? "empty" : undefined;
}

/**
 * The name that each file gets on the platform. The agent opens an attached file by its name, so files with the
 * same name also get the names of their folders: `plate1_data.csv` and `plate2_data.csv`.
 */
export function uploadNames(paths: readonly string[]): string[] {
	const nameAt = (path: string, folders: number) => {
		const parts = path.split(/[\\/]/).filter(Boolean);
		const file = parts.pop() ?? "";
		// The platform and validateOutputFileName refuse some characters of a folder name, and more than 255 bytes.
		const folder = (folders > 0 ? parts.slice(-folders).join("_") : "")
			.replace(/[:\p{Cc}\p{Cf}]/gu, "_")
			.replace(/\.{2,}/g, ".")
			.replace(/^[. ]+/, "");
		const name = folder ? `${folder}_${file}` : file;
		return Buffer.byteLength(name) > 255 ? file : name;
	};
	const names = paths.map((path) => nameAt(path, 0));
	const count = (name: string) => names.filter((other) => other.toLowerCase() === name.toLowerCase()).length;
	for (let folders = 1; folders <= 5 && names.some((name) => count(name) > 1); folders++) {
		const same = names.map((name) => count(name) > 1);
		for (const [i, path] of paths.entries()) if (same[i]) names[i] = nameAt(path, folders);
	}
	// "p1/d.csv" and "p1_d.csv" still share a name.
	const taken = new Set<string>();
	return names.map((name) => {
		let unique = name;
		for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = name.replace(/(\.[^.]*)?$/, `-${n}$1`);
		taken.add(unique.toLowerCase());
		return unique;
	});
}
