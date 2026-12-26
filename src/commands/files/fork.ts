import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import type { OutputFormat } from "../../lib/output.js";

const inputSchema = z.object({
	fileId: z.string().uuid().describe("File ID to fork"),
	targetProject: z.string().uuid().optional().describe("Target project ID (optional; defaults to your workspace)"),
});

type Input = z.infer<typeof inputSchema>;

export const filesFork: ElnoraCommand<Input> = {
	name: "files.fork",
	group: "files",
	description: "Fork a file to another project",
	inputSchema,
	outputSchema: z.any(),
	annotations: { mcpScopes: ["files:write"], apiRoute: { method: "POST", path: "/files/{id}/fork" } },

	async execute(input, ctx) {
		return ctx.client.post(
			"file_fork",
			{
				// targetProject optional (ELN-880 Phase C): omit → backend forks into the caller's
				// default workspace. Only sent when explicitly supplied.
				...(input.targetProject ? { targetProjectId: input.targetProject } : {}),
			},
			{
				pathParams: { id: input.fileId },
			},
		);
	},

	formatOutput(output: unknown, format: OutputFormat): string {
		if (format === "compact") return (output as { id?: string }).id ?? JSON.stringify(output);
		return JSON.stringify(output, null, 2);
	},
};
