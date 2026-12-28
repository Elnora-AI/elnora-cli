import { z } from "zod";
import type { ElnoraCommand } from "../../core/command.js";
import { formatJson } from "../../lib/output.js";

const RUN_LANGUAGE_ALIASES: Record<string, string> = {
	python: "Python",
	py: "Python",
	r: "R",
	bash: "Shell",
	sh: "Shell",
	shell: "Shell",
};

function normalizeRunLanguage(raw: string): string {
	const trimmed = raw.trim();
	return RUN_LANGUAGE_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

const runFileInput = z.object({
	fileId: z.string().uuid().describe("Code file UUID"),
	taskId: z.string().uuid().describe("Task UUID; the file runs in the task's sandbox"),
	language: z.string().min(1).max(64).describe("Script language (Python, R, or Shell)"),
	versionId: z.string().uuid().optional().describe("Optional file version UUID (defaults to head)"),
});

export const filesRun: ElnoraCommand<z.infer<typeof runFileInput>> = {
	name: "files.run",
	group: "files",
	description:
		"Execute a script/code file inside the task's sandbox. Uses credits (requires files:read + files:write + messages:write)",
	inputSchema: runFileInput,
	annotations: { mcpScopes: ["files:read", "files:write", "messages:write"] },
	async execute(input, ctx) {
		return ctx.client.post(
			"file_run",
			{
				taskId: input.taskId,
				language: normalizeRunLanguage(input.language),
				...(input.versionId ? { versionId: input.versionId } : {}),
			},
			{ pathParams: { id: input.fileId } },
		);
	},
	formatOutput: formatJson,
};
