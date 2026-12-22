import {
	closeSync,
	fchmodSync,
	fstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const TEST_HOME = join(tmpdir(), `elnora-setup-common-${Date.now()}`);

vi.mock("node:os", async () => {
	const actual = await vi.importActual("node:os");
	return { ...actual, homedir: () => TEST_HOME };
});

const { detectPlatforms, writeJsonFile } = await import("../../../src/lib/setup/common.js");

describe("detectPlatforms", () => {
	beforeEach(() => {
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		try {
			rmSync(TEST_HOME, { recursive: true, force: true });
		} catch {
			// ignore
		}
	});

	test("detects no platforms when none installed", () => {
		const platforms = detectPlatforms();
		expect(platforms.every((p) => !p.installed)).toBe(true);
	});

	test("detects Claude Code when ~/.claude/ exists", () => {
		mkdirSync(join(TEST_HOME, ".claude"), { recursive: true });
		const platforms = detectPlatforms();
		const claude = platforms.find((p) => p.name === "claude");
		expect(claude?.installed).toBe(true);
	});

	test("detects Cursor when ~/.cursor/ exists", () => {
		mkdirSync(join(TEST_HOME, ".cursor"), { recursive: true });
		const platforms = detectPlatforms();
		const cursor = platforms.find((p) => p.name === "cursor");
		expect(cursor?.installed).toBe(true);
	});

	test("returns all four platform entries", () => {
		const platforms = detectPlatforms();
		expect(platforms).toHaveLength(4);
		const names = platforms.map((p) => p.name);
		expect(names).toContain("claude");
		expect(names).toContain("cursor");
		expect(names).toContain("vscode");
		expect(names).toContain("codex");
	});

	test.skipIf(process.platform === "win32")("creates and rewrites configs owner-only", () => {
		const dir = mkdtempSync(join(tmpdir(), "elnora-config-modes-"));
		try {
			const freshPath = join(dir, "fresh.json");
			writeJsonFile(freshPath, { header: "fixture" });
			expect(statSync(freshPath).mode & 0o777).toBe(0o600);

			const existingPath = join(dir, "existing.json");
			const fixture = openSync(existingPath, "wx", 0o600);
			try {
				writeFileSync(fixture, JSON.stringify({ previous: "longer editor config content" }));
				fchmodSync(fixture, 0o644);
			} finally {
				closeSync(fixture);
			}

			writeJsonFile(existingPath, { header: "updated" });
			const updated = openSync(existingPath, "r");
			try {
				expect(fstatSync(updated).mode & 0o777).toBe(0o600);
				expect(JSON.parse(readFileSync(updated, "utf-8"))).toEqual({ header: "updated" });
			} finally {
				closeSync(updated);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
