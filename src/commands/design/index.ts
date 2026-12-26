import { extname } from "node:path";
import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { ValidationError } from "../../lib/errors.js";
import { readBoundedFileSync } from "../../lib/fs-safe.js";
import type { OutputFormat } from "../../lib/output.js";

const LOGO_MAX_BYTES = 1_000_000;
const LOGO_MIME_BY_EXTENSION: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
};

function formatUnknown(output: unknown, format: OutputFormat): string {
	if (format === "compact") return JSON.stringify(output);
	return JSON.stringify(output, null, 2);
}

function validateLogoBytes(mime: string, bytes: Buffer): void {
	if (!Object.values(LOGO_MIME_BY_EXTENSION).includes(mime)) {
		throw new ValidationError("The logo must be a PNG, JPEG, or WebP image.");
	}
	if (bytes.length === 0) throw new ValidationError("The logo file is empty.");
	if (bytes.length > LOGO_MAX_BYTES) throw new ValidationError("The logo must be at most 1 MB.");
	const validMagic =
		(mime === "image/png" &&
			bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
		(mime === "image/jpeg" && bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
		(mime === "image/webp" &&
			bytes.length > 12 &&
			bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
			bytes.subarray(8, 12).toString("ascii") === "WEBP");
	if (!validMagic) {
		throw new ValidationError(`The file bytes do not match ${mime}.`, "Choose a valid PNG, JPEG, or WebP image.");
	}
}

function decodeBase64Logo(data: string): Buffer {
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) {
		throw new ValidationError("--data must be canonical base64 without whitespace or a data: URL prefix.");
	}
	return Buffer.from(data, "base64");
}

const getInputSchema = z.object({});

export const designGet: ElnoraCommand<z.infer<typeof getInputSchema>> = {
	name: "design.get",
	group: "design",
	description: "Read the organization design profile",
	inputSchema: getInputSchema,
	outputSchema: z.any(),
	annotations: {
		readOnlyHint: true,
		mcpScopes: ["design:read"],
		mcpGroup: {
			tool: "elnora_design",
			action: "get",
			description:
				"Manage the organization's brand design profile and deliverable logo. Actions: get (design:read); update, reset, uploadLogo, deleteLogo (design:write).",
		},
		apiRoute: { method: "GET", path: "/design-profile" },
	},

	async execute(_input, ctx) {
		return ctx.client.get("design_profile");
	},

	formatOutput: formatUnknown,
};

const updateInputSchema = z.object({
	content: z.string().max(50_000).describe("Complete DESIGN.md content (use '-' to read from stdin)"),
});

export const designUpdate: ElnoraCommand<z.infer<typeof updateInputSchema>> = {
	name: "design.update",
	group: "design",
	description: "Replace the organization DESIGN.md content",
	inputSchema: updateInputSchema,
	outputSchema: z.any(),
	stdinField: "content",
	annotations: {
		mcpScopes: ["design:write"],
		mcpGroup: { tool: "elnora_design", action: "update" },
		apiRoute: { method: "PUT", path: "/design-profile" },
		sensitiveParams: ["content"],
	},

	async execute(input, ctx) {
		return ctx.client.put("design_profile", { content: input.content });
	},

	formatOutput: formatUnknown,
};

const emptyInputSchema = z.object({});

export const designReset: ElnoraCommand<z.infer<typeof emptyInputSchema>> = {
	name: "design.reset",
	group: "design",
	description: "Reset the organization design profile to the platform default",
	inputSchema: emptyInputSchema,
	outputSchema: z.any(),
	annotations: {
		destructiveHint: true,
		mcpScopes: ["design:write"],
		mcpGroup: { tool: "elnora_design", action: "reset" },
		apiRoute: { method: "DELETE", path: "/design-profile" },
	},

	async execute(_input, ctx) {
		return ctx.client.del("design_profile");
	},

	formatOutput: formatUnknown,
};

const uploadLogoInputSchema = z.object({
	filePath: z.string().min(1).optional().describe("Local PNG, JPEG, or WebP logo file (at most 1 MB)"),
	mime: z.enum(["image/png", "image/jpeg", "image/webp"]).optional().describe("Logo MIME type when passing --data"),
	data: z.string().optional().describe("Base64-encoded logo bytes when --file-path is not used"),
});

export const designUploadLogo: ElnoraCommand<z.infer<typeof uploadLogoInputSchema>> = {
	name: "design.uploadLogo",
	group: "design",
	description: "Upload the organization logo as a PNG, JPEG, or WebP image (at most 1 MB)",
	inputSchema: uploadLogoInputSchema,
	outputSchema: z.any(),
	annotations: {
		usesLocalFilesystem: true,
		mcpScopes: ["design:write"],
		mcpGroup: { tool: "elnora_design", action: "uploadLogo" },
		apiRoute: { method: "PUT", path: "/design-profile/logo" },
		sensitiveParams: ["data"],
	},

	async execute(input, ctx) {
		let mime: string;
		let bytes: Buffer;
		if (input.filePath) {
			if (input.mime !== undefined || input.data !== undefined) {
				throw new ValidationError("Pass either --file-path or --mime with --data, not both.");
			}
			mime = LOGO_MIME_BY_EXTENSION[extname(input.filePath).toLowerCase()] ?? "";
			if (!mime) {
				throw new ValidationError("The logo filename must end in .png, .jpg, .jpeg, or .webp.");
			}
			bytes = readBoundedFileSync(input.filePath, LOGO_MAX_BYTES, {
				emptyMessage: "The logo file is empty.",
				tooLargeMessage: () => "The logo must be at most 1 MB.",
			});
		} else {
			if (!input.mime || input.data === undefined) {
				throw new ValidationError("Pass either --file-path, or both --mime and --data.");
			}
			mime = input.mime;
			bytes = decodeBase64Logo(input.data);
		}
		validateLogoBytes(mime, bytes);
		return ctx.client.put("design_profile_logo", { mime, data: bytes.toString("base64") });
	},

	formatOutput: formatUnknown,
};

export const designDeleteLogo: ElnoraCommand<z.infer<typeof emptyInputSchema>> = {
	name: "design.deleteLogo",
	group: "design",
	description: "Remove the organization logo",
	inputSchema: emptyInputSchema,
	outputSchema: z.any(),
	annotations: {
		destructiveHint: true,
		mcpScopes: ["design:write"],
		mcpGroup: { tool: "elnora_design", action: "deleteLogo" },
		apiRoute: { method: "DELETE", path: "/design-profile/logo" },
	},

	async execute(_input, ctx) {
		return ctx.client.del("design_profile_logo");
	},

	formatOutput: formatUnknown,
};

export function registerDesignCommands(): ElnoraCommand[] {
	return [designGet, designUpdate, designReset, designUploadLogo, designDeleteLogo];
}
