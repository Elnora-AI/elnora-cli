let hasWorkLeft = false;

/** `elnora run` still has files and a trace to save when the reader of its output stops early (`| head`). */
export function finishAfterClosedPipe(): void {
	hasWorkLeft = true;
}

export function handlePipeError(err: NodeJS.ErrnoException): void {
	if (err.code === "EPIPE" && !hasWorkLeft) process.exit(0);
}
