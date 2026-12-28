import type { ElnoraCommand } from "../../core/command.js";
import { keysGetPolicy } from "./get-policy.js";
import { keysList } from "./list.js";

/**
 * Read-only API Key inspection commands.
 * Key creation, revocation, and policy changes require an interactive session.
 */
export function registerApiKeyCommands(): ElnoraCommand[] {
	return [keysList, keysGetPolicy];
}

export { keysGetPolicy, keysList };
