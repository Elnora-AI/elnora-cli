import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const fmt = (output: unknown, format: OutputFormat): string =>
	format === "compact" ? JSON.stringify(output) : JSON.stringify(output, null, 2);

const orgOnlyInput = z.object({ orgId: z.string().uuid().describe("Organization UUID") });

export const orgsSso: ElnoraCommand<z.infer<typeof orgOnlyInput>> = {
	name: "orgs.sso",
	group: "orgs",
	description: "Read SSO configuration status for an organization",
	inputSchema: orgOnlyInput,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["orgs:read"],
		apiRoute: { method: "GET", path: "/organizations/{orgId}/sso" },
	},
	async execute(input, ctx) {
		return ctx.client.get("org_sso", { pathParams: { orgId: input.orgId } });
	},
	formatOutput: fmt,
};

const exportRequestInput = z.object({
	orgId: z.string().uuid().describe("Organization UUID"),
	reason: z.string().max(500).optional().describe("Audit reason for requesting export"),
});

export const orgsExportRequest: ElnoraCommand<z.infer<typeof exportRequestInput>> = {
	name: "orgs.exportRequest",
	group: "orgs",
	description: "Request a compliance data export for an organization (requires orgs:export)",
	inputSchema: exportRequestInput,
	outputSchema: z.any(),
	annotations: {
		mcpScopes: ["orgs:export"],
		mcpGroup: {
			tool: "elnora_orgs_export",
			action: "request",
			description:
				"Request, check status, or download a compliance data export for an organization (requires orgs:export).",
		},
		apiRoute: { method: "POST", path: "/organizations/{orgId}/exports" },
		sensitiveParams: ["reason"],
	},
	async execute(input, ctx) {
		return ctx.client.post(
			"org_exports",
			{},
			{
				pathParams: { orgId: input.orgId },
				queryParams: input.reason ? { reason: input.reason } : undefined,
			},
		);
	},
	formatOutput: fmt,
};

const exportStatusInput = z.object({
	orgId: z.string().uuid().describe("Organization UUID"),
	jobId: z.string().uuid().describe("Export job UUID"),
});

export const orgsExportStatus: ElnoraCommand<z.infer<typeof exportStatusInput>> = {
	name: "orgs.exportStatus",
	group: "orgs",
	description: "Check status of an organization compliance export job",
	inputSchema: exportStatusInput,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["orgs:export"],
		mcpGroup: { tool: "elnora_orgs_export", action: "status" },
		apiRoute: { method: "GET", path: "/organizations/{orgId}/exports/{jobId}" },
	},
	async execute(input, ctx) {
		return ctx.client.get("org_export", { pathParams: { orgId: input.orgId, jobId: input.jobId } });
	},
	formatOutput: fmt,
};

const exportDownloadInput = z.object({
	orgId: z.string().uuid().describe("Organization UUID"),
	jobId: z.string().uuid().describe("Export job UUID"),
	reason: z.string().max(500).optional().describe("Audit reason for download"),
	outputFile: z.string().optional().describe("Local path to save the export archive"),
});

export const orgsExportDownload: ElnoraCommand<z.infer<typeof exportDownloadInput>> = {
	name: "orgs.exportDownload",
	group: "orgs",
	description: "Download a completed organization compliance export archive (binary-safe)",
	inputSchema: exportDownloadInput,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		idempotentHint: true,
		mcpScopes: ["orgs:export"],
		mcpGroup: { tool: "elnora_orgs_export", action: "download" },
		apiRoute: { method: "GET", path: "/organizations/{orgId}/exports/{jobId}/download" },
		maxOutputChars: 8 * 1024 * 1024,
		sensitiveParams: ["reason"],
	},
	async execute(input, ctx) {
		const maxInline = 2 * 1024 * 1024;
		const { bytes, contentType, exceededLimit, sizeBytes } = await ctx.client.getBytesFollowingStorageRedirect(
			"org_export_download",
			{
				pathParams: { orgId: input.orgId, jobId: input.jobId },
				queryParams: input.reason ? { reason: input.reason } : undefined,
				maxBytes: ctx.mode === "mcp" ? maxInline : undefined,
			},
		);
		if (exceededLimit || (ctx.mode === "mcp" && bytes.byteLength > maxInline)) {
			return {
				orgId: input.orgId,
				jobId: input.jobId,
				contentType,
				sizeBytes: sizeBytes ?? bytes.byteLength,
				truncated: true,
				hint: "Export exceeds 2 MB inline MCP cap; download via CLI 'elnora orgs export-download --output-file <path>'.",
			};
		}
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		if (input.outputFile && ctx.mode === "cli") {
			writeFileSync(input.outputFile, bytes);
			return {
				orgId: input.orgId,
				jobId: input.jobId,
				savedTo: input.outputFile,
				contentType,
				sizeBytes: bytes.byteLength,
				sha256,
			};
		}
		return {
			orgId: input.orgId,
			jobId: input.jobId,
			contentType,
			sizeBytes: bytes.byteLength,
			sha256,
			encoding: "base64",
			content: bytes.toString("base64"),
		};
	},
	formatOutput: fmt,
};

export const orgParityCommands: ElnoraCommand[] = [orgsSso, orgsExportRequest, orgsExportStatus, orgsExportDownload];
