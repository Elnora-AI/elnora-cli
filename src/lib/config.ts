/**
 * API configuration — endpoints, headers, limits.
 */

declare const __APP_VERSION__: string;

export const VERSION: string =
	typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : (process.env.npm_package_version ?? "0.0.0-dev");
export const PRODUCTION_BASE_URL = "https://platform.elnora.ai/api/v1";
export const PRODUCTION_AI_SERVER_URL = "https://platform.elnora.ai/ai-server";
export const BASE_URL = process.env.ELNORA_API_URL ?? PRODUCTION_BASE_URL;

/**
 * Derive the AI-server base URL from an API base URL on the same origin.
 * Replaces a trailing `/api/v1` path segment with `/ai-server`, or appends `/ai-server`
 * to the URL origin when no `/api/v1` suffix is present.
 */
export function deriveAiServerUrl(apiUrl: string): string {
	const normalized = apiUrl.trim().replace(/\/+$/, "");
	const parsed = new URL(normalized);
	if (parsed.pathname.endsWith("/api/v1")) {
		const prefix = parsed.pathname.slice(0, -"/api/v1".length);
		return `${parsed.origin}${prefix}/ai-server`;
	}
	return `${parsed.origin}/ai-server`;
}

function resolveDefaultAiServerUrl(): string {
	if (process.env.ELNORA_AI_SERVER_URL) return process.env.ELNORA_AI_SERVER_URL;
	if (process.env.ELNORA_API_URL) {
		try {
			return deriveAiServerUrl(process.env.ELNORA_API_URL);
		} catch {
			return PRODUCTION_AI_SERVER_URL;
		}
	}
	return PRODUCTION_AI_SERVER_URL;
}

export const AI_SERVER_URL = resolveDefaultAiServerUrl();
export const PRODUCTION_MCP_URL = "https://mcp.elnora.ai/mcp";
export const MCP_URL = process.env.ELNORA_MCP_URL ?? PRODUCTION_MCP_URL;

