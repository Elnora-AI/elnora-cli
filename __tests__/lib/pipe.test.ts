import { afterEach, expect, test, vi } from "vitest";

const closed = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });

afterEach(() => vi.restoreAllMocks());

test("a closed pipe ends a command that only prints, but not a run that still has files to save", async () => {
	const { finishAfterClosedPipe, handlePipeError } = await import("../../src/lib/pipe.js");
	const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
	handlePipeError(closed);
	expect(exit.mock.calls).toEqual([[0]]);
	finishAfterClosedPipe();
	handlePipeError(closed);
	expect(exit).toHaveBeenCalledTimes(1);
});
