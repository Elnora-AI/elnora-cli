/**
 * Consolidated domain action MCP tool specifications (10 tools covering 95 actions).
 *
 * Each consolidated tool exposes a flat `z.object` `inputSchema` (zero top-level `oneOf`
 * or `z.discriminatedUnion` so every LLM provider and ATIF-v1.7 harness accepts it cleanly)
 * alongside strict per-action `actionShapes` for dispatch-time validation.
 */

import { z } from "zod";
import { BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS, type RawToolSpec } from "./catalog-types.js";

const slugSchema = z
	.string()
	.min(1)
	.max(120)
	.regex(/^[A-Za-z0-9._-]+$/);

const connIdSchema = z
	.string()
	.min(1)
	.max(128)
	.regex(/^[A-Za-z0-9._:-]+$/);

const usageFilterFields = {
	range: z.string().max(40).optional().describe("Preset window (today, last_7_days, last_30_days, this_month, etc.)"),
	from: z.string().max(40).optional().describe("ISO-8601 start date/time"),
	to: z.string().max(40).optional().describe("ISO-8601 end date/time"),
	granularity: z.string().max(20).optional().describe("Bucket granularity (auto/hour/day/week/month/none)"),
	by: z
		.string()
		.max(60)
		.optional()
		.describe("Grouping dimension for query/activity (model/service/member/category/task)"),
	groupBy: z.string().max(60).optional().describe("Grouping dimension (summary) or alias for 'by'"),
	metric: z.string().max(40).optional().describe("Ranking metric (credits_used/calls/input_tokens/output_tokens/etc.)"),
	model: z.string().max(120).optional().describe("Filter by model ID"),
	provider: z.string().max(60).optional().describe("Filter by provider"),
	category: z.string().max(60).optional().describe("Filter by usage category"),
	userId: z.number().int().positive().optional().describe("Filter by user ID"),
};

const bulkUploadItemSchema = z.object({
	fileName: z.string().min(1).max(255),
	content: z.string().min(1),
	encoding: z.enum(["utf8", "base64"]).default("utf8"),
	contentType: z.string().max(100).optional(),
	folderId: z.string().uuid().optional(),
	taskId: z.string().uuid().optional(),
});

const bulkConcurrencyField = z
	.number()
	.int()
	.min(1)
	.max(10)
	.default(5)
	.describe("Max parallel requests (1-10, default 5)");