export const ENDPOINTS: Record<string, string> = {
	// Identity & formats
	auth_validate: "/auth/validate-token",
	auth_whoami: "/auth/whoami",
	auth_stream_token: "/auth/stream-token",
	formats: "/formats",

	// Tasks, messages, provenance & runtime controls
	tasks: "/tasks",
	task: "/tasks/{id}",
	task_messages: "/tasks/{id}/messages",
	task_queued_message: "/tasks/{id}/queued-messages/{queuedId}",
	task_unarchive: "/tasks/{id}/unarchive",
	task_attachments: "/tasks/{id}/attachments",
	task_attachment: "/tasks/{id}/attachments/{aid}",
	task_attachment_content: "/tasks/{id}/attachments/{aid}/content",
	task_model_calls: "/tasks/{id}/model-calls",
	task_usage: "/tasks/{id}/usage",
	task_work_record: "/tasks/{id}/work-record",
	task_cancel: "/tasks/{id}/cancel",
	task_agents: "/tasks/{id}/agents",
	task_agents_stop: "/tasks/{id}/agents/stop",
	task_jobs: "/tasks/{id}/jobs",
	task_jobs_cancel: "/tasks/{id}/jobs/cancel",
	task_run_limits: "/tasks/{id}/run-limits",
	task_rendered_upload: "/tasks/{id}/files/rendered",
	task_rendered_confirm: "/tasks/{id}/files/rendered/{fileId}/confirm",

	// Files, versions, edits, extraction, run, sharing
	files: "/files",
	file: "/files/{id}",
	file_search: "/files/search",
	attachments_search: "/attachments/search",
	file_archived: "/files/archived",
	file_content: "/files/{id}/content",
	file_download: "/files/{id}/download",
	file_upload: "/files/upload",
	file_upload_batch: "/files/upload/batch",
	file_upload_confirm: "/files/{id}/upload/confirm",
	file_versions: "/files/{id}/versions",
	file_version_content: "/files/{id}/versions/{vid}/content",
	file_version_restore: "/files/{id}/versions/{vid}/restore",
	file_restore: "/files/{id}/restore",
	file_edits: "/files/{id}/edits",
	file_office_text: "/files/{id}/office-text",
	file_promote: "/files/{id}/promote",
	file_fork: "/files/{id}/fork",
	file_copy: "/files/{id}/copy",
	file_working_copy: "/files/{id}/working-copy",
	file_commit: "/files/{id}/commit",
	file_move: "/files/{id}/move",
	file_share: "/files/{id}/share",
	file_share_ace: "/files/{id}/share/{aceId}",
	file_shares: "/files/{id}/shares",
	file_access: "/files/{id}/access",
	file_extraction: "/files/{id}/extraction",
	file_extraction_retry: "/files/{id}/extraction/retry",
	file_run: "/files/{id}/run",

	// Folders (closure-table Knowledge Base + ACL inheritance/cascade/drift + batch upload)
	folder: "/folders/{id}",
	folder_create: "/folders",
	folder_move: "/folders/{id}/move",
	folder_copy: "/folders/{id}/copy",
	folder_file_count: "/folders/{id}/file-count",
	folder_archived: "/folders/archived",
	folder_archive: "/folders/{id}/archive",
	folder_restore: "/folders/{id}/restore",
	folders_files: "/folders/files",
	folder_roots: "/folders/roots",
	folder_children: "/folders/{id}/children",
	folder_files: "/folders/{id}/files",
	folder_upload: "/folders/{id}/files/upload",
	folder_upload_batch: "/folders/{id}/files/upload/batch",
	folder_uploads_task: "/folders/uploads-task/{taskId}",
	folder_drafts_user: "/folders/drafts-user",
	folder_ensure_user_kb: "/folders/ensure-user-kb-folder",
	folder_share: "/folders/{id}/share",
	folder_share_ace: "/folders/{id}/share/{aceId}",
	folder_shares: "/folders/{id}/shares",
	folder_access: "/folders/{id}/access",
	folder_break_inheritance: "/folders/{id}/break-inheritance",
	folder_contained_overrides: "/folders/{id}/contained-overrides",
	folder_narrow_cascade: "/folders/{id}/narrow-cascade",
	folder_sharing_drift: "/folders/sharing-drift",

	// Organizations, members (read-only), invitations (read-only), exports, SSO read
	organizations: "/organizations",
	organization: "/organizations/{id}",
	organization_members: "/organizations/{id}/members",
	organization_billing: "/organizations/{id}/billing-status",
	organization_set_default: "/organizations/{id}/set-default",
	org_files: "/organizations/{orgId}/files",
	org_member_directory: "/organizations/{orgId}/members/directory",
	org_kb_autotidy: "/organizations/{orgId}/kb-autotidy",
	org_sso: "/organizations/{orgId}/sso",
	org_exports: "/organizations/{orgId}/exports",
	org_export: "/organizations/{orgId}/exports/{jobId}",
	org_export_download: "/organizations/{orgId}/exports/{jobId}/download",
	org_invitations: "/organizations/{orgId}/invitations",
	invitation_info: "/invitations/{token}",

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

	// Routines
	routines: "/routines",
	routine: "/routines/{id}",
	routine_run_now: "/routines/{id}/run-now",
	routine_versions: "/routines/{id}/versions",
	routines_org: "/routines/organization",
	routine_take_over: "/routines/{id}/take-over",

	// Skills & workflows
	skills: "/skills",
	skill: "/skills/{scope}/{slug}",
	skill_restore: "/skills/{scope}/{slug}/restore",
	skill_publish: "/skills/user/{slug}/publish",
	skills_members: "/skills/members",
	skill_member: "/skills/members/{userId}/{slug}",
	skill_member_publish: "/skills/members/{userId}/{slug}/publish",

	// Credits, usage ledger, saved views & limits
	credits_balance: "/credits/balance",
	credits_notice: "/credits/notice",
	credits_orders: "/credits/orders",
	credits_top_up_options: "/credits/top-up-options",
	credits_billing_details: "/credits/billing-details",
	credits_auto_top_up: "/credits/auto-top-up",
	usage_summary: "/usage/summary",
	usage_events: "/usage/events",
	usage_events_csv: "/usage/events.csv",
	usage_query: "/usage/query",
	usage_query_csv: "/usage/query.csv",
	usage_activity: "/usage/activity",
	usage_activity_csv: "/usage/activity.csv",
	usage_activity_row: "/usage/activity/{id}",
	usage_me_query: "/usage/me/query",
	usage_me_query_csv: "/usage/me/query.csv",
	usage_me_activity: "/usage/me/activity",
	usage_me_activity_csv: "/usage/me/activity.csv",
	usage_me_activity_row: "/usage/me/activity/{id}",
	usage_money: "/usage/money",
	usage_views: "/usage/views",
	usage_view: "/usage/views/{id}",
	limits: "/limits",
	limits_me: "/limits/me",

	// Knowledge sources (SharePoint / Google Drive)
	sources: "/knowledge-sources",
	source: "/knowledge-sources/{id}",
	source_items: "/knowledge-sources/{id}/items",
	source_sync: "/knowledge-sources/{id}/sync",
	source_stop: "/knowledge-sources/{id}/stop",
	source_recover: "/knowledge-sources/{id}/recover",

	// Connections, providers & Slack status
	providers: "/providers",
	connections_registry: "/connections/registry",
	connections_inventory: "/mcp/connections/inventory",
	connections: "/mcp/connections",
	connection: "/mcp/connections/{id}",
	connection_enabled: "/mcp/connections/{id}/enabled",
	connection_default: "/mcp/connections/{id}/default",
	connection_probe: "/mcp/connections/{id}/probe",
	slack_integration: "/integrations/slack",

	// Models catalogue, policy & budget requests
	models_catalogue: "/model-settings/catalogue",
	models_policy: "/model-settings/policy",
	models_zdr_preview: "/model-settings/policy/zdr-preview",
	models_own_key_gaps: "/model-settings/own-key-gaps",
	models_logos: "/model-settings/logos",
	models_notice: "/model-settings/notice",
	models_changes: "/model-settings/changes",
	models_requests: "/model-settings/requests",
	models_budget_requests: "/model-settings/budget-requests",

	// Design profile & brand logo
	design_profile: "/design-profile",
	design_profile_logo: "/design-profile/logo",

	// Secrets metadata (read-only)
	org_secrets: "/org-secrets",
	org_secrets_mine: "/org-secrets/mine",

	// API Keys (read-only; mutations require an interactive session)
	api_keys: "/api-keys",
	api_key_policy: "/api-keys/policy",

	// Audit
	audit_log: "/organizations/{orgId}/audit-log",

	// Feedback
	feedback: "/feedback",

	// Account & agreements
	account_user: "/account/user/{id}",
	user_agreements: "/userAgreement/userAgreements",
	user_agreement: "/userAgreement/userAgreement",

	// Health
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
