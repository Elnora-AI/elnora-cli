import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { FORMAT_CATALOG_COUNT } from "../../lib/formats.js";
import { formatJson } from "../../lib/output.js";

const formatsInput = z.object({
	live: z.boolean().default(true).describe("Fetch live /api/v1/formats from platform"),
});

export const filesFormats: ElnoraCommand<z.infer<typeof formatsInput>> = {
	name: "files.formats",
	group: "files",
	description: `List supported file format catalog (${FORMAT_CATALOG_COUNT} formats, compounds, hazard denylist, default-accept opaque binary policy)`,
	inputSchema: formatsInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: [] },
	async execute(input, ctx) {
		if (input.live) return ctx.client.get("formats");
		return { catalogCount: FORMAT_CATALOG_COUNT, defaultPolicy: "accept-opaque-binary" };
	},
	formatOutput: formatJson,
};
