import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const fileOnlyInput = z.object({ fileId: z.string().uuid().describe("File UUID") });

export const filesAccess: ElnoraCommand<z.infer<typeof fileOnlyInput>> = {
	name: "files.access",
	group: "files",
	description: "Inspect effective ACL / permissions for a file",
	inputSchema: fileOnlyInput,
	annotations: { readOnlyHint: true, idempotentHint: true, mcpScopes: ["files:read"] },
	async execute(input, ctx) {
		return ctx.client.get("file_access", { pathParams: { id: input.fileId } });
	},
	formatOutput: formatJson,
};
