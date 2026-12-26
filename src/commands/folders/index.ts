import type { ElnoraCommand } from "../../core/command.js";
import { foldersChildren } from "./children.js";
import { foldersCreate } from "./create.js";
import { foldersDelete } from "./delete.js";
import { foldersFiles } from "./files.js";
import { foldersGet } from "./get.js";
import { foldersMove } from "./move.js";
import { folderParityCommands } from "./parity.js";
import { foldersRename } from "./rename.js";
import { foldersRoots } from "./roots.js";
import { foldersShare } from "./share.js";
import { foldersShares } from "./shares.js";
import { foldersUnshare } from "./unshare.js";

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
		...folderParityCommands,
	];
}

export * from "./parity.js";
export {
	foldersChildren,
	foldersCreate,
	foldersDelete,
	foldersFiles,
	foldersGet,
	foldersMove,
	foldersRename,
	foldersRoots,
	foldersShare,
	foldersShares,
	foldersUnshare,
};
