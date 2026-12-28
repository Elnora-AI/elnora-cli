import type { ElnoraCommand } from "../../core/command.js";
import { filesAccess } from "./access.js";
import { filesArchive } from "./archive.js";
import { filesArchived } from "./archived.js";
import { filesCommit } from "./commit.js";
import { filesConfirmUpload } from "./confirm-upload.js";
import { filesContent } from "./content.js";
import { filesCopy } from "./copy.js";
import { filesCreate } from "./create.js";
import { filesCreateVersion } from "./create-version.js";
import { filesDownload } from "./download.js";
import { filesEdit } from "./edit.js";
import { filesExtraction, filesRetryExtraction } from "./extraction.js";
import { filesFork } from "./fork.js";
import { filesFormats } from "./formats.js";
import { filesGet } from "./get.js";
import { filesList } from "./list.js";
import { filesMove } from "./move.js";
import { filesOfficeText } from "./office-text.js";
import { filesPromote } from "./promote.js";
import { filesRestore } from "./restore.js";
import { filesRestoreVersion } from "./restore-version.js";
import { filesRun } from "./run.js";
import { filesSearch, filesSearchAttachments } from "./search.js";
import { filesSearchContent } from "./search-content.js";
import { filesShare } from "./share.js";
import { filesShares } from "./shares.js";
import { filesUnshare } from "./unshare.js";
import { filesUpdate } from "./update.js";
import { filesUpload } from "./upload.js";
import { filesUploadBatch } from "./upload-batch.js";
import { filesUploadContent } from "./upload-content.js";
import { filesVersionContent } from "./version-content.js";
import { filesVersions } from "./versions.js";
import { filesWorkingCopy } from "./working-copy.js";

export function registerFileCommands(): ElnoraCommand[] {
	return [
		filesList,
		filesGet,
		filesContent,
		filesCreate,
		filesUpload,
		filesUploadBatch,
		filesConfirmUpload,
		filesDownload,
		filesUpdate,
		filesArchive,
		filesVersions,
		filesVersionContent,
		filesCreateVersion,
		filesRestore,
		filesPromote,
		filesFork,
		filesWorkingCopy,
		filesCommit,
		filesSearchContent,
		filesMove,
		filesShare,
		filesUnshare,
		filesShares,
		filesFormats,
		filesUploadContent,
		filesArchived,
		filesRestoreVersion,
		filesEdit,
		filesOfficeText,
		filesCopy,
		filesSearch,
		filesSearchAttachments,
		filesAccess,
		filesExtraction,
		filesRetryExtraction,
		filesRun,
	];
}

export {
	filesAccess,
	filesArchive,
	filesArchived,
	filesCommit,
	filesConfirmUpload,
	filesContent,
	filesCopy,
	filesCreate,
	filesCreateVersion,
	filesDownload,
	filesEdit,
	filesExtraction,
	filesFork,
	filesFormats,
	filesGet,
	filesList,
	filesMove,
	filesOfficeText,
	filesPromote,
	filesRestore,
	filesRestoreVersion,
	filesRetryExtraction,
	filesRun,
	filesSearch,
	filesSearchAttachments,
	filesSearchContent,
	filesShare,
	filesShares,
	filesUnshare,
	filesUpdate,
	filesUpload,
	filesUploadBatch,
	filesUploadContent,
	filesVersionContent,
	filesVersions,
	filesWorkingCopy,
};
