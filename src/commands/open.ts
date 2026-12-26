import { exec } from "node:child_process";
import type { Command } from "commander";
import { attachGlobalOptions } from "../adapters/cli.js";

const URLS: Record<string, string> = {
	"": "https://platform.elnora.ai",
	platform: "https://platform.elnora.ai",
	docs: "https://docs.elnora.ai",
	keys: "https://platform.elnora.ai/settings?section=api-keys",
	billing: "https://platform.elnora.ai/settings/organization?section=billing",
	usage: "https://platform.elnora.ai/settings/organization?section=usage",
	routines: "https://platform.elnora.ai/routines",
	skills: "https://platform.elnora.ai/skills",
	connections: "https://platform.elnora.ai/settings?section=connections",
	models: "https://platform.elnora.ai/settings/organization?section=models",
	sources: "https://platform.elnora.ai/settings?section=sources",
	github: "https://github.com/Elnora-AI/elnora-cli",
};

function openUrl(url: string): void {
	const cmd =
		process.platform === "darwin"
			? `open "${url}"`
			: process.platform === "win32"
				? `start "" "${url}"`
				: `xdg-open "${url}"`;
	exec(cmd, (err) => {
		if (err) {
			console.error(`Failed to open browser: ${err.message}`);
			console.log(url);
		}
	});
}

export function addOpenCommand(program: Command): void {
	const openCmd = program
		.command("open")
		.argument(
			"[page]",
			"Page to open: platform, docs, keys, billing, usage, routines, skills, connections, models, sources, github",
		)
		.description("Open Elnora platform in the browser")
		.action((page: string | undefined) => {
			const key = page ?? "";
			const url = URLS[key];
			if (!url) {
				console.error(`Unknown page: ${page}`);
				console.error(`Available: ${Object.keys(URLS).filter(Boolean).join(", ")}`);
				process.exit(1);
			}
			openUrl(url);
			console.log(`Opening ${url}...`);
		});
	attachGlobalOptions(openCmd);
}
