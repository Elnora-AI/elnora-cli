/**
 * The Elnora-AI/elnora-plugins marketplace serves the `plugin/` folder of this
 * repository's main branch, so the folder must keep its name and stay a valid plugin.
 */

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf-8");
const manifest = JSON.parse(read("plugin/.claude-plugin/plugin.json"));

describe("Claude Code plugin", () => {
	it("keeps the name that people have installed", () => {
		expect(manifest.name).toBe("elnora");
	});

	// People get an update only when this version changes. release-please writes both.
	it("has the version of the CLI", () => {
		expect(manifest.version).toBe(JSON.parse(read("package.json")).version);
		expect(JSON.parse(read("release-please-config.json")).packages["."]["extra-files"]).toContainEqual({
			type: "json",
			path: "plugin/.claude-plugin/plugin.json",
			jsonpath: "$.version",
		});
	});

	it.each(readdirSync(new URL("../../plugin/skills/", import.meta.url)))(
		"skill %s is named like its folder",
		(name) => {
			const [, frontmatter] = read(`plugin/skills/${name}/SKILL.md`).split(/^---$/m);
			expect(frontmatter.split("\n")).toContain(`name: ${name}`);
			expect(frontmatter).toMatch(/^description: ?\S/m);
		},
	);
});
