import type { Command } from "commander";
import { attachGlobalOptions, resolveGlobalOptions } from "../adapters/cli.js";
import { ElnoraApiClient } from "../lib/client.js";
import { formatErrorForHuman, formatErrorPayload, getExitCode } from "../lib/errors.js";
import { resolveApiKey, resolveCredentialHint } from "../lib/profiles.js";

interface WhoAmIResponse {
	userId: number;
	email: string;
	displayName?: string;
	organizationId?: string | null;
	organizationName?: string | null;
	organizationSlug?: string | null;
	role?: string | null;
	authType: string;
	scopes: string[];
}

export function addWhoamiCommand(program: Command): void {
	const whoami = program
		.command("whoami")
		.description("Show active authentication identity, bound organization, role, and granted scopes")
		.action(async (_opts, cmd: Command) => {
			const parentOpts = resolveGlobalOptions(cmd);
			const profileName = parentOpts.profile ?? "default";

			try {
				const hint = resolveCredentialHint(profileName);
				const client = new ElnoraApiClient(resolveApiKey(profileName));
				const info = await client.get<WhoAmIResponse>("auth_whoami");

				const payload = {
					profile: profileName,
					credential: hint,
					...info,
				};

				if (parentOpts.json || !process.stdout.isTTY) {
					console.log(JSON.stringify(payload, null, parentOpts.compact ? 0 : 2));
				} else {
					console.log(`\nProfile:       ${profileName}`);
					console.log(`Credential:    ${hint}`);
					console.log(
						`User:          ${info.displayName ? `${info.displayName} <${info.email}>` : info.email} (#${info.userId})`,
					);
					console.log(
						`Organization:  ${info.organizationName ?? "none"}${info.organizationId ? ` (${info.organizationId})` : ""}`,
					);
					console.log(`Role:          ${info.role ?? "unknown"}`);
					console.log(`Auth type:     ${info.authType}`);
					console.log(`Scopes:        ${info.scopes?.length ? info.scopes.join(" ") : "(none)"}\n`);
				}
			} catch (e) {
				const err = e instanceof Error ? e : new Error(String(e));
				if (parentOpts.json || !process.stderr.isTTY) {
					process.stderr.write(`${JSON.stringify(formatErrorPayload(err), null, 2)}\n`);
				} else {
					process.stderr.write(`${formatErrorForHuman(err)}\n`);
				}
				process.exit(getExitCode(err));
			}
		});
	attachGlobalOptions(whoami);
}
