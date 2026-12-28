import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildProgram } from "../../../src/adapters/cli.js";
import { tasksAttachmentContent } from "../../../src/commands/tasks/attachment-content.js";
import { CommandRegistry } from "../../../src/core/registry.js";
import { captureOutput, fakePlatform, TASK_ID } from "../fake-platform.js";

const ATTACHMENT_ID = "c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f";
const LINK = "https://bucket.s3.amazonaws.com/stored-file?X-Amz-Credential=made-up&X-Amz-Signature=0123abcd";

const serve = (response: Response) =>
	fakePlatform({
		[`GET /tasks/${TASK_ID}/attachments/${ATTACHMENT_ID}/content`]: { downloadUrl: LINK },
		"GET /stored-file": response,
	});

describe("tasks attachment-content", () => {
	const exitCodeBefore = process.exitCode;

	beforeEach(() => {
		process.exitCode = undefined;
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		process.exitCode = exitCodeBefore;
	});

	async function run(...flags: string[]) {
		const registry = new CommandRegistry();
		registry.register(tasksAttachmentContent);
		const output = captureOutput();
		try {
			const args = ["tasks", "attachment-content", TASK_ID, ATTACHMENT_ID, ...flags];
			await buildProgram(registry).parseAsync(["node", "elnora", ...args]);
		} finally {
			output.restore();
		}
		return { ...output.text, exitCode: process.exitCode };
	}

	test("attachment-content prints the file, not the link", async () => {
		const { routes } = serve(new Response("# Plate layout"));
		expect(await run()).toEqual({ out: "# Plate layout", err: "", exitCode: undefined });
		expect(routes()).toEqual([`GET /tasks/${TASK_ID}/attachments/${ATTACHMENT_ID}/content`, "GET /stored-file"]);
	});

	test("--json wraps the content and has no link", async () => {
		serve(new Response("# Plate layout"));
		const { out } = await run("--json");
		expect(JSON.parse(out)).toMatchObject({
			taskId: TASK_ID,
			attachmentId: ATTACHMENT_ID,
			encoding: "utf8",
			content: "# Plate layout",
		});
		expect(out).not.toContain("amazonaws.com");
	});

	test("--compact does not change the text of the file", async () => {
		serve(new Response("password: example-1"));
		expect(JSON.parse((await run("--compact")).out).content).toBe("password: example-1");
	});

	test("--output-file saves the file", async () => {
		const dir = mkdtempSync(join(tmpdir(), "elnora-attachment-"));
		try {
			const path = join(dir, "layout.md");
			serve(new Response("# Plate layout"));
			expect(JSON.parse((await run("--output-file", path)).out)).toMatchObject({ savedTo: path, sizeBytes: 14 });
			expect(readFileSync(path, "utf8")).toBe("# Plate layout");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("an error while fetching does not show the link", async () => {
		serve(new Response(`<Error>Request has expired: ${LINK}</Error>`, { status: 403 }));
		const { out, err, exitCode } = await run();
		expect(out).toBe("");
		expect(err).toContain("HTTP 403");
		expect(err).not.toMatch(/X-Amz|made-up|0123abcd/);
		expect(exitCode).toBe(1);
	});

	test("an answer without a link is an error", async () => {
		fakePlatform({ [`GET /tasks/${TASK_ID}/attachments/${ATTACHMENT_ID}/content`]: {} });
		const { err, exitCode } = await run();
		expect(err).toContain("The platform gave no download link.");
		expect(exitCode).toBe(1);
	});
});
