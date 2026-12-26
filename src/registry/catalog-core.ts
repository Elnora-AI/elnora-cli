/**
 * 1:1 MCP tool specifications (121 tools across health, identity, tasks, files,
 * folders, review, search, library, orgs, account, api-keys, audit, feedback, protocols).
 *
 * Combined with the 10 consolidated domain action tools in `catalog-consolidated.ts`,
 * these form the complete 131-tool Elnora MCP surface.
 */

import { z } from "zod";
import { BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS, DEFAULT_MAX_OUTPUT_CHARS, type RawToolSpec } from "./catalog-types.js";

const uuid = (desc: string) => z.string().uuid().describe(desc);
const pageField = z.number().int().min(1).default(1).describe("Page number");
const pageSizeField = z.number().int().min(1).max(100).default(25).describe("Results per page");
const readOnly = { readOnlyHint: true, idempotentHint: true } as const;
const writeIdem = { idempotentHint: true } as const;
const destructiveIdem = { destructiveHint: true, idempotentHint: true } as const;

const invitationTokenSchema = z
	.string()
	.length(43)
	.regex(/^[A-Za-z0-9_-]+$/)
	.describe("Invitation token");

export const CORE_TOOL_SPECS: readonly RawToolSpec[] = [
	// =========================================================================
	// Health & Identity (2)
	// =========================================================================
	{
		name: "elnora_health_check",
		group: "health",
		description: "Check Elnora API health status",
		scopes: [],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/health" }],
		cliCommands: ["health.check"],
		shape: {},
	},
	{
		name: "elnora_whoami",
		group: "account",
		description:
			"Inspect the active credential's identity: user ID, email, bound organization, role, auth type, and granted scopes.",
		scopes: [],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/auth/whoami" }],
		cliCommands: ["whoami"],
		shape: {},
	},

	// =========================================================================
	// Tasks (23)
	// =========================================================================
	{
		name: "elnora_tasks_list",
		group: "tasks",
		description: "List tasks in your active organization, optionally filtered by status or explicit task IDs.",
		scopes: ["tasks:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks" }],
		cliCommands: ["tasks.list"],
		shape: {
			status: z
				.enum(["active", "archived", "all"])
				.optional()
				.describe("Lifecycle filter: active (default), archived, or all"),
			ids: z.array(z.string().uuid()).max(50).optional().describe("Optional list of specific task UUIDs to fetch"),
			page: pageField,
			pageSize: pageSizeField,
		},
	},
	{
		name: "elnora_tasks_get",
		group: "tasks",
		description:
			"Get details of a specific task (including running status; omits messages unless caller has messages:read and includeMessages is true).",
		scopes: ["tasks:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks/{id}" }],
		cliCommands: ["tasks.get"],
		shape: {
			taskId: uuid("Task UUID"),
			includeMessages: z
				.boolean()
				.default(false)
				.describe("Include embedded messages (requires messages:read; default false to save tokens)"),
		},
	},
	{
		name: "elnora_tasks_create",
		group: "tasks",
		description:
			"Create a new task. If `message` is supplied (requires both tasks:write and messages:write), it is queued asynchronously; poll elnora_tasks_get (isRunning) and elnora_tasks_messages until the assistant reply completes.",
		scopes: ["tasks:write"],
		apiRoutes: [
			{ method: "POST", path: "/tasks" },
			{ method: "POST", path: "/tasks/{id}/messages" },
		],
		cliCommands: ["tasks.create"],
		shape: {
			title: z.string().max(200).optional().describe("Task title"),
			message: z.string().max(100_000).optional().describe("Optional initial message (requires messages:write)"),
			fileRefs: z
				.array(z.string().uuid())
				.max(50)
				.optional()
				.describe("Optional workspace file UUIDs to attach to the initial message"),
			clientTimeZone: z.string().max(64).optional().describe("Optional IANA timezone (e.g. America/Denver)"),
		},
	},
	{
		name: "elnora_tasks_send",
		group: "tasks",
		description:
			"Send a message to an active task. Agent runs asynchronously; poll elnora_tasks_get and elnora_tasks_messages until completion.",
		scopes: ["messages:write"],
		apiRoutes: [{ method: "POST", path: "/tasks/{id}/messages" }],
		cliCommands: ["tasks.send"],
		shape: {
			taskId: uuid("Task UUID"),
			message: z.string().min(1).max(100_000).describe("Message content (markdown supported)"),
			fileRefs: z.array(z.string().uuid()).max(50).optional().describe("Workspace file UUIDs to attach"),
		},
	},
	{
		name: "elnora_tasks_messages",
		group: "tasks",
		description: "List messages for a task (cursor-paginated).",
		scopes: ["messages:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks/{id}/messages" }],
		cliCommands: ["tasks.messages"],
		shape: {
			taskId: uuid("Task UUID"),
			limit: z.number().int().min(1).max(100).default(50).describe("Max messages"),
			cursor: z.string().optional().describe("Cursor for pagination"),
		},
	},
	{
		name: "elnora_tasks_update",
		group: "tasks",
		description: "Update a task's title or status.",
		scopes: ["tasks:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "PUT", path: "/tasks/{id}" }],
		cliCommands: ["tasks.update"],
		shape: {
			taskId: uuid("Task UUID"),
			title: z.string().max(200).optional().describe("New title"),
			status: z.string().optional().describe("New status"),
		},
	},
	{
		name: "elnora_tasks_archive",
		group: "tasks",
		description: "Archive a task.",
		scopes: ["tasks:write"],
		annotations: destructiveIdem,
		apiRoutes: [{ method: "DELETE", path: "/tasks/{id}" }],
		cliCommands: ["tasks.archive"],
		shape: { taskId: uuid("Task UUID") },
	},
	{
		name: "elnora_tasks_unarchive",
		group: "tasks",
		description: "Unarchive a task so it returns to active tasks.",
		scopes: ["tasks:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/tasks/{id}/unarchive" }],
		cliCommands: ["tasks.unarchive"],
		shape: { taskId: uuid("Task UUID") },
	},
	{
		name: "elnora_tasks_withdrawQueued",
		group: "tasks",
		description: "Withdraw a queued follow-up message before the agent processes it.",
		scopes: ["tasks:write", "messages:write"],
		annotations: destructiveIdem,
		apiRoutes: [{ method: "DELETE", path: "/tasks/{id}/queued-messages/{queuedId}" }],
		cliCommands: ["tasks.withdrawQueued"],
		shape: {
			taskId: uuid("Task UUID"),
			queuedId: z
				.string()
				.regex(/^[A-Za-z0-9-]{1,64}$/)
				.describe("Queued message ID"),
		},
	},
	{
		name: "elnora_tasks_attachments",
		group: "tasks",
		description:
			"List files attached to or referenced by a task (merges legacy attachments and KB file references; requires tasks:read and files:read).",
		scopes: ["tasks:read", "files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks/{id}/attachments" }],
		cliCommands: ["tasks.attachments"],
		shape: { taskId: uuid("Task UUID") },
	},
	{
		name: "elnora_tasks_attachmentContent",
		group: "tasks",
		description: "Get the content of a file attached to a task (requires tasks:read and files:read).",
		scopes: ["tasks:read", "files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks/{id}/attachments/{aid}/content" }],
		cliCommands: ["tasks.attachmentContent"],
		shape: {
			taskId: uuid("Task UUID"),
			attachmentId: uuid("Attachment or referenced file UUID"),
		},
	},
	{
		name: "elnora_tasks_deleteAttachment",
		group: "tasks",
		description: "Remove an attachment from a task (requires tasks:write and files:write).",
		scopes: ["tasks:write", "files:write"],
		annotations: destructiveIdem,
		apiRoutes: [{ method: "DELETE", path: "/tasks/{id}/attachments/{aid}" }],
		cliCommands: ["tasks.deleteAttachment"],
		shape: {
			taskId: uuid("Task UUID"),
			attachmentId: uuid("Attachment UUID"),
		},
	},
	{
		name: "elnora_tasks_modelCalls",
		group: "tasks",
		description:
			"Inspect served-model call ledger for a task (exact models, providers, tokens, costs — benchmark provenance).",
		scopes: ["tasks:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks/{id}/model-calls" }],
		cliCommands: ["tasks.modelCalls"],
		shape: {
			taskId: uuid("Task UUID"),
			limit: z.number().int().min(1).max(100).default(100).describe("Max rows (1-100)"),
			cursor: z.string().optional().describe("Pagination cursor"),
			ids: z.array(z.string().uuid()).max(50).optional().describe("Filter by specific call UUIDs"),
			used: z.boolean().default(false).describe("Include compact summary of models used"),
		},
	},
	{
		name: "elnora_tasks_usage",
		group: "tasks",
		description: "Get aggregated token, model, and credit usage for a task.",
		scopes: ["tasks:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks/{id}/usage" }],
		cliCommands: ["tasks.usage"],
		shape: { taskId: uuid("Task UUID") },
	},
	{
		name: "elnora_tasks_workRecord",
		group: "tasks",
		description: "Get the structured execution work record (tool calls, steps, artifacts, subagents) for a task.",
		scopes: ["tasks:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks/{id}/work-record" }],
		cliCommands: ["tasks.workRecord"],
		shape: { taskId: uuid("Task UUID") },
	},
	{
		name: "elnora_tasks_cancel",
		group: "tasks",
		description: "Cancel the active agent run for a task.",
		scopes: ["tasks:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/tasks/{id}/cancel" }],
		cliCommands: ["tasks.cancel"],
		shape: { taskId: uuid("Task UUID") },
	},
	{
		name: "elnora_tasks_agents",
		group: "tasks",
		description: "List active or recent subagents running inside a task (requires tasks:read and messages:read).",
		scopes: ["tasks:read", "messages:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks/{id}/agents" }],
		cliCommands: ["tasks.agents"],
		shape: { taskId: uuid("Task UUID") },
	},
	{
		name: "elnora_tasks_stopAgents",
		group: "tasks",
		description: "Stop running subagent(s) inside a task.",
		scopes: ["tasks:write"],
		annotations: writeIdem,
		apiRoutes: [
			{ method: "POST", path: "/tasks/{id}/agents/stop" },
			{ method: "GET", path: "/tasks/{id}/agents" },
		],
		cliCommands: ["tasks.stopAgents"],
		shape: {
			taskId: uuid("Task UUID"),
			agentId: z.string().max(128).optional().describe("Specific subagent ID (omit to stop all running subagents)"),
		},
	},
	{
		name: "elnora_tasks_jobs",
		group: "tasks",
		description: "List background compute/GPU jobs running for a task.",
		scopes: ["tasks:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks/{id}/jobs" }],
		cliCommands: ["tasks.jobs"],
		shape: { taskId: uuid("Task UUID") },
	},
	{
		name: "elnora_tasks_cancelJobs",
		group: "tasks",
		description: "Cancel running background compute/GPU job(s) for a task.",
		scopes: ["tasks:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/tasks/{id}/jobs/cancel" }],
		cliCommands: ["tasks.cancelJobs"],
		shape: {
			taskId: uuid("Task UUID"),
			jobId: z.string().max(128).optional().describe("Specific job ID (omit to cancel all jobs)"),
		},
	},
	{
		name: "elnora_tasks_runLimits",
		group: "tasks",
		description: "Inspect live run limits, budget remaining, and active big-job plans for a task.",
		scopes: ["tasks:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/tasks/{id}/run-limits" }],
		cliCommands: ["tasks.runLimits"],
		shape: { taskId: uuid("Task UUID") },
	},
	{
		name: "elnora_tasks_renderedUpload",
		group: "tasks",
		description: "Initiate upload of a rendered deliverable file (PDF/DOCX/PNG/etc.) linked to a task.",
		scopes: ["tasks:write", "files:write"],
		apiRoutes: [{ method: "POST", path: "/tasks/{id}/files/rendered" }],
		cliCommands: ["tasks.renderedUpload"],
		shape: {
			taskId: uuid("Task UUID"),
			fileName: z.string().min(1).max(255).describe("Deliverable filename"),
			contentType: z.string().max(100).optional().describe("MIME content type"),
			sizeBytes: z.number().int().min(1).max(104_857_600).optional().describe("File size in bytes"),
			sourceFileId: z.string().uuid().optional().describe("Source markdown file UUID"),
			sourceVersionId: z.string().uuid().optional().describe("Source markdown version UUID"),
			folderId: z.string().uuid().optional().describe("Target workspace folder UUID"),
		},
	},
	{
		name: "elnora_tasks_renderedConfirm",
		group: "tasks",
		description: "Confirm upload of a rendered deliverable file for a task.",
		scopes: ["tasks:write", "files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/tasks/{id}/files/rendered/{fileId}/confirm" }],
		cliCommands: ["tasks.renderedConfirm"],
		shape: {
			taskId: uuid("Task UUID"),
			fileId: uuid("Rendered file UUID"),
			versionId: uuid("Version UUID returned by initiate"),
			extract: z.boolean().optional().describe("Optional override for text extraction queueing"),
		},
	},

	// =========================================================================
	// Files (36)
	// =========================================================================
	{
		name: "elnora_files_formats",
		group: "files",
		description:
			"List the platform's supported file format catalog (449 catalogued formats, compound extensions, hazard denylist, and default-accept opaque binary policy).",
		scopes: [],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/formats" }],
		cliCommands: ["files.formats"],
		shape: {
			live: z
				.boolean()
				.default(true)
				.describe("Fetch live /api/v1/formats from platform (falls back to bundled catalog)"),
		},
	},
	{
		name: "elnora_files_list",
		group: "files",
		description: "List accessible workspace files with optional name substring, folder filter, and pagination.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/files" }],
		cliCommands: ["files.list"],
		shape: {
			q: z.string().max(255).optional().describe("Case-insensitive filename substring filter"),
			folderId: z.string().uuid().optional().describe("Filter to files placed directly in this folder UUID"),
			page: pageField,
			pageSize: z.number().int().min(1).max(200).default(50).describe("Results per page (max 200)"),
		},
	},
	{
		name: "elnora_files_get",
		group: "files",
		description: "Get metadata and version details of a specific file.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/files/{id}" }],
		cliCommands: ["files.get"],
		shape: { fileId: uuid("File UUID") },
	},
	{
		name: "elnora_files_content",
		group: "files",
		description: "Get the text content of a text-based file.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/files/{id}/content" }],
		cliCommands: ["files.content"],
		shape: { fileId: uuid("File UUID") },
	},
	{
		name: "elnora_files_create",
		group: "files",
		description: "Create a new workspace file (optionally with initial text content).",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/files" }],
		cliCommands: ["files.create"],
		shape: {
			name: z.string().min(1).max(255).describe("Filename"),
			folder: z.string().uuid().optional().describe("Folder UUID"),
			type: z.string().default("document").describe("File type: document, protocol, or upload"),
			description: z.string().max(2000).optional().describe("Optional description"),
			contentType: z
				.string()
				.max(100)
				.optional()
				.describe("Optional MIME type (auto-detected from 449-format catalog if omitted)"),
			content: z.string().max(DEFAULT_MAX_OUTPUT_CHARS).optional().describe("Optional initial UTF-8 text content"),
			tags: z.array(z.string().max(64)).max(20).optional().describe("Optional tags"),
		},
	},
	{
		name: "elnora_files_upload",
		group: "files",
		description:
			"Initiate a presigned upload (returns fileId, versionId, uploadUrl). For single-step content upload over MCP, use elnora_files_uploadContent.",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/files/upload" }],
		cliCommands: ["files.upload"],
		shape: {
			fileName: z.string().min(1).max(255).describe("Filename"),
			fileSizeBytes: z.number().int().min(1).max(104_857_600).describe("File size in bytes (1 B to 100 MB)"),
			contentType: z
				.string()
				.max(100)
				.optional()
				.describe("MIME type (auto-detected from 449-format catalog if omitted)"),
			folderId: z.string().uuid().optional().describe("Destination KB folder UUID"),
			taskId: z.string().uuid().optional().describe("Optional task UUID to link this upload to"),
		},
	},
	{
		name: "elnora_files_uploadContent",
		group: "files",
		description:
			"Complete end-to-end 3-stage upload (initiate -> presigned PUT -> confirm with versionId) for ANY supported file format (text UTF-8 or binary base64, up to 10 MB inline).",
		scopes: ["files:write"],
		apiRoutes: [
			{ method: "POST", path: "/files/upload" },
			{ method: "POST", path: "/folders/{id}/files/upload" },
			{ method: "POST", path: "/files/{id}/upload/confirm" },
		],
		cliCommands: ["files.uploadContent"],
		shape: {
			fileName: z
				.string()
				.min(1)
				.max(255)
				.describe("Filename with extension (e.g. report.pdf, sample.fastq.gz, plate.xlsx, image.ome.tif)"),
			content: z
				.string()
				.min(1)
				.describe("File contents as UTF-8 text or base64 (set encoding='base64' for binary files)"),
			encoding: z.enum(["utf8", "base64"]).default("utf8").describe("Content encoding: utf8 (default) or base64"),
			contentType: z
				.string()
				.max(100)
				.optional()
				.describe("Optional MIME type override (auto-detected from 449-format catalog)"),
			folderId: z.string().uuid().optional().describe("Optional destination KB folder UUID"),
			taskId: z.string().uuid().optional().describe("Optional task UUID to link this upload to"),
		},
	},
	{
		name: "elnora_files_uploadBatch",
		group: "files",
		description: "Batch-initiate presigned uploads for up to 50 files in one API call.",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/files/upload/batch" }],
		cliCommands: ["files.uploadBatch"],
		shape: {
			items: z
				.array(
					z.object({
						fileName: z.string().min(1).max(255),
						fileSizeBytes: z.number().int().min(1).max(104_857_600),
						contentType: z.string().max(100).optional(),
						folderId: z.string().uuid().optional(),
						taskId: z.string().uuid().optional(),
					}),
				)
				.min(1)
				.max(50)
				.describe("Files to initiate uploads for"),
		},
	},
	{
		name: "elnora_files_confirmUpload",
		group: "files",
		description: "Confirm a completed presigned file upload (passes required ?versionId= query parameter).",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/files/{id}/upload/confirm" }],
		cliCommands: ["files.confirmUpload"],
		shape: {
			fileId: uuid("File UUID from upload initiation"),
			versionId: uuid("Version UUID from upload initiation"),
		},
	},
	{
		name: "elnora_files_download",
		group: "files",
		description:
			"Binary-safe download of any file format. Returns UTF-8 text for text formats or base64 + SHA-256 + contentType for binary files (PDF/DOCX/PNG/XLSX/H5AD/etc.).",
		scopes: ["files:read"],
		annotations: readOnly,
		maxOutputChars: BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS,
		apiRoutes: [{ method: "GET", path: "/files/{id}/download" }],
		cliCommands: ["files.download"],
		shape: {
			fileId: uuid("File UUID"),
			encoding: z
				.enum(["auto", "utf8", "base64"])
				.default("auto")
				.describe("Output encoding: auto (UTF-8 for text, base64 for binary), utf8, or base64"),
		},
	},
	{
		name: "elnora_files_update",
		group: "files",
		description: "Update a file's metadata (name, description, folder, or tags).",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "PUT", path: "/files/{id}" }],
		cliCommands: ["files.update"],
		shape: {
			fileId: uuid("File UUID"),
			name: z.string().min(1).max(255).optional().describe("New name"),
			description: z.string().max(2000).optional().describe("New description"),
			folder: z.string().uuid().optional().describe("New folder UUID"),
			tags: z.array(z.string().max(64)).max(20).optional().describe("Replacement tags"),
		},
	},
	{
		name: "elnora_files_archive",
		group: "files",
		description: "Archive (soft-delete) a file.",
		scopes: ["files:write"],
		annotations: destructiveIdem,
		apiRoutes: [{ method: "DELETE", path: "/files/{id}" }],
		cliCommands: ["files.archive"],
		shape: { fileId: uuid("File UUID") },
	},
	{
		name: "elnora_files_archived",
		group: "files",
		description: "List archived files you can restore.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/files/archived" }],
		cliCommands: ["files.archived"],
		shape: {
			limit: z.number().int().min(1).max(100).default(50).describe("Max archived files (1-100)"),
		},
	},
	{
		name: "elnora_files_restore",
		group: "files",
		description: "Restore an archived file (or, if versionId is passed, restore that specific version).",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [
			{ method: "POST", path: "/files/{id}/restore" },
			{ method: "POST", path: "/files/{id}/versions/{vid}/restore" },
		],
		cliCommands: ["files.restore"],
		shape: {
			fileId: uuid("File UUID"),
			versionId: z.string().uuid().optional().describe("Optional version UUID; if omitted, restores an archived file"),
		},
	},
	{
		name: "elnora_files_restoreVersion",
		group: "files",
		description: "Restore a file to a specific historical version.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/files/{id}/versions/{vid}/restore" }],
		cliCommands: ["files.restoreVersion"],
		shape: {
			fileId: uuid("File UUID"),
			versionId: uuid("Version UUID to restore"),
		},
	},
	{
		name: "elnora_files_versions",
		group: "files",
		description: "List versions of a file.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/files/{id}/versions" }],
		cliCommands: ["files.versions"],
		shape: {
			fileId: uuid("File UUID"),
			page: pageField,
			pageSize: pageSizeField,
		},
	},
	{
		name: "elnora_files_versionContent",
		group: "files",
		description: "Get the raw content of a specific file version.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/files/{id}/versions/{vid}/content" }],
		cliCommands: ["files.versionContent"],
		shape: {
			fileId: uuid("File UUID"),
			versionId: uuid("Version UUID"),
		},
	},
	{
		name: "elnora_files_createVersion",
		group: "files",
		description: "Create a new text version of a file.",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/files/{id}/versions" }],
		cliCommands: ["files.createVersion"],
		shape: {
			fileId: uuid("File UUID"),
			content: z.string().min(1).max(DEFAULT_MAX_OUTPUT_CHARS).describe("Version content"),
		},
	},
	{
		name: "elnora_files_edit",
		group: "files",
		description: "Apply structured text.replace or office.text edit operations to a file version.",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/files/{id}/edits" }],
		cliCommands: ["files.edit"],
		shape: {
			fileId: uuid("File UUID"),
			baseVersionId: uuid("Base version UUID the edits target"),
			ops: z
				.array(z.record(z.string(), z.unknown()))
				.max(1000)
				.describe("Edit operations (text.replace or office.text)"),
			encoding: z.string().max(32).optional().describe("Text encoding (default utf-8)"),
			bom: z.boolean().optional().describe("Whether base starts with a BOM"),
			sessionId: z.string().max(128).optional().describe("Optional edit session ID"),
		},
	},
	{
		name: "elnora_files_officeText",
		group: "files",
		description: "Extract structured editable text runs from an Office document (DOCX/PPTX/XLSX).",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/files/{id}/office-text" }],
		cliCommands: ["files.officeText"],
		shape: {
			fileId: uuid("File UUID"),
			versionId: z.string().uuid().optional().describe("Optional specific version UUID"),
		},
	},
	{
		name: "elnora_files_promote",
		group: "files",
		description: "Promote a file to a new visibility level.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/files/{id}/promote" }],
		cliCommands: ["files.promote"],
		shape: {
			fileId: uuid("File UUID"),
			visibility: z.string().min(1).describe("Target visibility level"),
		},
	},
	{
		name: "elnora_files_fork",
		group: "files",
		description: "Fork a file into your workspace.",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/files/{id}/fork" }],
		cliCommands: ["files.fork"],
		shape: { fileId: uuid("File UUID") },
	},
	{
		name: "elnora_files_copy",
		group: "files",
		description: "Copy a file into a destination Knowledge Base folder.",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/files/{id}/copy" }],
		cliCommands: ["files.copy"],
		shape: {
			fileId: uuid("Source file UUID"),
			destinationFolderId: uuid("Destination folder UUID"),
		},
	},
	{
		name: "elnora_files_workingCopy",
		group: "files",
		description: "Create a task-scoped working copy of a file (passes taskId as query parameter).",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/files/{id}/working-copy" }],
		cliCommands: ["files.workingCopy"],
		shape: {
			fileId: uuid("File UUID"),
			taskId: uuid("Associated task UUID"),
		},
	},
	{
		name: "elnora_files_commit",
		group: "files",
		description: "Commit a file's working copy back to its source file.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/files/{id}/commit" }],
		cliCommands: ["files.commit"],
		shape: { fileId: uuid("Working copy file UUID") },
	},
	{
		name: "elnora_files_search",
		group: "files",
		description: "Fast filename search across all accessible KB and task files (excluding internal agent memory).",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/files/search" }],
		cliCommands: ["files.search"],
		shape: {
			q: z.string().max(255).optional().describe("Filename substring"),
			limit: z.number().int().min(1).max(100).default(30).describe("Max results"),
		},
	},
	{
		name: "elnora_files_searchAttachments",
		group: "files",
		description: "Search legacy task attachments by filename.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/attachments/search" }],
		cliCommands: ["files.searchAttachments"],
		shape: {
			q: z.string().max(255).optional().describe("Filename substring"),
			limit: z.number().int().min(1).max(100).default(30).describe("Max results"),
		},
	},
	{
		name: "elnora_files_searchContent",
		group: "files",
		description: "Full-text search inside accessible file contents.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/search/file-content" }],
		cliCommands: ["files.searchContent"],
		shape: {
			query: z.string().min(1).max(1000).describe("Search query"),
			page: pageField,
			pageSize: pageSizeField,
		},
	},
	{
		name: "elnora_files_move",
		group: "files",
		description: "Move a file to a different Knowledge Base folder.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "PATCH", path: "/files/{id}/move" }],
		cliCommands: ["files.move"],
		shape: {
			fileId: uuid("File UUID"),
			parentFolderId: uuid("Destination KB folder UUID"),
		},
	},
	{
		name: "elnora_files_share",
		group: "files",
		description: "Share a file with a user or the whole organization (default role: editor).",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/files/{id}/share" }],
		cliCommands: ["files.share"],
		shape: {
			fileId: uuid("File UUID"),
			userId: z.number().int().positive().optional().describe("User ID to share with (omit when using orgWide)"),
			orgWide: z.boolean().default(false).describe("Share with everyone in the organization"),
			role: z.enum(["viewer", "editor", "admin"]).default("editor").describe("Access role"),
		},
	},
	{
		name: "elnora_files_unshare",
		group: "files",
		description: "Revoke a file share by its ACE ID.",
		scopes: ["files:write"],
		annotations: destructiveIdem,
		apiRoutes: [{ method: "DELETE", path: "/files/{id}/share/{aceId}" }],
		cliCommands: ["files.unshare"],
		shape: {
			fileId: uuid("File UUID"),
			aceId: uuid("Share ACE UUID"),
		},
	},
	{
		name: "elnora_files_shares",
		group: "files",
		description: "List current shares on a file.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/files/{id}/shares" }],
		cliCommands: ["files.shares"],
		shape: { fileId: uuid("File UUID") },
	},
	{
		name: "elnora_files_access",
		group: "files",
		description: "Inspect effective ACL / permissions for a file (inherited vs direct grants).",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/files/{id}/access" }],
		cliCommands: ["files.access"],
		shape: { fileId: uuid("File UUID") },
	},
	{
		name: "elnora_files_extraction",
		group: "files",
		description: "Get text/OCR/Docling extraction status for an uploaded file.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/files/{id}/extraction" }],
		cliCommands: ["files.extraction"],
		shape: { fileId: uuid("File UUID") },
	},
	{
		name: "elnora_files_retryExtraction",
		group: "files",
		description: "Re-queue failed text/OCR extraction for a file.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/files/{id}/extraction/retry" }],
		cliCommands: ["files.retryExtraction"],
		shape: { fileId: uuid("File UUID") },
	},
	{
		name: "elnora_files_run",
		group: "files",
		description:
			"Execute a script/code file inside a task's isolated sandbox (requires files:write and messages:write).",
		scopes: ["files:write", "messages:write"],
		apiRoutes: [{ method: "POST", path: "/files/{id}/run" }],
		cliCommands: ["files.run"],
		shape: {
			fileId: uuid("Code file UUID"),
			taskId: uuid("Task UUID providing the sandbox"),
			language: z.string().min(1).max(64).describe("Script language (Python, R, or Shell)"),
			versionId: z.string().uuid().optional().describe("Optional specific file version UUID (defaults to head)"),
		},
	},

	// =========================================================================
	// Folders (27)
	// =========================================================================
	{
		name: "elnora_folders_roots",
		group: "folders",
		description: "List the top-level Knowledge Base folders you can access.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/roots" }],
		cliCommands: ["folders.roots"],
		shape: {},
	},
	{
		name: "elnora_folders_children",
		group: "folders",
		description: "List child folders of a Knowledge Base folder.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/{id}/children" }],
		cliCommands: ["folders.children"],
		shape: { folderId: uuid("Folder UUID") },
	},
	{
		name: "elnora_folders_tree",
		group: "folders",
		description: "Walk the Knowledge Base folder hierarchy up to maxDepth (bounded for token efficiency).",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [
			{ method: "GET", path: "/folders/roots" },
			{ method: "GET", path: "/folders/{id}" },
			{ method: "GET", path: "/folders/{id}/children" },
		],
		cliCommands: ["folders.tree"],
		shape: {
			rootFolderId: z.string().uuid().optional().describe("Start from this folder UUID (omit for all roots)"),
			maxDepth: z.number().int().min(1).max(6).default(3).describe("Maximum recursion depth (1-6, default 3)"),
		},
	},
	{
		name: "elnora_folders_get",
		group: "folders",
		description: "Get a Knowledge Base folder's details and breadcrumb path.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/{id}" }],
		cliCommands: ["folders.get"],
		shape: { folderId: uuid("Folder UUID") },
	},
	{
		name: "elnora_folders_files",
		group: "folders",
		description: "List files placed directly in a Knowledge Base folder.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/{id}/files" }],
		cliCommands: ["folders.files"],
		shape: {
			folderId: uuid("Folder UUID"),
			page: pageField,
			pageSize: z.number().int().min(1).max(100).default(50).describe("Results per page"),
		},
	},
	{
		name: "elnora_folders_fileCount",
		group: "folders",
		description: "Count files inside a folder subtree.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/{id}/file-count" }],
		cliCommands: ["folders.fileCount"],
		shape: { folderId: uuid("Folder UUID") },
	},
	{
		name: "elnora_folders_archived",
		group: "folders",
		description: "List archived Knowledge Base folders.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/archived" }],
		cliCommands: ["folders.archived"],
		shape: { limit: z.number().int().min(1).max(100).default(50).describe("Max archived folders") },
	},
	{
		name: "elnora_folders_create",
		group: "folders",
		description: "Create a Knowledge Base folder.",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/folders" }],
		cliCommands: ["folders.create"],
		shape: {
			name: z.string().min(1).max(255).describe("Folder name"),
			parentId: z.string().uuid().optional().describe("Parent folder UUID for nesting"),
		},
	},
	{
		name: "elnora_folders_rename",
		group: "folders",
		description: "Rename a folder.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [
			{ method: "PATCH", path: "/folders/{id}" },
			{ method: "PUT", path: "/folders/{id}" },
		],
		cliCommands: ["folders.rename"],
		shape: {
			folderId: uuid("Folder UUID"),
			name: z.string().min(1).max(255).describe("New name"),
			legacy: z.boolean().default(false).describe("Rename a legacy folder (PUT) instead of KB folder (PATCH)"),
		},
	},
	{
		name: "elnora_folders_move",
		group: "folders",
		description: "Move a folder to a new parent (or to root).",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [
			{ method: "PATCH", path: "/folders/{id}/move" },
			{ method: "PUT", path: "/folders/{id}/move" },
			{ method: "PATCH", path: "/folders/{id}" },
		],
		cliCommands: ["folders.move"],
		shape: {
			folderId: uuid("Folder UUID"),
			parentId: z.string().uuid().optional().describe("New parent folder UUID (omit for root)"),
			legacy: z.boolean().default(false).describe("Move a legacy folder instead of KB folder"),
		},
	},
	{
		name: "elnora_folders_copy",
		group: "folders",
		description: "Copy a folder and its contents into a destination folder.",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/folders/{id}/copy" }],
		cliCommands: ["folders.copy"],
		shape: {
			folderId: uuid("Source folder UUID"),
			destinationFolderId: uuid("Destination folder UUID"),
		},
	},
	{
		name: "elnora_folders_archive",
		group: "folders",
		description: "Archive a Knowledge Base folder.",
		scopes: ["files:write"],
		annotations: destructiveIdem,
		apiRoutes: [{ method: "POST", path: "/folders/{id}/archive" }],
		cliCommands: ["folders.archive"],
		shape: { folderId: uuid("Folder UUID") },
	},
	{
		name: "elnora_folders_restore",
		group: "folders",
		description: "Restore an archived Knowledge Base folder.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/folders/{id}/restore" }],
		cliCommands: ["folders.restore"],
		shape: { folderId: uuid("Folder UUID") },
	},
	{
		name: "elnora_folders_delete",
		group: "folders",
		description: "Remove a folder (archives KB folders; hard-deletes only when legacy=true).",
		scopes: ["files:write"],
		annotations: destructiveIdem,
		apiRoutes: [
			{ method: "POST", path: "/folders/{id}/archive" },
			{ method: "DELETE", path: "/folders/{id}" },
		],
		cliCommands: ["folders.delete"],
		shape: {
			folderId: uuid("Folder UUID"),
			legacy: z.boolean().default(false).describe("Hard-delete a legacy folder instead of archiving a KB folder"),
		},
	},
	{
		name: "elnora_folders_share",
		group: "folders",
		description: "Share a folder with a user or the whole organization (default role: editor).",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/folders/{id}/share" }],
		cliCommands: ["folders.share"],
		shape: {
			folderId: uuid("Folder UUID"),
			userId: z.number().int().positive().optional().describe("User ID (omit when using orgWide)"),
			orgWide: z.boolean().default(false).describe("Share with everyone in the organization"),
			role: z.enum(["viewer", "editor", "admin"]).default("editor").describe("Access role"),
		},
	},
	{
		name: "elnora_folders_unshare",
		group: "folders",
		description: "Revoke a folder share by its ACE ID.",
		scopes: ["files:write"],
		annotations: destructiveIdem,
		apiRoutes: [{ method: "DELETE", path: "/folders/{id}/share/{aceId}" }],
		cliCommands: ["folders.unshare"],
		shape: {
			folderId: uuid("Folder UUID"),
			aceId: uuid("Share ACE UUID"),
		},
	},
	{
		name: "elnora_folders_shares",
		group: "folders",
		description: "List shares directly granted on a folder.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/{id}/shares" }],
		cliCommands: ["folders.shares"],
		shape: { folderId: uuid("Folder UUID") },
	},
	{
		name: "elnora_folders_access",
		group: "folders",
		description: "Inspect effective ACL / permissions on a folder.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/{id}/access" }],
		cliCommands: ["folders.access"],
		shape: { folderId: uuid("Folder UUID") },
	},
	{
		name: "elnora_folders_breakInheritance",
		group: "folders",
		description: "Break ACL inheritance on a folder so it is governed only by explicit grants.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/folders/{id}/break-inheritance" }],
		cliCommands: ["folders.breakInheritance"],
		shape: { folderId: uuid("Folder UUID") },
	},
	{
		name: "elnora_folders_containedOverrides",
		group: "folders",
		description: "Inspect files inside a folder that have direct share overrides wider than the folder.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/{id}/contained-overrides" }],
		cliCommands: ["folders.containedOverrides"],
		shape: {
			folderId: uuid("Folder UUID"),
			narrowTo: z.enum(["private", "people"]).optional().describe("Optional planned narrowing mode"),
		},
	},
	{
		name: "elnora_folders_narrowCascade",
		group: "folders",
		description: "Cascade a folder sharing narrowing to listed contained files.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/folders/{id}/narrow-cascade" }],
		cliCommands: ["folders.narrowCascade"],
		shape: {
			folderId: uuid("Folder UUID"),
			fileIds: z.array(z.string().uuid()).min(1).max(200).describe("Contained file UUIDs to narrow"),
			narrowTo: z.enum(["private", "people"]).optional().describe("Target narrowing mode"),
		},
	},
	{
		name: "elnora_folders_sharingDrift",
		group: "folders",
		description: "Check Knowledge Base sharing drift across your organization.",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/folders/sharing-drift" }],
		cliCommands: ["folders.sharingDrift"],
		shape: {},
	},
	{
		name: "elnora_folders_upload",
		group: "folders",
		description: "Initiate a presigned upload directly into a specific KB folder.",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/folders/{id}/files/upload" }],
		cliCommands: ["folders.upload"],
		shape: {
			folderId: uuid("Folder UUID"),
			fileName: z.string().min(1).max(255).describe("Filename"),
			fileSizeBytes: z.number().int().min(1).max(104_857_600).describe("File size in bytes"),
			contentType: z.string().max(100).optional().describe("MIME type (auto-detected if omitted)"),
			taskId: z.string().uuid().optional().describe("Optional task UUID to link"),
		},
	},
	{
		name: "elnora_folders_uploadBatch",
		group: "folders",
		description: "Batch-initiate presigned uploads (up to 50 files) directly into a KB folder.",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/folders/{id}/files/upload/batch" }],
		cliCommands: ["folders.uploadBatch"],
		shape: {
			folderId: uuid("Folder UUID"),
			items: z
				.array(
					z.object({
						fileName: z.string().min(1).max(255),
						fileSizeBytes: z.number().int().min(1).max(104_857_600),
						contentType: z.string().max(100).optional(),
						taskId: z.string().uuid().optional(),
					}),
				)
				.min(1)
				.max(50)
				.describe("Files to initiate uploads for"),
		},
	},
	{
		name: "elnora_folders_ensureDrafts",
		group: "folders",
		description: "Ensure the caller's personal drafts folder exists and return its ID.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/folders/drafts-user" }],
		cliCommands: ["folders.ensureDrafts"],
		shape: {},
	},
	{
		name: "elnora_folders_ensureKb",
		group: "folders",
		description: "Ensure the caller's personal Knowledge Base landing folder exists and return its ID.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/folders/ensure-user-kb-folder" }],
		cliCommands: ["folders.ensureKb"],
		shape: {
			displayName: z.string().max(120).optional().describe("Optional display name for the personal KB folder"),
		},
	},
	{
		name: "elnora_folders_ensureTaskUploads",
		group: "folders",
		description: "Ensure the uploads folder for a specific task exists and return its ID.",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "POST", path: "/folders/uploads-task/{taskId}" }],
		cliCommands: ["folders.ensureTaskUploads"],
		shape: { taskId: uuid("Task UUID") },
	},

	// =========================================================================
	// KB Review Queue (3)
	// =========================================================================
	{
		name: "elnora_review_list",
		group: "review",
		description: "List the Knowledge Base review queue (auto-tidy proposals awaiting approval)",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/kb-review-items" }],
		cliCommands: ["review.list"],
		shape: {
			status: z
				.enum(["pending", "applied", "rejected", "all"])
				.default("pending")
				.describe("Filter by review status ('all' lists every state)"),
		},
	},
	{
		name: "elnora_review_approve",
		group: "review",
		description: "Approve a Knowledge Base review item, applying its proposed change",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/kb-review-items/{id}/approve" }],
		cliCommands: ["review.approve"],
		shape: { itemId: uuid("Review item ID") },
	},
	{
		name: "elnora_review_reject",
		group: "review",
		description: "Reject a Knowledge Base review item without applying its change",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/kb-review-items/{id}/reject" }],
		cliCommands: ["review.reject"],
		shape: { itemId: uuid("Review item ID") },
	},

	// =========================================================================
	// Search (4)
	// =========================================================================
	{
		name: "elnora_search_tasks",
		group: "search",
		description: "Search tasks by query",
		scopes: ["tasks:read", "messages:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/search/tasks" }],
		cliCommands: ["search.tasks"],
		shape: {
			query: z.string().min(1).max(1000).describe("Search query"),
			page: pageField,
			pageSize: pageSizeField,
		},
	},
	{
		name: "elnora_search_files",
		group: "search",
		description: "Search files by query",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/search/files" }],
		cliCommands: ["search.files"],
		shape: {
			query: z.string().min(1).max(1000).describe("Search query"),
			page: pageField,
			pageSize: pageSizeField,
		},
	},
	{
		name: "elnora_search_all",
		group: "search",
		description: "Search across all entities",
		scopes: ["tasks:read", "files:read", "messages:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/search" }],
		cliCommands: ["search.all"],
		shape: {
			query: z.string().min(1).max(1000).describe("Search query"),
			page: pageField,
			pageSize: pageSizeField,
		},
	},
	{
		name: "elnora_search_fileContent",
		group: "search",
		description: "Search within file contents",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/search/file-content" }],
		cliCommands: ["search.fileContent"],
		shape: {
			query: z.string().min(1).max(1000).describe("Search query (searches inside file content)"),
			page: pageField,
			pageSize: pageSizeField,
		},
	},

	// =========================================================================
	// Organization Library (5)
	// =========================================================================
	{
		name: "elnora_library_files",
		group: "library",
		description: "List files in the organization library",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations/{orgId}/library/files" }],
		cliCommands: ["library.files"],
		shape: {
			orgId: uuid("Organization UUID"),
			page: pageField,
			pageSize: pageSizeField,
		},
	},
	{
		name: "elnora_library_folders",
		group: "library",
		description: "List folders in the organization library",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations/{orgId}/library/folders" }],
		cliCommands: ["library.folders"],
		shape: { orgId: uuid("Organization UUID") },
	},
	{
		name: "elnora_library_createFolder",
		group: "library",
		description: "Create a folder in the organization library",
		scopes: ["files:write"],
		apiRoutes: [{ method: "POST", path: "/organizations/{orgId}/library/folders" }],
		cliCommands: ["library.createFolder"],
		shape: {
			orgId: uuid("Organization ID"),
			name: z.string().min(1).max(255).describe("Folder name"),
			parent: z.string().uuid().optional().describe("Parent folder ID"),
		},
	},
	{
		name: "elnora_library_renameFolder",
		group: "library",
		description: "Rename a folder in the organization library",
		scopes: ["files:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "PUT", path: "/organizations/{orgId}/library/folders/{id}" }],
		cliCommands: ["library.renameFolder"],
		shape: {
			orgId: uuid("Organization UUID"),
			folderId: uuid("Folder UUID"),
			name: z.string().min(1).max(255).describe("New name"),
		},
	},
	{
		name: "elnora_library_deleteFolder",
		group: "library",
		description: "Delete a folder from the organization library",
		scopes: ["files:write"],
		annotations: destructiveIdem,
		apiRoutes: [{ method: "DELETE", path: "/organizations/{orgId}/library/folders/{id}" }],
		cliCommands: ["library.deleteFolder"],
		shape: {
			orgId: uuid("Organization UUID"),
			folderId: uuid("Folder UUID"),
		},
	},

	// =========================================================================
	// Organizations 1:1 (12; elnora_orgs_export is in CONSOLIDATED_TOOL_SPECS)
	// =========================================================================
	{
		name: "elnora_orgs_list",
		group: "orgs",
		description:
			"List organization(s) visible to the active credential (scoped strictly to the active organization for machine credentials).",
		scopes: [],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations" }],
		cliCommands: ["orgs.list"],
		shape: {},
	},
	{
		name: "elnora_orgs_get",
		group: "orgs",
		description: "Get details of an organization.",
		scopes: ["orgs:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations/{id}" }],
		cliCommands: ["orgs.get"],
		shape: { orgId: uuid("Organization UUID") },
	},
	{
		name: "elnora_orgs_update",
		group: "orgs",
		description: "Update an organization's name or description.",
		scopes: ["orgs:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "PUT", path: "/organizations/{id}" }],
		cliCommands: ["orgs.update"],
		shape: {
			orgId: uuid("Organization UUID"),
			name: z.string().min(1).max(200).optional().describe("New name"),
			description: z.string().max(2000).optional().describe("New description"),
		},
	},
	{
		name: "elnora_orgs_members",
		group: "orgs",
		description: "List members of an organization.",
		scopes: ["orgs:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations/{id}/members" }],
		cliCommands: ["orgs.members"],
		shape: { orgId: uuid("Organization UUID") },
	},
	{
		name: "elnora_orgs_directory",
		group: "orgs",
		description: "Search the member directory of an organization (for sharing files/folders).",
		scopes: ["orgs:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations/{orgId}/members/directory" }],
		cliCommands: ["orgs.directory"],
		shape: {
			orgId: uuid("Organization UUID"),
			query: z.string().max(200).optional().describe("Optional name/email search filter"),
			q: z.string().max(200).optional().describe("Alias for query"),
		},
	},
	{
		name: "elnora_orgs_billing",
		group: "orgs",
		description: "Get billing status for an organization.",
		scopes: ["orgs:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations/{id}/billing-status" }],
		cliCommands: ["orgs.billing"],
		shape: { orgId: uuid("Organization UUID") },
	},
	{
		name: "elnora_orgs_setDefault",
		group: "orgs",
		description: "Set an organization as your default.",
		scopes: ["orgs:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "PUT", path: "/organizations/{id}/set-default" }],
		cliCommands: ["orgs.setDefault"],
		shape: { orgId: uuid("Organization UUID") },
	},
	{
		name: "elnora_orgs_invitations",
		group: "orgs",
		description: "List pending invitations for an organization.",
		scopes: ["orgs:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations/{orgId}/invitations" }],
		cliCommands: ["orgs.invitations"],
		shape: { orgId: uuid("Organization UUID") },
	},
	{
		name: "elnora_orgs_invitationInfo",
		group: "orgs",
		description: "Inspect a pending organization invitation by token.",
		scopes: [],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/invitations/{token}" }],
		cliCommands: ["orgs.invitationInfo"],
		shape: { token: invitationTokenSchema },
	},
	{
		name: "elnora_orgs_files",
		group: "orgs",
		description: "List organization-wide files (admin view).",
		scopes: ["files:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations/{orgId}/files" }],
		cliCommands: ["orgs.files"],
		shape: {
			orgId: uuid("Organization UUID"),
			page: pageField,
			pageSize: pageSizeField,
		},
	},
	{
		name: "elnora_orgs_setAutotidy",
		group: "orgs",
		description: "Configure Knowledge Base auto-tidy settings for an organization.",
		scopes: ["orgs:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "PATCH", path: "/organizations/{orgId}/kb-autotidy" }],
		cliCommands: ["orgs.setAutotidy"],
		shape: {
			orgId: uuid("Organization UUID"),
			enabled: z.boolean().describe("Enable or disable KB auto-tidy"),
		},
	},
	{
		name: "elnora_orgs_sso",
		group: "orgs",
		description:
			"Read SSO configuration status for an organization (mutations require a signed-in human browser session).",
		scopes: ["orgs:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations/{orgId}/sso" }],
		cliCommands: ["orgs.sso"],
		shape: { orgId: uuid("Organization UUID") },
	},

	// =========================================================================
	// Account (4)
	// =========================================================================
	{
		name: "elnora_account_get",
		group: "account",
		description: "Get account details for your user.",
		scopes: ["account:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/account/user/{id}" }],
		cliCommands: ["account.get"],
		shape: { userId: z.number().int().describe("User numeric ID") },
	},
	{
		name: "elnora_account_update",
		group: "account",
		description: "Update firstName or lastName on your account.",
		scopes: ["account:write"],
		annotations: writeIdem,
		apiRoutes: [{ method: "PUT", path: "/account/user/{id}" }],
		cliCommands: ["account.update"],
		shape: {
			userId: z.number().int().describe("User numeric ID"),
			firstName: z.string().max(100).optional().describe("First name"),
			lastName: z.string().max(100).optional().describe("Last name"),
		},
	},
	{
		name: "elnora_account_agreements",
		group: "account",
		description: "List user legal agreements and acceptance status.",
		scopes: ["account:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/userAgreement/userAgreements" }],
		cliCommands: ["account.agreements"],
		shape: {},
	},
	{
		name: "elnora_account_acceptTerms",
		group: "account",
		description: "Accept a user agreement / terms of service document version.",
		scopes: ["account:write"],
		apiRoutes: [{ method: "POST", path: "/userAgreement/userAgreement" }],
		cliCommands: ["account.acceptTerms"],
		shape: {
			documentVersionId: z.string().min(1).max(255).describe("Document version ID to accept"),
		},
	},

	// =========================================================================
	// API Keys (2, read-only)
	// =========================================================================
	{
		name: "elnora_api-keys_list",
		group: "api-keys",
		description: "List API key metadata and granted scopes for your account (never returns key secrets).",
		scopes: ["api-keys:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/api-keys" }],
		cliCommands: ["api-keys.list"],
		shape: {},
	},
	{
		name: "elnora_api-keys_getPolicy",
		group: "api-keys",
		description: "Get the organization's API key creation policy.",
		scopes: ["api-keys:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/api-keys/policy" }],
		cliCommands: ["api-keys.getPolicy"],
		shape: {},
	},

	// =========================================================================
	// Audit (1, read-only)
	// =========================================================================
	{
		name: "elnora_audit_list",
		group: "audit",
		description: "List audit log entries for an organization",
		scopes: ["audit:read"],
		annotations: readOnly,
		apiRoutes: [{ method: "GET", path: "/organizations/{orgId}/audit-log" }],
		cliCommands: ["audit.list"],
		shape: {
			orgId: uuid("Organization UUID"),
			page: pageField,
			pageSize: pageSizeField,
			action: z.string().min(1).max(200).optional().describe("Filter by action type"),
			userId: z.string().min(1).optional().describe("Filter by user ID"),
		},
	},

	// =========================================================================
	// Feedback (1)
	// =========================================================================
	{
		name: "elnora_feedback_submit",
		group: "feedback",
		description: "Submit feedback",
		scopes: ["feedback:write"],
		apiRoutes: [{ method: "POST", path: "/feedback" }],
		cliCommands: ["feedback.submit"],
		shape: {
			title: z.string().min(1).max(200).describe("Feedback title"),
			description: z.string().min(1).max(5000).describe("Detailed description"),
		},
	},

	// =========================================================================
	// Protocols (1, aggregate)
	// =========================================================================
	{
		name: "elnora_protocols_generate",
		group: "protocols",
		description:
			"Generate a bioprotocol — creates a task and sends the description in one call. Returns the task and the queued user message; poll elnora_tasks_get and elnora_tasks_messages until the assistant reply completes.",
		scopes: ["tasks:write", "messages:write"],
		apiRoutes: [
			{ method: "POST", path: "/tasks" },
			{ method: "POST", path: "/tasks/{id}/messages" },
		],
		cliCommands: ["protocols.generate"],
		shape: {
			description: z.string().min(10).max(5000).describe("Protocol description"),
			title: z.string().max(200).optional().describe("Task title (defaults to first 100 chars of description)"),
		},
	},
];
