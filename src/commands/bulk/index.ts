import type { ElnoraCommand } from "../../core/command.js";
import {
	bulkFilesArchive,
	bulkFilesCopy,
	bulkFilesMove,
	bulkFilesRestore,
	bulkFilesShare,
	bulkFilesUnshare,
} from "./file-actions.js";
import { bulkFilesDownload } from "./files-download.js";
import { bulkFilesUpload } from "./files-upload.js";
import { bulkReviewApprove, bulkReviewReject } from "./review-actions.js";
import { bulkTasksArchive, bulkTasksUnarchive } from "./task-actions.js";

export function registerBulkCommands(): ElnoraCommand[] {
	return [
		bulkFilesUpload,
		bulkFilesDownload,
		bulkFilesMove,
		bulkFilesArchive,
		bulkFilesRestore,
		bulkFilesCopy,
		bulkFilesShare,
		bulkFilesUnshare,
		bulkTasksArchive,
		bulkTasksUnarchive,
		bulkReviewApprove,
		bulkReviewReject,
	];
}

export {
	bulkFilesArchive,
	bulkFilesCopy,
	bulkFilesDownload,
	bulkFilesMove,
	bulkFilesRestore,
	bulkFilesShare,
	bulkFilesUnshare,
	bulkFilesUpload,
	bulkReviewApprove,
	bulkReviewReject,
	bulkTasksArchive,
	bulkTasksUnarchive,
};
