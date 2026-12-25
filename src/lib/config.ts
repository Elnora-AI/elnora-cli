/**
 * API configuration — endpoints, headers, limits.
 *
 * Port of: elnora-cli/src/elnora/lib/config.py (105 lines)
 */

/**
 * Version is injected at build time by esbuild --define.
 * In dev mode (tsx), __APP_VERSION__ is undefined so we fall back
 * to the npm_package_version env var set by pnpm/npm.
 */
declare const __APP_VERSION__: string;

export const VERSION: string =
	typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : (process.env.npm_package_version ?? "0.0.0-dev");
export const PRODUCTION_BASE_URL = "https://platform.elnora.ai/api/v1";
export const BASE_URL = process.env.ELNORA_API_URL ?? PRODUCTION_BASE_URL;
export const AI_SERVER_URL = process.env.ELNORA_AI_SERVER_URL ?? "https://platform.elnora.ai/ai-server";
export const PRODUCTION_MCP_URL = "https://mcp.elnora.ai/mcp";
export const MCP_URL = process.env.ELNORA_MCP_URL ?? PRODUCTION_MCP_URL;

export const ENDPOINTS: Record<string, string> = {
	// Projects
	projects: "/projects",
	project: "/projects/{id}",
	project_tasks: "/projects/{id}/tasks",
	project_files: "/projects/{id}/files",
	project_folders: "/projects/{id}/folders",
	project_members: "/projects/{id}/members",
	project_member_role: "/projects/{id}/members/{uid}/role",
	project_member: "/projects/{id}/members/{uid}",
	project_leave: "/projects/{id}/leave",
	// Tasks
	tasks: "/tasks",
	task: "/tasks/{id}",
	task_messages: "/tasks/{id}/messages",
	task_unarchive: "/tasks/{id}/unarchive",
	task_attachments: "/tasks/{id}/attachments",
	task_attachment_content: "/tasks/{id}/attachments/{aid}/content",
	// Files
	files: "/files",
	file: "/files/{id}",
	file_content: "/files/{id}/content",
	file_download: "/files/{id}/download",
	file_upload: "/files/upload",
	file_upload_confirm: "/files/{id}/upload/confirm",
	file_versions: "/files/{id}/versions",
	file_version_content: "/files/{id}/versions/{vid}/content",
	file_version_restore: "/files/{id}/versions/{vid}/restore",
	file_promote: "/files/{id}/promote",
	file_fork: "/files/{id}/fork",
	file_working_copy: "/files/{id}/working-copy",
	file_commit: "/files/{id}/commit",
	file_upload_batch: "/files/upload/batch",
	file_move: "/files/{id}/move",
	// Per-file sharing (KB Access V2)
	file_share: "/files/{id}/share",
	file_share_ace: "/files/{id}/share/{aceId}",
	file_shares: "/files/{id}/shares",
	// Folders (closure-table Knowledge Base — the `folder`/`folder_move` paths are shared with the
	// legacy controller; the KB read/mutation verbs are distinguished by HTTP method at the call site)
	folder: "/folders/{id}",
	folder_create: "/folders",
	folder_move: "/folders/{id}/move",
	folder_archive: "/folders/{id}/archive",
	folders_files: "/folders/files",
	folder_roots: "/folders/roots",
	folder_children: "/folders/{id}/children",
	folder_files: "/folders/{id}/files",
	// Per-folder sharing (KB Access V2)
	folder_share: "/folders/{id}/share",
	folder_share_ace: "/folders/{id}/share/{aceId}",
	folder_shares: "/folders/{id}/shares",
	// Organizations
	organizations: "/organizations",
	organization: "/organizations/{id}",
	organization_members: "/organizations/{id}/members",
	organization_member_role: "/organizations/{id}/members/{mid}/role",
	organization_member: "/organizations/{id}/members/{mid}",
	organization_billing: "/organizations/{id}/billing-status",
	organization_stripe_customer: "/organizations/{id}/stripe-customer",
	organization_set_default: "/organizations/{id}/set-default",
	organizations_all: "/organizations/all",
	org_files: "/organizations/{orgId}/files",
	org_member_directory: "/organizations/{orgId}/members/directory",
	org_kb_autotidy: "/organizations/{orgId}/kb-autotidy",
	// Organization invitations
	org_invitations: "/organizations/{orgId}/invitations",
	org_invitation: "/organizations/{orgId}/invitations/{invId}",
	org_invitation_resend: "/organizations/{orgId}/invitations/{invId}/resend",
	// Public invitations
	invitation_info: "/invitations/{token}",
	invitation_accept: "/invitations/{token}/accept",
	// Organization library
	library_files: "/organizations/{orgId}/library/files",
	library_folders: "/organizations/{orgId}/library/folders",
	library_folder: "/organizations/{orgId}/library/folders/{id}",
	// Knowledge Base review queue
	kb_review_items: "/kb-review-items",
	kb_review_approve: "/kb-review-items/{id}/approve",
	kb_review_reject: "/kb-review-items/{id}/reject",
	// Search
	search_tasks: "/search/tasks",
	search_files: "/search/files",
	search_all: "/search",
	search_file_content: "/search/file-content",
	// API Keys
	api_keys: "/api-keys",
	api_key: "/api-keys/{id}",
	api_key_policy: "/api-keys/policy",
	// Audit
	audit_log: "/organizations/{orgId}/audit-log",
	// Feedback
	feedback: "/feedback",
	// Account
	account_user: "/account/user/{id}",
	account_delete: "/account/me",
	account_users: "/account/user/list",
	// User agreements
	user_agreements: "/userAgreement/userAgreements",
	user_agreement: "/userAgreement/userAgreement",
	// Legal docs (anonymous)
	legal_doc_version: "/userAgreement/legalDocumentVersion",
	legal_doc_version_id: "/userAgreement/legalDocumentVersion/{id}",
	// Feature flags (SystemAdmin)
	feature_flags: "/globalFeatureFlags",
	feature_flag: "/globalFeatureFlags/{key}",
	// Auth
	auth_validate: "/auth/validate-token",
	// Health (outside /api/v1 prefix — handled specially by buildUrl)
	health: "/health",
};

export const DEFAULT_HEADERS: Record<string, string> = {
	"Content-Type": "application/json",
	Accept: "application/json",
	"User-Agent": `Elnora-CLI/${VERSION}`,
};

export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 25;

/**
 * Build a full URL from an endpoint key and template variables.
 *
 * Example: buildUrl("project", { id: "abc" }) → "https://platform.elnora.ai/api/v1/projects/abc"
 */
export function buildUrl(endpointKey: string, params?: Record<string, string>, baseUrl?: string): string {
	const path = ENDPOINTS[endpointKey];
	if (!path) throw new Error(`Unknown endpoint: ${endpointKey}`);

	const resolved = path.replace(/\{(\w+)\}/g, (placeholder, key: string) => {
		const value = Object.hasOwn(params ?? {}, key) ? params?.[key] : undefined;
		if (value === undefined) return placeholder;
		if (value === "" || value === "." || value === "..") throw new Error(`Invalid path parameter: ${key}`);
		return encodeURIComponent(value);
	});

	return `${baseUrl ?? BASE_URL}${resolved}`;
}
