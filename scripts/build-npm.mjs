/**
 * npm build script — ESM bundles with external deps for npm installs.
 *
 * Produces:
 *   - dist/cli.js         — main CLI binary entry point
 *   - dist/registry.js    — zero-CLI-dependency `@elnora-ai/cli/registry` subpath (`zod` external)
 *   - dist/registry.d.ts  — TypeScript declarations for `@elnora-ai/cli/registry`
 */

import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync("package.json", "utf-8"));

await build({
	entryPoints: ["src/cli.ts"],
	bundle: true,
	format: "esm",
	platform: "node",
	target: "node20",
	outfile: "dist/cli.js",
	packages: "external",
	define: {
		__APP_VERSION__: JSON.stringify(pkg.version),
	},
});

console.log(`Built dist/cli.js (${pkg.version})`);

await build({
	entryPoints: ["src/registry/index.ts"],
	bundle: true,
	format: "esm",
	platform: "neutral",
	target: "es2022",
	outfile: "dist/registry.js",
	packages: "external",
});

// Verify zero CLI/filesystem dependency leakage into the registry subpath bundle.
const registryBundle = readFileSync("dist/registry.js", "utf-8");
const forbiddenPatterns = [
	["commander", /from\s+["']commander["']/],
	["picocolors", /from\s+["']picocolors["']/],
	["node:fs", /["'](?:node:)?fs["']/],
	["process.exit", /\bprocess\.exit\b/],
];
for (const [label, re] of forbiddenPatterns) {
	if (re.test(registryBundle)) {
		throw new Error(`dist/registry.js must not depend on ${label}`);
	}
}

// Emit TypeScript declarations strictly for src/registry/** and a clean root dist/registry.d.ts barrel.
rmSync("dist/registry", { recursive: true, force: true });
const tscBin = resolve("node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
execFileSync(tscBin, ["-p", "tsconfig.registry.json"], { stdio: "inherit" });
writeFileSync("dist/registry.d.ts", 'export * from "./registry/index.js";\n', "utf-8");

console.log(`Built dist/registry.js + dist/registry.d.ts (${pkg.version})`);