export const CONSOLIDATED_TOOL_SPECS: readonly RawToolSpec[] = [
	// 1. Organization compliance exports (3 actions)
	{
		name: "elnora_orgs_export",
		group: "orgs",
		description:
			"Request, check status, or download a compliance data export for an organization (requires orgs:export).",
		scopes: ["orgs:export"],
		actionScopes: {
			request: ["orgs:export"],
			status: ["orgs:export"],
			download: ["orgs:export"],
		},
		maxOutputChars: BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS,
		maxOutputCharsActions: ["download"],
		apiRoutes: [
			{ method: "POST", path: "/organizations/{orgId}/exports" },
			{ method: "GET", path: "/organizations/{orgId}/exports/{jobId}" },
			{ method: "GET", path: "/organizations/{orgId}/exports/{jobId}/download" },
		],
		actionApiRoutes: {
			request: [{ method: "POST", path: "/organizations/{orgId}/exports" }],
			status: [{ method: "GET", path: "/organizations/{orgId}/exports/{jobId}" }],
			download: [{ method: "GET", path: "/organizations/{orgId}/exports/{jobId}/download" }],
		},
		cliCommands: ["orgs.exportRequest", "orgs.exportStatus", "orgs.exportDownload"],
		shape: {
			action: z.enum(["request", "status", "download"]).describe("Export action"),
			orgId: z.string().uuid().describe("Organization UUID"),
			jobId: z.string().uuid().optional().describe("Export job UUID (required for status and download)"),
			reason: z.string().max(500).optional().describe("Audit reason for requesting/downloading the export"),
		},
		actionShapes: {
			request: {
				orgId: z.string().uuid().describe("Organization UUID"),
				reason: z.string().max(500).optional().describe("Audit reason for requesting the export"),
			},
			status: {
				orgId: z.string().uuid().describe("Organization UUID"),
				jobId: z.string().uuid().describe("Export job UUID"),
			},
			download: {
				orgId: z.string().uuid().describe("Organization UUID"),
				jobId: z.string().uuid().describe("Export job UUID"),
				reason: z.string().max(500).optional().describe("Audit reason for downloading the export"),
			},
		},
	},

	// 2. Routines (10 actions)
	{
		name: "elnora_routines",
		group: "routines",
		description:
			"Manage scheduled and command routines. Actions: list, get, versions, orgList (routines:read); create, update, delete, runNow, orgSetEnabled, takeOver (routines:write).",
		scopes: ["routines:read"],
		actionScopes: {
			list: ["routines:read"],
			get: ["routines:read"],
			versions: ["routines:read"],
			orgList: ["routines:read"],
			create: ["routines:write"],
			update: ["routines:write"],
			delete: ["routines:write"],
			runNow: ["routines:write"],
			orgSetEnabled: ["routines:write"],
			takeOver: ["routines:write"],
		},
		apiRoutes: [
			{ method: "GET", path: "/routines" },
			{ method: "POST", path: "/routines" },
			{ method: "GET", path: "/routines/{id}" },
			{ method: "PATCH", path: "/routines/{id}" },
			{ method: "DELETE", path: "/routines/{id}" },
			{ method: "POST", path: "/routines/{id}/run-now" },
			{ method: "GET", path: "/routines/{id}/versions" },
			{ method: "GET", path: "/routines/organization" },
			{ method: "PUT", path: "/routines/organization" },
			{ method: "POST", path: "/routines/{id}/take-over" },
		],
		actionApiRoutes: {
			list: [{ method: "GET", path: "/routines" }],
			get: [{ method: "GET", path: "/routines/{id}" }],
			create: [{ method: "POST", path: "/routines" }],
			update: [{ method: "PATCH", path: "/routines/{id}" }],
			delete: [{ method: "DELETE", path: "/routines/{id}" }],
			runNow: [{ method: "POST", path: "/routines/{id}/run-now" }],
			versions: [{ method: "GET", path: "/routines/{id}/versions" }],
			orgList: [{ method: "GET", path: "/routines/organization" }],
			orgSetEnabled: [{ method: "PUT", path: "/routines/organization" }],
			takeOver: [{ method: "POST", path: "/routines/{id}/take-over" }],
		},
		cliCommands: [
			"routines.list",
			"routines.get",
			"routines.create",
			"routines.update",
			"routines.delete",
			"routines.runNow",
			"routines.versions",
			"routines.orgList",
			"routines.orgSetEnabled",
			"routines.takeOver",
		],
		shape: {
			action: z
				.enum([
					"list",
					"get",
					"create",
					"update",
					"delete",
					"runNow",
					"versions",
					"orgList",
					"orgSetEnabled",
					"takeOver",
				])
				.describe("Operation to perform"),
			routineId: z
				.string()
				.uuid()
				.optional()
				.describe("Routine UUID (for get, update, delete, runNow, versions, takeOver)"),
			name: z.string().min(1).max(120).optional().describe("Routine name (create/update)"),
			instructions: z.string().min(1).max(4000).optional().describe("Routine instructions / prompt (create/update)"),
			triggerKind: z.enum(["time", "command"]).optional().describe("Trigger kind: time (default) or command (create)"),
			cronExpression: z
				.string()
				.max(100)
				.optional()
				.describe("5-field cron expression for time routines (create/update)"),
			timezone: z.string().max(64).optional().describe("IANA timezone identifier (create/update)"),
			status: z.string().max(40).optional().describe("Status (update, e.g. active/paused)"),
			commandName: z.string().max(64).optional().describe("Slash command name for command routines"),
			commandHint: z.string().max(100).optional().describe("Short command hint"),
			enabled: z.boolean().optional().describe("Enable/disable org routines (orgSetEnabled)"),
			version: z.number().int().min(1).optional().describe("Specific version number (versions)"),
			page: z.number().int().min(1).default(1).describe("Page number (list/orgList)"),
			pageSize: z.number().int().min(1).max(100).default(25).describe("Page size (list/orgList)"),
		},
		actionShapes: {
			list: {
				page: z.number().int().min(1).default(1),
				pageSize: z.number().int().min(1).max(100).default(25),
			},
			get: { routineId: z.string().uuid() },
			create: {
				name: z.string().min(1).max(120),
				instructions: z.string().min(1).max(4000),
				triggerKind: z.enum(["time", "command"]).optional(),
				cronExpression: z.string().max(100).optional(),
				timezone: z.string().max(64).optional(),
				commandName: z.string().max(64).optional(),
				commandHint: z.string().max(100).optional(),
			},
			update: {
				routineId: z.string().uuid(),
				name: z.string().min(1).max(120).optional(),
				instructions: z.string().min(1).max(4000).optional(),
				cronExpression: z.string().max(100).optional(),
				timezone: z.string().max(64).optional(),
				status: z.string().max(40).optional(),
				commandName: z.string().max(64).optional(),
				commandHint: z.string().max(100).optional(),
			},
			delete: { routineId: z.string().uuid() },
			runNow: { routineId: z.string().uuid() },
			versions: {
				routineId: z.string().uuid(),
				version: z.number().int().min(1).optional(),
			},
			orgList: {
				page: z.number().int().min(1).default(1),
				pageSize: z.number().int().min(1).max(100).default(25),
			},
			orgSetEnabled: { enabled: z.boolean() },
			takeOver: { routineId: z.string().uuid() },
		},
	},

	// 3. Skills & workflows (9 actions)
	{
		name: "elnora_skills",
		group: "skills",
		description:
			"Manage personal and organization skills/workflows. Actions: list, get, members, memberGet (skills:read); update, restore, publish, memberPublish, delete (skills:write).",
		scopes: ["skills:read"],
		actionScopes: {
			list: ["skills:read"],
			get: ["skills:read"],
			members: ["skills:read"],
			memberGet: ["skills:read"],
			update: ["skills:write"],
			restore: ["skills:write"],
			publish: ["skills:write"],
			memberPublish: ["skills:write"],
			delete: ["skills:write"],
		},
		apiRoutes: [
			{ method: "GET", path: "/skills" },
			{ method: "GET", path: "/skills/{scope}/{slug}" },
			{ method: "PATCH", path: "/skills/{scope}/{slug}" },
			{ method: "DELETE", path: "/skills/{scope}/{slug}" },
			{ method: "POST", path: "/skills/{scope}/{slug}/restore" },
			{ method: "POST", path: "/skills/user/{slug}/publish" },
			{ method: "GET", path: "/skills/members" },
			{ method: "GET", path: "/skills/members/{userId}/{slug}" },
			{ method: "POST", path: "/skills/members/{userId}/{slug}/publish" },
		],
		actionApiRoutes: {
			list: [{ method: "GET", path: "/skills" }],
			get: [{ method: "GET", path: "/skills/{scope}/{slug}" }],
			update: [{ method: "PATCH", path: "/skills/{scope}/{slug}" }],
			restore: [{ method: "POST", path: "/skills/{scope}/{slug}/restore" }],
			publish: [{ method: "POST", path: "/skills/user/{slug}/publish" }],
			delete: [{ method: "DELETE", path: "/skills/{scope}/{slug}" }],
			members: [{ method: "GET", path: "/skills/members" }],
			memberGet: [{ method: "GET", path: "/skills/members/{userId}/{slug}" }],
			memberPublish: [{ method: "POST", path: "/skills/members/{userId}/{slug}/publish" }],
		},
		cliCommands: [
			"skills.list",
			"skills.get",
			"skills.update",
			"skills.restore",
			"skills.publish",
			"skills.delete",
			"skills.members",
			"skills.memberGet",
			"skills.memberPublish",
		],
		shape: {
			action: z
				.enum(["list", "get", "update", "restore", "publish", "delete", "members", "memberGet", "memberPublish"])
				.describe("Operation to perform"),
			scope: z
				.enum(["user", "org"])
				.default("user")
				.describe("Skill scope: user or org (for list, get, update, restore, delete)"),
			slug: slugSchema
				.optional()
				.describe("Skill slug (required for get, update, restore, publish, delete, memberGet, memberPublish)"),
			userId: z.number().int().positive().optional().describe("Member user ID (required for memberGet, memberPublish)"),
			name: z.string().max(64).optional().describe("Updated display name (update)"),
			description: z.string().max(250).optional().describe("Updated description (update)"),
			instructions: z.string().max(20_000).optional().describe("Updated markdown instructions (update)"),
			params: z.record(z.string(), z.unknown()).optional().describe("Parameter defaults map (update)"),
			checks: z.array(z.record(z.string(), z.unknown())).max(50).optional().describe("Quality checks array (update)"),
			version: z.number().int().min(1).max(100_000).optional().describe("Version number to restore (restore)"),
			note: z.string().max(200).optional().describe("Change note (update/restore)"),
		},
		actionShapes: {
			list: { scope: z.enum(["user", "org"]).default("user") },
			get: { scope: z.enum(["user", "org"]).default("user"), slug: slugSchema },
			update: {
				scope: z.enum(["user", "org"]).default("user"),
				slug: slugSchema,
				name: z.string().max(64).optional(),
				description: z.string().max(250).optional(),
				instructions: z.string().max(20_000).optional(),
				params: z.record(z.string(), z.unknown()).optional(),
				checks: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
				note: z.string().max(200).optional(),
			},
			restore: {
				scope: z.enum(["user", "org"]).default("user"),
				slug: slugSchema,
				version: z.number().int().min(1).max(100_000),
				note: z.string().max(200).optional(),
			},
			publish: { slug: slugSchema },
			delete: { scope: z.enum(["user", "org"]).default("user"), slug: slugSchema },
			members: {},
			memberGet: { userId: z.number().int().positive(), slug: slugSchema },
			memberPublish: { userId: z.number().int().positive(), slug: slugSchema },
		},
	},

	// 4. Credits, Usage Ledger, Saved Views & Limits (26 actions)
	{
		name: "elnora_credits_usage",
		group: "usage",
		description:
			"Inspect credits, billing status, spend limits, usage ledger/activity/CSV exports (usage:read) and manage saved usage views (usage:write).",
		scopes: ["usage:read"],
		actionScopes: {
			balance: ["usage:read"],
			notice: ["usage:read"],
			orders: ["usage:read"],
			topUpOptions: ["usage:read"],
			billingDetails: ["usage:read"],
			autoTopUp: ["usage:read"],
			summary: ["usage:read"],
			events: ["usage:read"],
			eventsCsv: ["usage:read"],
			query: ["usage:read"],
			queryCsv: ["usage:read"],
			activity: ["usage:read"],
			activityCsv: ["usage:read"],
			activityRow: ["usage:read"],
			myQuery: ["usage:read"],
			myQueryCsv: ["usage:read"],
			myActivity: ["usage:read"],
			myActivityCsv: ["usage:read"],
			myActivityRow: ["usage:read"],
			money: ["usage:read"],
			views: ["usage:read"],
			limits: ["usage:read"],
			myLimits: ["usage:read"],
			createView: ["usage:write"],
			updateView: ["usage:write"],
			deleteView: ["usage:write"],
		},
		maxOutputChars: BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS,
		maxOutputCharsActions: ["eventsCsv", "queryCsv", "activityCsv", "myQueryCsv", "myActivityCsv"],
		apiRoutes: [
			{ method: "GET", path: "/credits/balance" },
			{ method: "GET", path: "/credits/notice" },
			{ method: "GET", path: "/credits/orders" },
			{ method: "GET", path: "/credits/top-up-options" },
			{ method: "GET", path: "/credits/billing-details" },
			{ method: "GET", path: "/credits/auto-top-up" },
			{ method: "GET", path: "/usage/summary" },
			{ method: "GET", path: "/usage/events" },
			{ method: "GET", path: "/usage/events.csv" },
			{ method: "GET", path: "/usage/query" },
			{ method: "GET", path: "/usage/query.csv" },
			{ method: "GET", path: "/usage/activity" },
			{ method: "GET", path: "/usage/activity.csv" },
			{ method: "GET", path: "/usage/activity/{id}" },
			{ method: "GET", path: "/usage/me/query" },
			{ method: "GET", path: "/usage/me/query.csv" },
			{ method: "GET", path: "/usage/me/activity" },
			{ method: "GET", path: "/usage/me/activity.csv" },
			{ method: "GET", path: "/usage/me/activity/{id}" },
			{ method: "GET", path: "/usage/money" },
			{ method: "GET", path: "/usage/views" },
			{ method: "POST", path: "/usage/views" },
			{ method: "PUT", path: "/usage/views/{id}" },
			{ method: "DELETE", path: "/usage/views/{id}" },
			{ method: "GET", path: "/limits" },
			{ method: "GET", path: "/limits/me" },
		],
		actionApiRoutes: {
			balance: [{ method: "GET", path: "/credits/balance" }],
			notice: [{ method: "GET", path: "/credits/notice" }],
			orders: [{ method: "GET", path: "/credits/orders" }],
			topUpOptions: [{ method: "GET", path: "/credits/top-up-options" }],
			billingDetails: [{ method: "GET", path: "/credits/billing-details" }],
			autoTopUp: [{ method: "GET", path: "/credits/auto-top-up" }],
			summary: [{ method: "GET", path: "/usage/summary" }],
			events: [{ method: "GET", path: "/usage/events" }],
			eventsCsv: [{ method: "GET", path: "/usage/events.csv" }],
			query: [{ method: "GET", path: "/usage/query" }],
			queryCsv: [{ method: "GET", path: "/usage/query.csv" }],
			activity: [{ method: "GET", path: "/usage/activity" }],
			activityCsv: [{ method: "GET", path: "/usage/activity.csv" }],
			activityRow: [{ method: "GET", path: "/usage/activity/{id}" }],
			myQuery: [{ method: "GET", path: "/usage/me/query" }],
			myQueryCsv: [{ method: "GET", path: "/usage/me/query.csv" }],
			myActivity: [{ method: "GET", path: "/usage/me/activity" }],
			myActivityCsv: [{ method: "GET", path: "/usage/me/activity.csv" }],
			myActivityRow: [{ method: "GET", path: "/usage/me/activity/{id}" }],
			money: [{ method: "GET", path: "/usage/money" }],
			views: [{ method: "GET", path: "/usage/views" }],
			createView: [{ method: "POST", path: "/usage/views" }],
			updateView: [{ method: "PUT", path: "/usage/views/{id}" }],
			deleteView: [{ method: "DELETE", path: "/usage/views/{id}" }],
			limits: [{ method: "GET", path: "/limits" }],
			myLimits: [{ method: "GET", path: "/limits/me" }],
		},
		cliCommands: [
			"credits.balance",
			"credits.notice",
			"credits.orders",
			"credits.topUpOptions",
			"credits.billingDetails",
			"credits.autoTopUp",
			"usage.summary",
			"usage.events",
			"usage.eventsCsv",
			"usage.query",
			"usage.queryCsv",
			"usage.activity",
			"usage.activityCsv",
			"usage.activityRow",
			"usage.meQuery",
			"usage.meQueryCsv",
			"usage.meActivity",
			"usage.meActivityCsv",
			"usage.meActivityRow",
			"usage.money",
			"usage.views",
			"usage.createView",
			"usage.updateView",
			"usage.deleteView",
			"limits.get",
			"limits.me",
		],
		shape: {
			action: z
				.enum([
					"balance",
					"notice",
					"orders",
					"topUpOptions",
					"billingDetails",
					"autoTopUp",
					"summary",
					"events",
					"eventsCsv",
					"query",
					"queryCsv",
					"activity",
					"activityCsv",
					"activityRow",
					"myQuery",
					"myQueryCsv",
					"myActivity",
					"myActivityCsv",
					"myActivityRow",
					"money",
					"views",
					"createView",
					"updateView",
					"deleteView",
					"limits",
					"myLimits",
				])
				.describe("Operation to perform"),
			id: z.string().uuid().optional().describe("Activity row UUID or saved view UUID"),
			...usageFilterFields,
			cursor: z.string().max(200).optional().describe("Pagination cursor"),
			limit: z.number().int().min(1).max(200).optional().describe("Max rows"),
			name: z.string().max(120).optional().describe("Saved view name (createView/updateView)"),
			querySpec: z
				.record(z.string(), z.unknown())
				.optional()
				.describe(
					"Saved view UsageQueryRequest JSON (keys: range, from, to, tz, granularity, metric, by, thenBy, top, compare, model, category)",
				),
			shared: z.boolean().optional().describe("Share saved view with org (createView/updateView)"),
			position: z.number().int().optional().describe("Display order (createView/updateView)"),
		},
		actionShapes: {
			balance: {},
			notice: {},
			orders: { limit: z.number().int().min(1).max(200).optional() },
			topUpOptions: {},
			billingDetails: {},
			autoTopUp: {},
			summary: {
				from: usageFilterFields.from,
				to: usageFilterFields.to,
				granularity: usageFilterFields.granularity,
				groupBy: usageFilterFields.groupBy,
			},
			events: {
				from: usageFilterFields.from,
				to: usageFilterFields.to,
				cursor: z.string().max(200).optional(),
				limit: z.number().int().min(1).max(200).optional(),
			},
			eventsCsv: {
				from: usageFilterFields.from,
				to: usageFilterFields.to,
			},
			query: usageFilterFields,
			queryCsv: usageFilterFields,
			activity: {
				...usageFilterFields,
				cursor: z.string().max(200).optional(),
				limit: z.number().int().min(1).max(200).optional(),
			},
			activityCsv: usageFilterFields,
			activityRow: { id: z.string().uuid() },
			myQuery: usageFilterFields,
			myQueryCsv: usageFilterFields,
			myActivity: {
				...usageFilterFields,
				cursor: z.string().max(200).optional(),
				limit: z.number().int().min(1).max(200).optional(),
			},
			myActivityCsv: usageFilterFields,
			myActivityRow: { id: z.string().uuid() },
			money: {},
			views: {},
			createView: {
				name: z.string().min(1).max(120),
				querySpec: z.record(z.string(), z.unknown()).optional(),
				shared: z.boolean().optional(),
				position: z.number().int().optional(),
			},
			updateView: {
				id: z.string().uuid(),
				name: z.string().min(1).max(120).optional(),
				querySpec: z.record(z.string(), z.unknown()).optional(),
				shared: z.boolean().optional(),
				position: z.number().int().optional(),
			},
			deleteView: { id: z.string().uuid() },
			limits: {},
			myLimits: {},
		},
	},

	// 5. Knowledge Sources (8 actions)
	{
		name: "elnora_sources",
		group: "sources",
		description:
			"Manage external Knowledge Sources (SharePoint, OneDrive, Google Drive sync). Actions: list, items (sources:read); create, update, sync, stop, recover, delete (sources:write).",
		scopes: ["sources:read"],
		actionScopes: {
			list: ["sources:read"],
			items: ["sources:read"],
			create: ["sources:write"],
			update: ["sources:write"],
			sync: ["sources:write"],
			stop: ["sources:write"],
			recover: ["sources:write"],
			delete: ["sources:write"],
		},
		apiRoutes: [
			{ method: "GET", path: "/knowledge-sources" },
			{ method: "POST", path: "/knowledge-sources" },
			{ method: "GET", path: "/knowledge-sources/{id}/items" },
			{ method: "PATCH", path: "/knowledge-sources/{id}" },
			{ method: "DELETE", path: "/knowledge-sources/{id}" },
			{ method: "POST", path: "/knowledge-sources/{id}/sync" },
			{ method: "POST", path: "/knowledge-sources/{id}/stop" },
			{ method: "POST", path: "/knowledge-sources/{id}/recover" },
		],
		actionApiRoutes: {
			list: [{ method: "GET", path: "/knowledge-sources" }],
			items: [{ method: "GET", path: "/knowledge-sources/{id}/items" }],
			create: [{ method: "POST", path: "/knowledge-sources" }],
			update: [{ method: "PATCH", path: "/knowledge-sources/{id}" }],
			sync: [{ method: "POST", path: "/knowledge-sources/{id}/sync" }],
			stop: [{ method: "POST", path: "/knowledge-sources/{id}/stop" }],
			recover: [{ method: "POST", path: "/knowledge-sources/{id}/recover" }],
			delete: [{ method: "DELETE", path: "/knowledge-sources/{id}" }],
		},
		cliCommands: [
			"sources.list",
			"sources.items",
			"sources.create",
			"sources.update",
			"sources.sync",
			"sources.stop",
			"sources.recover",
			"sources.delete",
		],
		shape: {
			action: z
				.enum(["list", "items", "create", "update", "sync", "stop", "recover", "delete"])
				.describe("Operation to perform"),
			sourceId: z
				.string()
				.uuid()
				.optional()
				.describe("Knowledge source UUID (for items, update, sync, stop, recover, delete)"),
			connectionId: z.string().max(128).optional().describe("Connected storage connection ID (create)"),
			link: z.string().max(2000).optional().describe("Folder/library share URL (create)"),
			ownDrive: z.boolean().optional().describe("Connect caller's own drive instead of a pasted link (create)"),
			scope: z.enum(["user", "org"]).optional().describe("Source visibility scope: user or org (create)"),
			enabled: z.boolean().optional().describe("Enable or pause sync (update)"),
			status: z.string().max(40).optional().describe("Item status filter (items)"),
			limit: z.number().int().min(1).max(200).default(100).describe("Max items (items)"),
			offset: z.number().int().min(0).default(0).describe("Offset (items)"),
		},
		actionShapes: {
			list: {},
			items: {
				sourceId: z.string().uuid(),
				status: z.string().max(40).optional(),
				limit: z.number().int().min(1).max(200).default(100),
				offset: z.number().int().min(0).default(0),
			},
			create: {
				connectionId: z.string().min(1).max(128),
				link: z.string().max(2000).optional(),
				ownDrive: z.boolean().optional(),
				scope: z.enum(["user", "org"]).optional(),
			},
			update: {
				sourceId: z.string().uuid(),
				enabled: z.boolean(),
			},
			sync: { sourceId: z.string().uuid() },
			stop: { sourceId: z.string().uuid() },
			recover: { sourceId: z.string().uuid() },
			delete: { sourceId: z.string().uuid() },
		},
	},

	// 6. Connections, Providers & Slack Status (11 actions)
	{
		name: "elnora_connections",
		group: "connections",
		description:
			"Inspect provider catalog, MCP connections, and Slack status (connections:read) or manage your personal (scope='user') MCP connections (connections:write).",
		scopes: ["connections:read"],
		actionScopes: {
			providers: ["connections:read"],
			registry: ["connections:read"],
			inventory: ["connections:read"],
			list: ["connections:read"],
			slack: ["connections:read"],
			create: ["connections:write"],
			update: ["connections:write"],
			setEnabled: ["connections:write"],
			setDefault: ["connections:write"],
			probe: ["connections:write"],
			delete: ["connections:write"],
		},
		apiRoutes: [
			{ method: "GET", path: "/providers" },
			{ method: "GET", path: "/connections/registry" },
			{ method: "GET", path: "/mcp/connections/inventory" },
			{ method: "GET", path: "/mcp/connections" },
			{ method: "POST", path: "/mcp/connections" },
			{ method: "PATCH", path: "/mcp/connections/{id}" },
			{ method: "DELETE", path: "/mcp/connections/{id}" },
			{ method: "POST", path: "/mcp/connections/{id}/enabled" },
			{ method: "POST", path: "/mcp/connections/{id}/default" },
			{ method: "POST", path: "/mcp/connections/{id}/probe" },
			{ method: "GET", path: "/integrations/slack" },
		],
		actionApiRoutes: {
			providers: [{ method: "GET", path: "/providers" }],
			registry: [{ method: "GET", path: "/connections/registry" }],
			inventory: [{ method: "GET", path: "/mcp/connections/inventory" }],
			list: [{ method: "GET", path: "/mcp/connections" }],
			slack: [{ method: "GET", path: "/integrations/slack" }],
			create: [{ method: "POST", path: "/mcp/connections" }],
			update: [{ method: "PATCH", path: "/mcp/connections/{id}" }],
			setEnabled: [{ method: "POST", path: "/mcp/connections/{id}/enabled" }],
			setDefault: [{ method: "POST", path: "/mcp/connections/{id}/default" }],
			probe: [{ method: "POST", path: "/mcp/connections/{id}/probe" }],
			delete: [{ method: "DELETE", path: "/mcp/connections/{id}" }],
		},
		cliCommands: [
			"connections.providers",
			"connections.registry",
			"connections.inventory",
			"connections.list",
			"connections.slack",
			"connections.create",
			"connections.update",
			"connections.setEnabled",
			"connections.setDefault",
			"connections.probe",
			"connections.delete",
		],
		shape: {
			action: z
				.enum([
					"providers",
					"registry",
					"inventory",
					"list",
					"slack",
					"create",
					"update",
					"setEnabled",
					"setDefault",
					"probe",
					"delete",
				])
				.describe("Operation to perform"),
			connectionId: connIdSchema.optional().describe("Connection ID (update, setEnabled, setDefault, probe, delete)"),
			scope: z
				.enum(["all", "user", "org"])
				.default("user")
				.describe("Scope: all/user/org for list; machine writes are restricted to 'user'"),
			includeArchived: z.boolean().default(false).describe("Include archived connections (list)"),
			q: z
				.string()
				.max(120)
				.optional()
				.describe("Optional case-insensitive filter on provider id/name/description (registry)"),
			category: z.string().max(80).optional().describe("Optional category filter (registry)"),
			name: z.string().max(120).optional().describe("Connection display name (create/update)"),
			url: z.string().max(2000).optional().describe("HTTPS MCP endpoint URL (create/update)"),
			transport: z.string().max(40).optional().describe("Transport (default streamable_http)"),
			headers: z.record(z.string(), z.string()).optional().describe("Non-secret custom headers (create/update)"),
			allowedTools: z.array(z.string().max(120)).max(200).optional().describe("Optional allowlist of MCP tool names"),
			secretId: z.string().max(128).optional().describe("Saved secret ID reference (never a raw secret value)"),
			enabled: z.boolean().optional().describe("Enable/disable flag (create/setEnabled)"),
			connect: z.boolean().optional().describe("Probe immediately on create"),
		},
		actionShapes: {
			providers: {},
			registry: {
				q: z.string().max(120).optional(),
				category: z.string().max(80).optional(),
			},
			inventory: {},
			list: {
				scope: z.enum(["all", "user", "org"]).default("user"),
				includeArchived: z.boolean().default(false),
			},
			slack: {},
			create: {
				name: z.string().min(1).max(120),
				url: z.string().min(1).max(2000),
				transport: z.string().max(40).optional(),
				headers: z.record(z.string(), z.string()).optional(),
				allowedTools: z.array(z.string().max(120)).max(200).optional(),
				enabled: z.boolean().optional(),
				connect: z.boolean().optional(),
				scope: z.enum(["all", "user", "org"]).default("user"),
			},
			update: {
				connectionId: connIdSchema,
				name: z.string().max(120).optional(),
				url: z.string().max(2000).optional(),
				transport: z.string().max(40).optional(),
				headers: z.record(z.string(), z.string()).optional(),
				allowedTools: z.array(z.string().max(120)).max(200).optional(),
				secretId: z.string().max(128).optional(),
				scope: z.enum(["all", "user", "org"]).default("user"),
			},
			setEnabled: {
				connectionId: connIdSchema,
				enabled: z.boolean(),
				scope: z.enum(["all", "user", "org"]).default("user"),
			},
			setDefault: {
				connectionId: connIdSchema,
				scope: z.enum(["all", "user", "org"]).default("user"),
			},
			probe: {
				connectionId: connIdSchema,
				scope: z.enum(["all", "user", "org"]).default("user"),
			},
			delete: {
				connectionId: connIdSchema,
				scope: z.enum(["all", "user", "org"]).default("user"),
			},
		},
	},

	// 7. Models catalogue, policy & budget requests (10 actions)
	{
		name: "elnora_models",
		group: "models",
		description:
			"Inspect model catalogue, active org policy, ZDR preview, own-key gaps, notices, changes, requests, and budget requests (models:read) or request a task budget increase (usage:write).",
		scopes: ["models:read"],
		actionScopes: {
			catalogue: ["models:read"],
			policy: ["models:read"],
			zdrPreview: ["models:read"],
			ownKeyGaps: ["models:read"],
			logos: ["models:read"],
			notice: ["models:read"],
			changes: ["models:read"],
			requests: ["models:read"],
			budgetRequests: ["models:read"],
			createBudgetRequest: ["usage:write"],
		},
		annotations: { idempotentHint: true },
		apiRoutes: [
			{ method: "GET", path: "/model-settings/catalogue" },
			{ method: "GET", path: "/model-settings/policy" },
			{ method: "GET", path: "/model-settings/policy/zdr-preview" },
			{ method: "GET", path: "/model-settings/own-key-gaps" },
			{ method: "GET", path: "/model-settings/logos" },
			{ method: "GET", path: "/model-settings/notice" },
			{ method: "GET", path: "/model-settings/changes" },
			{ method: "GET", path: "/model-settings/requests" },
			{ method: "GET", path: "/model-settings/budget-requests" },
			{ method: "POST", path: "/model-settings/budget-requests" },
		],
		actionApiRoutes: {
			catalogue: [{ method: "GET", path: "/model-settings/catalogue" }],
			policy: [{ method: "GET", path: "/model-settings/policy" }],
			zdrPreview: [{ method: "GET", path: "/model-settings/policy/zdr-preview" }],
			ownKeyGaps: [{ method: "GET", path: "/model-settings/own-key-gaps" }],
			logos: [{ method: "GET", path: "/model-settings/logos" }],
			notice: [{ method: "GET", path: "/model-settings/notice" }],
			changes: [{ method: "GET", path: "/model-settings/changes" }],
			requests: [{ method: "GET", path: "/model-settings/requests" }],
			budgetRequests: [{ method: "GET", path: "/model-settings/budget-requests" }],
			createBudgetRequest: [{ method: "POST", path: "/model-settings/budget-requests" }],
		},
		cliCommands: [
			"models.catalogue",
			"models.policy",
			"models.zdrPreview",
			"models.ownKeyGaps",
			"models.logos",
			"models.notice",
			"models.changes",
			"models.requests",
			"models.budgetRequests",
			"models.createBudgetRequest",
		],
		shape: {
			action: z
				.enum([
					"catalogue",
					"policy",
					"zdrPreview",
					"ownKeyGaps",
					"logos",
					"notice",
					"changes",
					"requests",
					"budgetRequests",
					"createBudgetRequest",
				])
				.describe("Operation to perform"),
			provider: z.string().max(64).optional().describe("Provider filter (ownKeyGaps)"),
			author: z.string().max(64).optional().describe("Optional maker/author filter (catalogue)"),
			q: z.string().max(120).optional().describe("Optional substring filter on model id/name (catalogue)"),
			enabledOnly: z.boolean().optional().describe("When true, return only enabled models (catalogue)"),
			limit: z.number().int().min(1).max(100).default(20).describe("Max changes (changes)"),
			taskId: z.string().uuid().optional().describe("Task UUID (required for createBudgetRequest)"),
			planId: z.string().min(1).max(128).optional().describe("Big-job plan hex ID (required for createBudgetRequest)"),
		},
		actionShapes: {
			catalogue: {
				author: z.string().max(64).optional(),
				q: z.string().max(120).optional(),
				enabledOnly: z.boolean().optional(),
			},
			policy: {},
			zdrPreview: {},
			ownKeyGaps: { provider: z.string().max(64).optional() },
			logos: {},
			notice: {},
			changes: { limit: z.number().int().min(1).max(100).default(20) },
			requests: {},
			budgetRequests: {},
			createBudgetRequest: {
				taskId: z.string().uuid(),
				planId: z.string().min(1).max(128),
			},
		},
	},

	// 8. Design profile & brand logo (5 actions)
	{
		name: "elnora_design",
		group: "design",
		description:
			"Manage the organization's brand design profile and deliverable logo. Actions: get (design:read); update, reset, uploadLogo, deleteLogo (design:write).",
		scopes: ["design:read"],
		actionScopes: {
			get: ["design:read"],
			update: ["design:write"],
			reset: ["design:write"],
			uploadLogo: ["design:write"],
			deleteLogo: ["design:write"],
		},
		annotations: { idempotentHint: true },
		apiRoutes: [
			{ method: "GET", path: "/design-profile" },
			{ method: "PUT", path: "/design-profile" },
			{ method: "DELETE", path: "/design-profile" },
			{ method: "PUT", path: "/design-profile/logo" },
			{ method: "DELETE", path: "/design-profile/logo" },
		],
		actionApiRoutes: {
			get: [{ method: "GET", path: "/design-profile" }],
			update: [{ method: "PUT", path: "/design-profile" }],
			reset: [{ method: "DELETE", path: "/design-profile" }],
			uploadLogo: [{ method: "PUT", path: "/design-profile/logo" }],
			deleteLogo: [{ method: "DELETE", path: "/design-profile/logo" }],
		},
		cliCommands: ["design.get", "design.update", "design.reset", "design.uploadLogo", "design.deleteLogo"],
		shape: {
			action: z.enum(["get", "update", "reset", "uploadLogo", "deleteLogo"]).describe("Operation to perform"),
			content: z.string().max(50_000).optional().describe("Markdown design profile content (update)"),
			mime: z.enum(["image/png", "image/jpeg", "image/webp"]).optional().describe("Logo MIME type (uploadLogo)"),
			data: z.string().max(1_400_000).optional().describe("Base64-encoded logo image, under 1 MB (uploadLogo)"),
		},
		actionShapes: {
			get: {},
			update: { content: z.string().min(1).max(50_000) },
			reset: {},
			uploadLogo: {
				mime: z.enum(["image/png", "image/jpeg", "image/webp"]),
				data: z.string().min(1).max(1_400_000),
			},
			deleteLogo: {},
		},
	},

	// 9. Secrets metadata (2 read-only actions)
	{
		name: "elnora_secrets",
		group: "secrets",
		description:
			"List saved secret metadata (IDs, providers, status — NEVER secret values). Actions: listOrg, listMine (secrets:read).",
		scopes: ["secrets:read"],
		actionScopes: {
			listOrg: ["secrets:read"],
			listMine: ["secrets:read"],
		},
		annotations: { readOnlyHint: true, idempotentHint: true },
		apiRoutes: [
			{ method: "GET", path: "/org-secrets" },
			{ method: "GET", path: "/org-secrets/mine" },
		],
		actionApiRoutes: {
			listOrg: [{ method: "GET", path: "/org-secrets" }],
			listMine: [{ method: "GET", path: "/org-secrets/mine" }],
		},
		cliCommands: ["secrets.list", "secrets.mine"],
		shape: {
			action: z
				.enum(["listOrg", "listMine"])
				.default("listMine")
				.describe("List org-level or personal secret metadata"),
		},
		actionShapes: {
			listOrg: {},
			listMine: {},
		},
	},

	// 10. Bulk operations (11 actions — local-fs CLI bulk commands are excluded from hosted MCP)
	{
		name: "elnora_bulk",
		group: "bulk",
		description:
			"Execute up to 50 bulk actions in one round-trip with bounded concurrency and partial-failure reporting. Actions: filesMove, filesArchive, filesRestore, filesCopy, filesShare, filesUnshare, filesUploadContent, reviewApprove, reviewReject (files:write); tasksArchive, tasksUnarchive (tasks:write).",
		scopes: ["files:write"],
		actionScopes: {
			filesMove: ["files:write"],
			filesArchive: ["files:write"],
			filesRestore: ["files:write"],
			filesCopy: ["files:write"],
			filesShare: ["files:write"],
			filesUnshare: ["files:write"],
			filesUploadContent: ["files:write"],
			tasksArchive: ["tasks:write"],
			tasksUnarchive: ["tasks:write"],
			reviewApprove: ["files:write"],
			reviewReject: ["files:write"],
		},
		apiRoutes: [
			{ method: "PATCH", path: "/files/{id}/move" },
			{ method: "DELETE", path: "/files/{id}" },
			{ method: "POST", path: "/files/{id}/restore" },
			{ method: "POST", path: "/files/{id}/copy" },
			{ method: "POST", path: "/files/{id}/share" },
			{ method: "DELETE", path: "/files/{id}/share/{aceId}" },
			{ method: "POST", path: "/files/upload" },
			{ method: "POST", path: "/folders/{id}/files/upload" },
			{ method: "POST", path: "/files/{id}/upload/confirm" },
			{ method: "DELETE", path: "/tasks/{id}" },
			{ method: "POST", path: "/tasks/{id}/unarchive" },
			{ method: "POST", path: "/kb-review-items/{id}/approve" },
			{ method: "POST", path: "/kb-review-items/{id}/reject" },
		],
		actionApiRoutes: {
			filesMove: [{ method: "PATCH", path: "/files/{id}/move" }],
			filesArchive: [{ method: "DELETE", path: "/files/{id}" }],
			filesRestore: [{ method: "POST", path: "/files/{id}/restore" }],
			filesCopy: [{ method: "POST", path: "/files/{id}/copy" }],
			filesShare: [{ method: "POST", path: "/files/{id}/share" }],
			filesUnshare: [{ method: "DELETE", path: "/files/{id}/share/{aceId}" }],
			filesUploadContent: [
				{ method: "POST", path: "/files/upload" },
				{ method: "POST", path: "/folders/{id}/files/upload" },
				{ method: "POST", path: "/files/{id}/upload/confirm" },
			],
			tasksArchive: [{ method: "DELETE", path: "/tasks/{id}" }],
			tasksUnarchive: [{ method: "POST", path: "/tasks/{id}/unarchive" }],
			reviewApprove: [{ method: "POST", path: "/kb-review-items/{id}/approve" }],
			reviewReject: [{ method: "POST", path: "/kb-review-items/{id}/reject" }],
		},
		cliCommands: [
			"bulk.filesMove",
			"bulk.filesArchive",
			"bulk.filesRestore",
			"bulk.filesCopy",
			"bulk.filesShare",
			"bulk.filesUnshare",
			"bulk.tasksArchive",
			"bulk.tasksUnarchive",
			"bulk.reviewApprove",
			"bulk.reviewReject",
		],
		shape: {
			action: z
				.enum([
					"filesMove",
					"filesArchive",
					"filesRestore",
					"filesCopy",
					"filesShare",
					"filesUnshare",
					"filesUploadContent",
					"tasksArchive",
					"tasksUnarchive",
					"reviewApprove",
					"reviewReject",
				])
				.describe("Bulk operation"),
			ids: z
				.array(z.string().uuid())
				.min(1)
				.max(50)
				.optional()
				.describe("Target UUIDs (files, tasks, or review items)"),
			destinationFolderId: z
				.string()
				.uuid()
				.optional()
				.describe("Target folder UUID (filesMove, filesCopy, filesUploadContent)"),
			userId: z.number().int().positive().optional().describe("Recipient user ID (filesShare)"),
			orgWide: z.boolean().optional().describe("Share org-wide (filesShare)"),
			role: z.enum(["viewer", "editor", "admin"]).default("editor").describe("Share role (filesShare)"),
			unsharePairs: z
				.array(z.object({ fileId: z.string().uuid(), aceId: z.string().uuid() }))
				.min(1)
				.max(50)
				.optional()
				.describe("Pairs for filesUnshare"),
			uploads: z
				.array(bulkUploadItemSchema)
				.min(1)
				.max(20)
				.optional()
				.describe("Files to upload end-to-end (filesUploadContent, max 20)"),
			concurrency: bulkConcurrencyField,
		},
		actionShapes: {
			filesMove: {
				ids: z.array(z.string().uuid()).min(1).max(50),
				destinationFolderId: z.string().uuid(),
				concurrency: bulkConcurrencyField,
			},
			filesArchive: {
				ids: z.array(z.string().uuid()).min(1).max(50),
				concurrency: bulkConcurrencyField,
			},
			filesRestore: {
				ids: z.array(z.string().uuid()).min(1).max(50),
				concurrency: bulkConcurrencyField,
			},
			filesCopy: {
				ids: z.array(z.string().uuid()).min(1).max(50),
				destinationFolderId: z.string().uuid(),
				concurrency: bulkConcurrencyField,
			},
			filesShare: {
				ids: z.array(z.string().uuid()).min(1).max(50),
				userId: z.number().int().positive().optional(),
				orgWide: z.boolean().optional(),
				role: z.enum(["viewer", "editor", "admin"]).default("editor"),
				concurrency: bulkConcurrencyField,
			},
			filesUnshare: {
				unsharePairs: z
					.array(z.object({ fileId: z.string().uuid(), aceId: z.string().uuid() }))
					.min(1)
					.max(50),
				concurrency: bulkConcurrencyField,
			},
			filesUploadContent: {
				uploads: z.array(bulkUploadItemSchema).min(1).max(20),
				destinationFolderId: z.string().uuid().optional(),
				concurrency: bulkConcurrencyField,
			},
			tasksArchive: {
				ids: z.array(z.string().uuid()).min(1).max(50),
				concurrency: bulkConcurrencyField,
			},
			tasksUnarchive: {
				ids: z.array(z.string().uuid()).min(1).max(50),
				concurrency: bulkConcurrencyField,
			},
			reviewApprove: {
				ids: z.array(z.string().uuid()).min(1).max(50),
				concurrency: bulkConcurrencyField,
			},
			reviewReject: {
				ids: z.array(z.string().uuid()).min(1).max(50),
				concurrency: bulkConcurrencyField,
			},
		},
	},
];
