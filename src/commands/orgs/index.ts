import type { ElnoraCommand } from "../../core/command.js";
import { orgsBilling } from "./billing.js";
import { orgsDirectory } from "./directory.js";
import { orgsExportDownload, orgsExportRequest, orgsExportStatus } from "./export.js";
import { orgsFiles } from "./files.js";
import { orgsGet } from "./get.js";
import { orgsInvitationInfo } from "./invitation-info.js";
import { orgsInvitations } from "./invitations.js";
import { orgsList } from "./list.js";
import { orgsMembers } from "./members.js";
import { orgsSetAutotidy } from "./set-autotidy.js";
import { orgsSetDefault } from "./set-default.js";
import { orgsSso } from "./sso.js";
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
		orgsSso,
		orgsExportRequest,
		orgsExportStatus,
		orgsExportDownload,
	];
}

export {
	orgsBilling,
	orgsDirectory,
	orgsExportDownload,
	orgsExportRequest,
	orgsExportStatus,
	orgsFiles,
	orgsGet,
	orgsInvitationInfo,
	orgsInvitations,
	orgsList,
	orgsMembers,
	orgsSetAutotidy,
	orgsSetDefault,
	orgsSso,
	orgsUpdate,
};
