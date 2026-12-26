import type { ElnoraCommand } from "../../core/command.js";
import { orgsBilling } from "./billing.js";
import { orgsDirectory } from "./directory.js";
import { orgsFiles } from "./files.js";
import { orgsGet } from "./get.js";
import { orgsInvitationInfo } from "./invitation-info.js";
import { orgsInvitations } from "./invitations.js";
import { orgsList } from "./list.js";
import { orgsMembers } from "./members.js";
import { orgParityCommands } from "./parity.js";
import { orgsSetAutotidy } from "./set-autotidy.js";
import { orgsSetDefault } from "./set-default.js";
import { orgsUpdate } from "./update.js";

/**
 * Organization read, settings, and compliance export commands.
 * Organization lifecycle and membership mutations require an interactive session.
 */
export function registerOrgCommands(): ElnoraCommand[] {
	return [
		orgsList,
		orgsGet,
		orgsUpdate,
		orgsMembers,
		orgsBilling,
		orgsSetDefault,
		orgsInvitations,
		orgsInvitationInfo,
		orgsFiles,
		orgsDirectory,
		orgsSetAutotidy,
		...orgParityCommands,
	];
}

export * from "./parity.js";
export {
	orgsBilling,
	orgsDirectory,
	orgsFiles,
	orgsGet,
	orgsInvitationInfo,
	orgsInvitations,
	orgsList,
	orgsMembers,
	orgsSetAutotidy,
	orgsSetDefault,
	orgsUpdate,
};
