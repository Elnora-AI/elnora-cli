/**
 * Single source of truth for assembling the CLI command registry.
 *
 * Used by:
 *   - src/cli.ts — at runtime to build the Commander program
 *   - scripts/audit-mcp-parity.ts — to enumerate commands for MCP parity checks
 *   - scripts/gen-docs-reference.ts — to generate CLI reference documentation
 */

import { registerAccountCommands } from "../commands/account/index.js";
import { registerApiKeyCommands } from "../commands/api-keys/index.js";
import { registerAuditCommands } from "../commands/audit/index.js";
import { registerAuthCommands } from "../commands/auth/index.js";
import { registerBulkCommands } from "../commands/bulk/index.js";
import { registerConnectionCommands } from "../commands/connections/index.js";
import { registerCreditCommands } from "../commands/credits/index.js";
import { registerDesignCommands } from "../commands/design/index.js";
import { registerFeedbackCommands } from "../commands/feedback/index.js";
import { registerFileCommands } from "../commands/files/index.js";
import { registerFolderCommands } from "../commands/folders/index.js";
import { healthCheck } from "../commands/health.js";
import { registerLibraryCommands } from "../commands/library/index.js";
import { registerLimitCommands } from "../commands/limits/index.js";
import { registerModelCommands } from "../commands/models/index.js";
import { registerOrgCommands } from "../commands/orgs/index.js";
import { registerProtocolCommands } from "../commands/protocols/index.js";
import { registerReviewCommands } from "../commands/review/index.js";
import { registerRoutineCommands } from "../commands/routines/index.js";
import { registerSearchCommands } from "../commands/search/index.js";
import { registerSecretCommands } from "../commands/secrets/index.js";
import { registerSkillCommands } from "../commands/skills/index.js";
import { registerSourceCommands } from "../commands/sources/index.js";
import { registerTaskCommands } from "../commands/tasks/index.js";
import { registerUsageCommands } from "../commands/usage/index.js";
import { CommandRegistry } from "./registry.js";

export function buildRegistry(): CommandRegistry {
	const registry = new CommandRegistry();

	const commandGroups = [
		[healthCheck],
		registerAuthCommands(),
		registerTaskCommands(),
		registerFileCommands(),
		registerFolderCommands(),
		registerReviewCommands(),
		registerSearchCommands(),
		registerProtocolCommands(),
		registerLibraryCommands(),
		registerOrgCommands(),
		registerRoutineCommands(),
		registerSkillCommands(),
		registerCreditCommands(),
		registerUsageCommands(),
		registerLimitCommands(),
		registerSourceCommands(),
		registerConnectionCommands(),
		registerModelCommands(),
		registerDesignCommands(),
		registerSecretCommands(),
		registerBulkCommands(),
		registerAccountCommands(),
		registerApiKeyCommands(),
		registerAuditCommands(),
		registerFeedbackCommands(),
	];

	for (const commands of commandGroups) {
		for (const cmd of commands) {
			registry.register(cmd);
		}
	}

	return registry;
}
