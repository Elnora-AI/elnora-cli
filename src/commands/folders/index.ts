import type { ElnoraCommand } from "../../core/command.js";
import {
	foldersAccess,
	foldersBreakInheritance,
	foldersContainedOverrides,
	foldersNarrowCascade,
	foldersSharingDrift,
} from "./access.js";
import { foldersArchive, foldersArchived, foldersRestore } from "./archive.js";
import { foldersChildren } from "./children.js";
import { foldersCopy } from "./copy.js";
import { foldersCreate } from "./create.js";
import { foldersDelete } from "./delete.js";
import { foldersEnsureDrafts, foldersEnsureKb, foldersEnsureTaskUploads } from "./ensure.js";
import { foldersFileCount } from "./file-count.js";
import { foldersFiles } from "./files.js";
import { foldersGet } from "./get.js";
import { foldersMove } from "./move.js";
import { foldersRename } from "./rename.js";
import { foldersRoots } from "./roots.js";
import { foldersShare } from "./share.js";
import { foldersShares } from "./shares.js";
import { foldersTree } from "./tree.js";
import { foldersUnshare } from "./unshare.js";
import { foldersUpload, foldersUploadBatch } from "./upload.js";

export function registerFolderCommands(): ElnoraCommand[] {
	return [
		foldersRoots,
		foldersChildren,
		foldersGet,
		foldersFiles,
		foldersCreate,
		foldersRename,
		foldersMove,
		foldersDelete,
		foldersShare,
		foldersUnshare,
		foldersShares,
		foldersTree,
		foldersFileCount,
		foldersArchived,
		foldersCopy,
		foldersArchive,
		foldersRestore,
		foldersAccess,
		foldersBreakInheritance,
		foldersContainedOverrides,
		foldersNarrowCascade,
		foldersSharingDrift,
		foldersUpload,
		foldersUploadBatch,
		foldersEnsureDrafts,
		foldersEnsureKb,
		foldersEnsureTaskUploads,
	];
}

export {
	foldersAccess,
	foldersArchive,
	foldersArchived,
	foldersBreakInheritance,
	foldersChildren,
	foldersContainedOverrides,
	foldersCopy,
	foldersCreate,
	foldersDelete,
	foldersEnsureDrafts,
	foldersEnsureKb,
	foldersEnsureTaskUploads,
	foldersFileCount,
	foldersFiles,
	foldersGet,
	foldersMove,
	foldersNarrowCascade,
	foldersRename,
	foldersRestore,
	foldersRoots,
	foldersShare,
	foldersShares,
	foldersSharingDrift,
	foldersTree,
	foldersUnshare,
	foldersUpload,
	foldersUploadBatch,
};
