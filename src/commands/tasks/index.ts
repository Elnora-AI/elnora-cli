import type { ElnoraCommand } from "../../core/command.js";
import { tasksAgents, tasksStopAgents } from "./agents.js";
import { tasksArchive } from "./archive.js";
import { tasksAttachmentContent } from "./attachment-content.js";
import { tasksAttachments } from "./attachments.js";
import { tasksCancel } from "./cancel.js";
import { tasksCreate } from "./create.js";
import { tasksDeleteAttachment } from "./delete-attachment.js";
import { tasksGet } from "./get.js";
import { tasksCancelJobs, tasksJobs } from "./jobs.js";
import { tasksList } from "./list.js";
import { tasksMessages } from "./messages.js";
import { tasksRenderedConfirm, tasksRenderedUpload } from "./rendered.js";
import { tasksSend } from "./send.js";
import { tasksUnarchive } from "./unarchive.js";
import { tasksUpdate } from "./update.js";
import { tasksModelCalls, tasksRunLimits, tasksUsage, tasksWorkRecord } from "./usage.js";

export function registerTaskCommands(): ElnoraCommand[] {
	return [
		tasksList,
		tasksGet,
		tasksCreate,
		tasksSend,
		tasksMessages,
		tasksUpdate,
		tasksArchive,
		tasksUnarchive,
		tasksAttachments,
		tasksAttachmentContent,
		tasksDeleteAttachment,
		tasksModelCalls,
		tasksUsage,
		tasksWorkRecord,
		tasksCancel,
		tasksAgents,
		tasksStopAgents,
		tasksJobs,
		tasksCancelJobs,
		tasksRunLimits,
		tasksRenderedUpload,
		tasksRenderedConfirm,
	];
}

export {
	tasksAgents,
	tasksArchive,
	tasksAttachmentContent,
	tasksAttachments,
	tasksCancel,
	tasksCancelJobs,
	tasksCreate,
	tasksDeleteAttachment,
	tasksGet,
	tasksJobs,
	tasksList,
	tasksMessages,
	tasksModelCalls,
	tasksRenderedConfirm,
	tasksRenderedUpload,
	tasksRunLimits,
	tasksSend,
	tasksStopAgents,
	tasksUnarchive,
	tasksUpdate,
	tasksUsage,
	tasksWorkRecord,
};
