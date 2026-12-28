import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bulkFilesDownload } from "../../../src/commands/bulk/files-download.js";
import type { CommandContext } from "../../../src/core/command.js";

vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	return { ...fs, existsSync: vi.fn(fs.existsSync) };
});

describe("bulk.filesDownload", () => {
	const dirs: string[] = [];

	afterEach(() => {
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	test("keeps collision filenames within 255 UTF-8 bytes even with oversized extensions", async () => {
		const outDir = mkdtempSync(join(tmpdir(), "elnora-bulk-dl-"));
		dirs.push(outDir);
		const longName = `report.${"x".repeat(250)}`;
		const id1 = "11111111-1111-4111-8111-111111111111";
		const id2 = "22222222-2222-4222-8222-222222222222";
		const getBytes = vi.fn().mockResolvedValue({
			bytes: Buffer.from("hello"),
			contentType: "application/octet-stream",
			contentDisposition: `attachment; filename="${longName}"`,
		});
		const ctx = { client: { getBytes }, mode: "cli" } as unknown as CommandContext;

		const res = (await bulkFilesDownload.execute(
			bulkFilesDownload.inputSchema.parse({ fileIds: `${id1},${id2}`, outDir, concurrency: 1 }),
			ctx,
		)) as { succeededCount: number; failedCount: number; results: { fileName: string; savedTo: string }[] };

		expect(res.succeededCount).toBe(2);
		expect(res.failedCount).toBe(0);
		expect(res.results).toHaveLength(2);
		for (const item of res.results) {
			expect(Buffer.byteLength(item.fileName)).toBeLessThanOrEqual(255);
			expect(statSync(item.savedTo).size).toBe(5);
		}
		expect(res.results[0].fileName).not.toBe(res.results[1].fileName);
	});

	test.each([
		["is there before the command", "before"],
		["appears after the name was chosen", "after"],
	])("never replaces a local file that %s", async (_name, when) => {
		const outDir = mkdtempSync(join(tmpdir(), "elnora-bulk-dl-"));
		dirs.push(outDir);
		const local = join(outDir, "plate.csv");
		writeFileSync(local, "mine");
		// The file system does not show it yet when the command looks for a free name.
		if (when === "after") vi.mocked(existsSync).mockReturnValueOnce(false).mockReturnValueOnce(false);
		const id = "11111111-1111-4111-8111-111111111111";
		const getBytes = vi.fn().mockResolvedValue({
			bytes: Buffer.from("theirs"),
			contentType: "text/csv",
			contentDisposition: 'attachment; filename="plate.csv"',
		});
		const ctx = { client: { getBytes }, mode: "cli" } as unknown as CommandContext;

		const res = await bulkFilesDownload.execute(bulkFilesDownload.inputSchema.parse({ fileIds: id, outDir }), ctx);

		expect(readFileSync(local, "utf8")).toBe("mine");
		expect(res).toMatchObject(
			when === "after" ? { failedCount: 1 } : { succeededCount: 1, results: [{ fileName: `plate-${id}.csv` }] },
		);
	});

	test.each([
		["CON.csv", "_CON.csv"],
		["COM¹.csv", "_COM¹.csv"],
		["lpt³", "_lpt³"],
		["a:b.csv", "a_b.csv"],
		["plate?.csv. ", "plate_.csv"],
		["desktop.ini", "_desktop.ini"],
		[".bashrc", "_.bashrc"],
		["gel\u202Egnp.exe", "gel_gnp.exe"],
		["gel\u061Cgnp.exe", "gel_gnp.exe"],
		[`${"x".repeat(254)}.${"y".repeat(70)}`, "x".repeat(254)],
		[`${"x".repeat(254)} final version`, "x".repeat(254)],
		["plate 1 (final).csv", "plate 1 (final).csv"],
	])("saves %j as %j, a name that every system accepts", async (sent, saved) => {
		const outDir = mkdtempSync(join(tmpdir(), "elnora-bulk-dl-"));
		dirs.push(outDir);
		const getBytes = vi.fn().mockResolvedValue({
			bytes: Buffer.from("hello"),
			contentType: "text/csv",
			contentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(sent)}`,
		});
		const ctx = { client: { getBytes }, mode: "cli" } as unknown as CommandContext;

		const res = await bulkFilesDownload.execute(
			bulkFilesDownload.inputSchema.parse({ fileIds: "11111111-1111-4111-8111-111111111111", outDir }),
			ctx,
		);

		expect(res).toMatchObject({ succeededCount: 1, results: [{ fileName: saved }] });
		expect(readdirSync(outDir)).toEqual([saved]);
	});
});
