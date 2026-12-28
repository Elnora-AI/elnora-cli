import type { ElnoraCommand } from "../../core/command.js";
import { accountAgreements } from "./agreements.js";
import { accountGet } from "./get.js";
import { accountUpdate } from "./update.js";

/**
 * Account commands (admin-only and interactive-only routes excluded).
 */
export function registerAccountCommands(): ElnoraCommand[] {
	return [accountGet, accountUpdate, accountAgreements];
}

export { accountAgreements, accountGet, accountUpdate };
