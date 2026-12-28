import { z } from "zod";
import type { ElnoraCommand } from "../core/command.js";
import { BASE_URL } from "../lib/config.js";
import { ElnoraError } from "../lib/errors.js";

const healthInput = z.object({});

const healthOutput = z.object({
	status: z.string(),
	timestamp: z.string(),
});

export const healthCheck: ElnoraCommand<z.infer<typeof healthInput>, z.infer<typeof healthOutput>> = {
	name: "health.check",
	group: "health",
	description: "Check Elnora API health status",
	inputSchema: healthInput,
	outputSchema: healthOutput,
	annotations: { readOnlyHint: true },

	async execute(_input, _ctx) {
		// Health endpoint lives at /health, outside the /api/v1 prefix.
		// Use direct fetch instead of the API client.
		const url = `${new URL(BASE_URL).origin}/health`;
		const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
		if (response.status >= 300 && response.status < 400) {
			const location = response.headers.get("location") ?? "";
			const hostname = URL.canParse(location, url) ? new URL(location, url).hostname : "unknown";
			throw new ElnoraError(`Unexpected redirect to ${hostname} (blocked for security)`, {
				code: "UNEXPECTED_REDIRECT",
			});
		}
		const text = await response.text();
		let status: string;
		try {
			const data = JSON.parse(text) as { status?: string };
			status = data?.status ?? "ok";
		} catch {
			// Health endpoint may return plain text (e.g., "ok")
			status = response.ok ? text.trim() || "ok" : `error (HTTP ${response.status})`;
		}
		return { status, timestamp: new Date().toISOString() };
	},

	formatOutput(output, format) {
		if (format === "compact") return output.status;
		return JSON.stringify(output, null, 2);
	},
};
