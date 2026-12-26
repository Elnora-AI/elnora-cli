#!/usr/bin/env node

/**
 * Elnora CLI — entry point.
 */

import { buildProgram } from "./adapters/cli.js";
import { addCompletionCommand } from "./commands/completion.js";
import { addConfigCommand } from "./commands/config.js";
import { addDoctorCommand } from "./commands/doctor.js";
import { addMcpCommands } from "./commands/mcp/serve.js";
import { addOpenCommand } from "./commands/open.js";
import { addRunCommand } from "./commands/run.js";
import { addSetupCommand } from "./commands/setup.js";
import { addUpdateCommand } from "./commands/update.js";
import { addWhoamiCommand } from "./commands/whoami.js";
import { buildRegistry } from "./core/build-registry.js";
import { maybePrintBanner } from "./lib/banner.js";
import { formatErrorForHuman, formatErrorPayload, getExitCode } from "./lib/errors.js";
import { registerUpdateCheck } from "./lib/update-check.js";

// ---------------------------------------------------------------------------
// Broken-pipe (EPIPE) safety + re-entry guarded crash handler
// ---------------------------------------------------------------------------

const handlePipeError = (err: NodeJS.ErrnoException) => {
	if (err.code === "EPIPE") {
		process.exit(0);
	}
};
process.stdout.on("error", handlePipeError);
process.stderr.on("error", handlePipeError);

let handlingCrash = false;
function reportFatalError(err: Error, fallbackExit = 1): void {
	if (handlingCrash) return;
	handlingCrash = true;
	if ((err as NodeJS.ErrnoException).code === "EPIPE") {
		process.exit(0);
	}
	try {
		if (process.stderr.isTTY && !process.argv.includes("--json")) {
			process.stderr.write(`${formatErrorForHuman(err)}\n`);
		} else {
			process.stderr.write(`${JSON.stringify(formatErrorPayload(err), null, 2)}\n`);
		}
	} catch {
		/* stderr closed */
	}
	process.exitCode = fallbackExit === 1 ? getExitCode(err) : fallbackExit;
}

process.on("uncaughtException", (err) => reportFatalError(err));
process.on("unhandledRejection", (reason) => {
	const err = reason instanceof Error ? reason : new Error(String(reason));
	reportFatalError(err);
});

// ---------------------------------------------------------------------------
// Command registry — all ElnoraCommand instances
// ---------------------------------------------------------------------------

const registry = buildRegistry();

if (process.argv.includes("--no-color") && !process.env.NO_COLOR) {
	process.env.NO_COLOR = "1";
}
const quiet = process.argv.includes("--quiet");

maybePrintBanner(process.argv);

// ---------------------------------------------------------------------------
// Build program and add standalone commands
// ---------------------------------------------------------------------------

const program = buildProgram(registry);

// Standalone commands (wired directly to Commander)
addRunCommand(program);
addMcpCommands(program, registry);
addDoctorCommand(program);
addWhoamiCommand(program);
addConfigCommand(program);
addOpenCommand(program);
addSetupCommand(program);
addUpdateCommand(program);
addCompletionCommand(program);

// Background update check (non-blocking, 24h cache). Suppressed by --quiet.
registerUpdateCheck(quiet);

program.parseAsync(process.argv);
