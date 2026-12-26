/**
 * Canonical Elnora Platform OAuth and API-key scopes.
 *
 * Zero-dependency module shared across CLI, built-in MCP server, hosted MCP server,
 * documentation generation, skill generation, and platform manifest verification.
 */

export const ALL_SCOPES = [
	"tasks:read",
	"tasks:write",
	"messages:read",
	"messages:write",
	"files:read",
	"files:write",
	"routines:read",
	"routines:write",
	"skills:read",
	"skills:write",
	"usage:read",
	"usage:write",
	"sources:read",
	"sources:write",
	"connections:read",
	"connections:write",
	"models:read",
	"design:read",
	"design:write",
	"secrets:read",
	"orgs:read",
	"orgs:write",
	"orgs:export",
	"audit:read",
	"api-keys:read",
	"account:read",
	"account:write",
	"feedback:write",
] as const;

export type SupportedScope = (typeof ALL_SCOPES)[number];

/** Standard 6 core work scopes for task, message, and file workflows. */
export const CORE_SCOPES = [
	"tasks:read",
	"tasks:write",
	"messages:read",
	"messages:write",
	"files:read",
	"files:write",
] as const satisfies readonly SupportedScope[];

/** Default read-only scopes granted when an API key specifies no explicit scopes. */
export const READ_ONLY_SCOPES = [
	"tasks:read",
	"messages:read",
	"files:read",
] as const satisfies readonly SupportedScope[];

/**
 * Legacy scope aliases accepted from older OAuth clients and mapped to their
 * canonical platform scopes so existing client configurations keep working.
 */
export const LEGACY_SCOPE_ALIASES: Readonly<Record<string, readonly SupportedScope[]>> = {
	"folders:read": ["files:read"],
	"folders:write": ["files:write"],
	"review:read": ["files:read"],
	"review:write": ["files:write"],
	"library:read": ["files:read"],
	"library:write": ["files:write"],
	"search:read": ["files:read", "tasks:read", "messages:read"],
};

/** Human-readable descriptions for every canonical scope. */
export const SCOPE_DESCRIPTIONS: Readonly<Record<SupportedScope, string>> = {
	"tasks:read": "View your tasks, provenance, work records, and run status",
	"tasks:write": "Create, update, archive, and cancel your tasks",
	"messages:read": "Read messages and live streams in your tasks",
	"messages:write": "Send messages and run files in your tasks",
	"files:read": "View, search, and download your files, folders, library, and KB review queue",
	"files:write": "Upload, edit, organize, share, and review files and folders",
	"routines:read": "View your scheduled routines and versions",
	"routines:write": "Create, edit, run, and delete routines (approval and webhook secrets stay browser-only)",
	"skills:read": "View personal and organization skills and workflows",
	"skills:write": "Edit, publish, restore, and delete skills and workflows",
	"usage:read": "View credit balance, usage reports, saved views, and spend limits",
	"usage:write": "Create, edit, and delete saved usage views and budget requests",
	"sources:read": "View connected knowledge sources and sync items",
	"sources:write": "Create, sync, pause, stop, recover, and remove knowledge sources",
	"connections:read": "View providers, integration catalog, MCP connections, and Slack status",
	"connections:write": "Manage your personal connections for org-approved providers",
	"models:read": "View model catalogue, organization model policy, and ZDR preview",
	"design:read": "View organization design and brand profile",
	"design:write": "Update organization design profile and logo",
	"secrets:read": "View secret metadata inventory (never secret values)",
	"orgs:read": "View your organization, members, invitations, billing status, and SSO status",
	"orgs:write": "Manage organization settings (member and invitation changes stay browser-only)",
	"orgs:export": "Request and download full organization data exports",
	"audit:read": "View your organization audit log",
	"api-keys:read": "View API key metadata and creation policy (creating/revoking keys stays browser-only)",
	"account:read": "View your account profile and legal agreements",
	"account:write": "Update your profile and accept legal agreements (account deletion stays browser-only)",
	"feedback:write": "Submit product feedback",
};

/** Scopes that grant mutation, bulk export, or security-sensitive inventory access. */
export const SENSITIVE_SCOPES: ReadonlySet<SupportedScope> = new Set(
	ALL_SCOPES.filter(
		(s): s is SupportedScope =>
			s.endsWith(":write") || s === "orgs:export" || s === "audit:read" || s === "secrets:read",
	),
);

/** Read-only allowlist excluding security-sensitive inventories and all mutations. */
export const HOSTED_CLIENT_ALLOWED_SCOPES: ReadonlySet<SupportedScope> = new Set<SupportedScope>([
	"tasks:read",
	"messages:read",
	"files:read",
	"routines:read",
	"skills:read",
	"usage:read",
	"sources:read",
	"connections:read",
	"models:read",
	"design:read",
	"orgs:read",
	"account:read",
]);

const SUPPORTED_SCOPE_SET: ReadonlySet<string> = new Set<string>(ALL_SCOPES);

/**
 * Normalize an array of raw scope strings into deduplicated canonical scopes,
 * transparently expanding supported legacy scope aliases and dropping unknown tokens.
 */
export function normalizeScopes(rawScopes: readonly string[]): SupportedScope[] {
	const out = new Set<SupportedScope>();
	for (const raw of rawScopes) {
		const trimmed = raw.trim().toLowerCase();
		if (!trimmed) continue;
		if (SUPPORTED_SCOPE_SET.has(trimmed)) {
			out.add(trimmed as SupportedScope);
		} else if (Object.hasOwn(LEGACY_SCOPE_ALIASES, trimmed)) {
			for (const mapped of LEGACY_SCOPE_ALIASES[trimmed]) {
				out.add(mapped);
			}
		}
	}
	return [...out];
}
