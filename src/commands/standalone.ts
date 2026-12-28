/**
 * Commands wired straight to Commander instead of through the registry.
 */

import type { Command } from "commander";
import type { CommandRegistry } from "../core/registry.js";
import { addCompletionCommand } from "./completion.js";
import { addConfigCommand } from "./config.js";
import { addDoctorCommand } from "./doctor.js";
import { addMcpCommands } from "./mcp/serve.js";
import { addOpenCommand } from "./open.js";
import { addRunCommand } from "./run.js";
import { addSetupCommand } from "./setup.js";
import { addUpdateCommand } from "./update.js";
import { addWhoamiCommand } from "./whoami.js";

export function addStandaloneCommands(program: Command, registry: CommandRegistry): void {
	addRunCommand(program);
	addMcpCommands(program, registry);
	addDoctorCommand(program);
	addWhoamiCommand(program);
	addConfigCommand(program);
	addOpenCommand(program);
	addSetupCommand(program);
	addUpdateCommand(program);
	addCompletionCommand(program);
}
