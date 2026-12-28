import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { bulkFilesUpload } from "../../../src/commands/bulk/files-upload.js";
import type { CommandContext } from "../../../src/core/command.js";

const FILE = "11111111-1111-4111-8111-111111111111";
const VERSION = "22222222-2222-4222-8222-222222222222";

describe("bulk files-upload --dir leaves secret files out", () => {
	let dir: string;
	const post = vi.fn();
	const putPresignedBytes = vi.fn();
	const stderr = vi.spyOn(process.stderr, "write");

	beforeEach(() => {
		stderr.mockReset().mockReturnValue(true);
		dir = realpathSync(mkdtempSync(join(tmpdir(), "elnora-bulk-dir-")));
		post.mockReset().mockResolvedValue({
			fileId: FILE,
			versionId: VERSION,
			uploadUrl: "https://bucket.s3.amazonaws.com/up",
		});
		putPresignedBytes.mockReset();
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	afterAll(() => stderr.mockRestore());

	function run(input: Record<string, unknown>) {
		const client = { post, putPresignedBytes } as unknown as CommandContext["client"];
		return bulkFilesUpload.execute(bulkFilesUpload.inputSchema.parse(input), {
			client,
			profileName: "default",
			mode: "cli",
			output: { format: "json", compact: false },
		});
	}

	test.each([true, false])("and names each of them (dry run: %s)", async (dryRun) => {
		mkdirSync(join(dir, "keys"));
		const secrets = ["api_key.txt", "credentials.json", "id_rsa", "keys/server.pem", "secrets.yaml"];
		for (const name of ["plate.csv", ...secrets]) writeFileSync(join(dir, name), "x");

		expect(await run({ dir, dryRun })).toMatchObject({
			total: 1,
			succeededCount: 1,
			failedCount: 0,
			results: [{ item: "plate.csv", success: true }],
			skipped: secrets.map((path) => ({ path: join(path), reason: "secret" })),
		});
		const uploaded = post.mock.calls.map(([, body]) => body?.fileName).filter(Boolean);
		expect(uploaded).toEqual(dryRun ? [] : ["plate.csv"]);
	});

	test.each([true, false])("and an empty file or a blocked type fails, with its path (dry run: %s)", async (dryRun) => {
		for (const folder of ["p1", "p2"]) {
			mkdirSync(join(dir, folder));
			writeFileSync(join(dir, folder, "data.csv"), folder === "p1" ? "x" : "");
		}
		writeFileSync(join(dir, "tool.exe"), "x");

		const summary = await run({ dir, dryRun });
		expect(summary).toMatchObject({
			total: 3,
			succeededCount: 1,
			failedCount: 2,
			results: [
				{ item: join("p1", "data.csv"), success: true },
				{ item: join("p2", "data.csv"), success: false, error: expect.stringContaining("empty"), exitCode: 2 },
				{ item: "tool.exe", success: false, error: expect.stringContaining("'.exe' files are not accepted") },
			],
		});
		expect(summary).not.toHaveProperty("skipped");
	});

	test("and says on stderr which files are left out, but not the hidden ones", async () => {
		for (const name of ["plate.csv", ".DS_Store", "api_key.txt", "secrets.yaml"]) writeFileSync(join(dir, name), "x");
		symlinkSync(join(dir, "plate.csv"), join(dir, "link.csv"));
		await run({ dir });
		const text = stderr.mock.calls.join("");
		expect(text).toContain("because the name looks like a secret: api_key.txt, secrets.yaml.");
		expect(text).toContain("because it is a symbolic link: link.csv.");
		expect(text).not.toContain("DS_Store");
	});

	test("and a file that becomes a link after the scan", async () => {
		const outside = `${dir}-outside`;
		writeFileSync(outside, "private");
		for (const name of ["a.csv", "b.csv"]) writeFileSync(join(dir, name), "x");
		post.mockImplementationOnce(async () => {
			rmSync(join(dir, "b.csv"));
			symlinkSync(outside, join(dir, "b.csv"));
			return { fileId: FILE, versionId: VERSION, uploadUrl: "https://bucket.s3.amazonaws.com/up" };
		});
		try {
			expect(await run({ dir, concurrency: 1 })).toMatchObject({
				succeededCount: 1,
				results: [{ success: true }, { item: "b.csv", success: false }],
			});
		} finally {
			rmSync(outside);
		}
		expect(putPresignedBytes.mock.calls.map(([, bytes]) => String(bytes))).toEqual(["x"]);
	});

	test("and sends more than 50 files in one command", async () => {
		for (let i = 0; i < 51; i++) writeFileSync(join(dir, `plate-${i}.csv`), "x");
		expect(await run({ dir })).toMatchObject({ total: 51, succeededCount: 51, failedCount: 0 });
	});

	test("and names hidden files, links and tool folders too", async () => {
		const gcloud = ["config/gcloud", "nested/AppData/gcloud"];
		for (const folder of [".ssh", "node_modules", ...gcloud]) mkdirSync(join(dir, folder), { recursive: true });
		for (const name of ["plate.csv", ".env", ".ssh/key", "node_modules/a.js", ...gcloud.map((f) => `${f}/b.json`)]) {
			writeFileSync(join(dir, name), "x");
		}
		symlinkSync(join(dir, "plate.csv"), join(dir, "link.csv"));

		expect(await run({ dir, dryRun: true })).toMatchObject({
			total: 1,
			skipped: [
				{ path: ".env", reason: "hidden" },
				{ path: ".ssh", reason: "hidden" },
				{ path: join("config", "gcloud"), reason: "secret" },
				{ path: "link.csv", reason: "symlink" },
				{ path: join("nested", "AppData", "gcloud"), reason: "secret" },
				{ path: "node_modules", reason: "hidden" },
			],
		});
	});

	test("and names the file when the platform does not start its upload", async () => {
		writeFileSync(join(dir, "plate.csv"), "x");
		post.mockResolvedValueOnce({ fileId: "f-1" });
		expect(await run({ dir })).toMatchObject({
			failedCount: 1,
			results: [{ error: expect.stringContaining("'plate.csv'") }],
		});
	});

	test("and says so when nothing else is there", async () => {
		writeFileSync(join(dir, "id_rsa"), "x");
		await expect(run({ dir })).rejects.toThrow(/no files to upload.*id_rsa \(secret\)/);
		expect(post).not.toHaveBeenCalled();
	});

	test("and does not follow a symlinked directory", async () => {
		const link = `${dir}-link`;
		symlinkSync(dir, link);
		try {
			await expect(run({ dir: link })).rejects.toThrow(/--dir/);
		} finally {
			rmSync(link);
		}
	});

	test("but uploads a file that is named on purpose", async () => {
		const named = join(dir, "api_key.txt");
		writeFileSync(named, "x");
		const summary = await run({ filePaths: named, dryRun: true });
		expect(summary).toMatchObject({ succeededCount: 1 });
		expect(summary).not.toHaveProperty("skipped");
	});
});
