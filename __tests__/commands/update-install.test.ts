import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addUpdateCommand } from "../../src/commands/update.js";
import { detectInstallMethod } from "../../src/lib/install-method.js";

vi.mock("node:child_process", { spy: true });
vi.mock("node:fs", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs")>()),
	copyFileSync: vi.fn(),
	chmodSync: vi.fn(),
}));
vi.mock("../../src/lib/config.js", () => ({ VERSION: "0.9.0" }));
vi.mock("../../src/lib/install-method.js", { spy: true });
vi.mock("node:os", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:os")>()),
	tmpdir: () => testDir,
}));

const { tmpdir: systemTmpdir } = await vi.importActual<typeof import("node:os")>("node:os");
const archive = "test archive";
const digest = createHash("sha256").update(archive).digest("hex");
let testDir: string;
const originalExitCode = process.exitCode;

async function runUpdate() {
	const program = new Command();
	addUpdateCommand(program);
	await program.parseAsync(["update", "--install"], { from: "user" });
}

function mockDownloads(checksum: () => Response, version = "1.0.0") {
	const fetchMock = vi.fn(async (url: string) => {
		if (url.startsWith("https://registry.npmjs.org/")) return Response.json({ version });
		if (url.endsWith(".sha256")) return checksum();
		return new Response(archive);
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

describe("binary self-update", () => {
	beforeEach(() => {
		testDir = mkdtempSync(join(systemTmpdir(), "elnora-update-test-"));
		vi.stubEnv("ELNORA_INSTALL_DIR", join(testDir, "bin"));
		vi.stubEnv("USERPROFILE", testDir);
		vi.mocked(detectInstallMethod).mockReturnValue("binary");
		vi.mocked(execFileSync).mockImplementation(() => Buffer.alloc(0));
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(Date, "now").mockReturnValue(1700000000000);
	});

	afterEach(() => {
		rmSync(testDir, { recursive: true, force: true });
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		vi.clearAllMocks();
		process.exitCode = originalExitCode;
	});

	test("rejects a malformed registry version before requesting any release asset", async () => {
		const fetchMock = mockDownloads(() => new Response(digest), "1.0.0/../x");
		await runUpdate();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(copyFileSync).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
	});

	test.each([
		["missing", () => new Response(null, { status: 404 })],
		[
			"unreadable",
			() => {
				throw new Error("network error");
			},
		],
		["malformed", () => new Response("not a checksum")],
		["mismatched", () => new Response("0".repeat(64))],
	])("does not extract or install when the checksum is %s", async (_label, checksum) => {
		mockDownloads(checksum);
		await runUpdate();
		expect(execFileSync).not.toHaveBeenCalled();
		expect(copyFileSync).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
		expect(readdirSync(testDir)).toEqual([]);
	});

	test.skipIf(process.platform === "win32")(
		"puts the new program in place and never writes into the old one",
		async () => {
			const bin = join(testDir, "bin");
			mkdirSync(bin);
			writeFileSync(join(bin, "elnora"), "old");
			// A second name for the old file shows whether somebody wrote into it.
			linkSync(join(bin, "elnora"), join(testDir, "running"));
			vi.mocked(copyFileSync).mockImplementation((_from, to) => writeFileSync(to, "new"));
			mockDownloads(() => new Response(digest));
			await runUpdate();
			expect(readFileSync(join(bin, "elnora"), "utf8")).toBe("new");
			expect(readFileSync(join(testDir, "running"), "utf8")).toBe("old");
			expect(readdirSync(bin)).toEqual(["elnora"]);
		},
	);

	test("extracts a verified archive from a private, randomly named directory", async () => {
		let stagingDirs: string[] = [];
		let stagingMode: number | undefined;
		mockDownloads(() => {
			stagingDirs = readdirSync(tmpdir());
			if (stagingDirs[0]) {
				stagingMode = statSync(join(tmpdir(), stagingDirs[0])).mode;
			}
			return new Response(`${digest}  archive\n`);
		});
		await runUpdate();
		expect(stagingDirs).toHaveLength(1);
		expect(stagingDirs[0]).toMatch(/^elnora-update-[a-zA-Z0-9]{6}$/);
		if (process.platform !== "win32") {
			expect(stagingMode).toEqual(expect.any(Number));
			expect((stagingMode ?? 0) & 0o077).toBe(0);
		}
		expect(execFileSync).toHaveBeenCalledTimes(1);
		expect(copyFileSync).toHaveBeenCalledTimes(1);
		expect(readdirSync(testDir)).not.toContainEqual(expect.stringMatching(/^elnora-update-/));
	});
});
