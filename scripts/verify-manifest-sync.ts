/**
 * Platform capability-manifest sync verifier.
 *
 * Compares a public `capability-manifest.json` against the canonical Elnora
 * Capability Registry (`@elnora-ai/cli/registry` + CLI `CommandRegistry`) to prove:
 *   1. The 28-scope canonical OAuth/API-key scope catalog matches 100% (0 missing, 0 extra).
 *   2. Every `machine_callable` operation in the manifest is mapped in the Capability Registry
 *      (or explicitly documented as a CLI/MCP internal helper), with exact scope alignment.
 *
 * Usage:
 *   pnpm run manifest:verify -- --manifest path/to/capability-manifest.json
 *
 * Exit 0 on exact sync, exit 1 with an actionable diff on drift.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildRegistry } from "../src/core/build-registry.js";
import { ALL_SCOPES, buildMcpToolCatalog } from "../src/registry/index.js";

export interface ManifestOperation {
	method: string;
	path: string;
	machine_callable?: boolean;
	machineCallable?: boolean;
	classification?: string;
	access?: string;
	scopes?: readonly string[];
	required_scopes?: readonly string[];
	requiredScopes?: readonly string[];
	operationId?: string;
	id?: string;
}

export interface CapabilityManifest {
	scopes?:
		| readonly string[]
		| {
				oauth_supported?: readonly string[];
				oauthSupported?: readonly string[];
				supported?: readonly string[];
				canonical?: readonly string[];
				all?: readonly string[];
		  };
	operations?: readonly ManifestOperation[];
	routes?: readonly ManifestOperation[];
	capabilities?: readonly ManifestOperation[];
}

export interface ManifestScopeMismatch {
	route: string;
	manifestScopes: string[];
	registryScopes: string[];
	sources: string[];
}

export interface ManifestSyncReport {
	ok: boolean;
	manifestScopeCount: number;
	registryScopeCount: number;
	missingScopesInRegistry: string[];
	extraScopesInRegistry: string[];
	checkedOperations: number;
	helperOperations: string[];
	unmappedOperations: { route: string; scopes: string[]; operationId?: string }[];
	scopeMismatches: ManifestScopeMismatch[];
}

/**
 * Documented machine-callable routes that serve as internal CLI/MCP helpers
 * (not required to appear as standalone user-facing commands/tools).
 */
export const INTERNAL_HELPER_ROUTES: Readonly<Record<string, { reason: string; scopes: readonly string[] }>> = {
	"POST /auth/stream-token": {
		reason: "Internal SSE stream authentication helper used by CLI --stream and elnora run",
		scopes: ["tasks:read", "messages:read", "tasks:write"],
	},
	"POST /files/{param}/upload/confirm": {
		reason: "Upload confirmation step invoked by multi-stage upload helpers (also exposed as files.confirmUpload)",
		scopes: ["files:write"],
	},
	"POST /files/content": {
		reason: "Legacy inline text upload helper",
		scopes: ["files:write"],
	},
	"GET /useragreement/legaldocumentversion/list": {
		reason: "Public legal document version metadata helper",
		scopes: [],
	},
	"POST /a2a": {
		reason: "Pairing-key-only inbound A2A endpoint (a2a:write)",
		scopes: ["a2a:write"],
	},
};

/**
 * Normalize an HTTP route path into a canonical key independent of `/api/v1` prefix,
 * case, trailing slashes, and framework route-parameter names or constraints (e.g. `{id:guid}`).
 */
export function normalizeRoutePath(rawPath: string): string {
	let p = rawPath.trim();
	p = p.replace(/^https?:\/\/[^/]+/i, "");
	const qIdx = p.indexOf("?");
	if (qIdx !== -1) p = p.slice(0, qIdx);
	if (!p.startsWith("/")) p = `/${p}`;
	p = p.replace(/^\/api\/v1(?=\/|$)/i, "");
	if (p === "") p = "/";
	if (p.length > 1) p = p.replace(/\/+$/, "");
	p = p.replace(/\{[^}]+\}/g, "{param}");
	return p.toLowerCase();
}

export function routeKey(method: string, path: string): string {
	return `${method.trim().toUpperCase()} ${normalizeRoutePath(path)}`;
}

type ScopeItem = string | { name?: string; scope?: string };

function normalizeScopeList(scopes: readonly ScopeItem[] | undefined): string[] {
	return [
		...new Set(
			(scopes ?? [])
				.map((s) => (typeof s === "string" ? s : (s?.name ?? s?.scope ?? "")))
				.map((s) => s.trim().toLowerCase())
				.filter(Boolean),
		),
	].sort();
}

function isMachineCallable(op: ManifestOperation): boolean {
	if (typeof op.machine_callable === "boolean") return op.machine_callable;
	if (typeof op.machineCallable === "boolean") return op.machineCallable;
	const cls = (op.classification ?? op.access ?? "").toLowerCase();
	return cls === "machine_callable" || cls === "machine-callable" || cls === "machine";
}

function extractManifestScopes(manifest: CapabilityManifest): string[] {
	const raw = manifest.scopes;
	if (!raw) return [];
	if (Array.isArray(raw)) return normalizeScopeList(raw);
	const obj = raw as Exclude<CapabilityManifest["scopes"], readonly string[] | undefined>;
	const list = obj.oauth_supported ?? obj.oauthSupported ?? obj.supported ?? obj.canonical ?? obj.all ?? [];
	return normalizeScopeList(list);
}

interface IndexedRouteEntry {
	source: string;
	scopes: string[];
	isSingleRoute: boolean;
}

function buildRegistryRouteIndex(): Map<string, IndexedRouteEntry[]> {
	const index = new Map<string, IndexedRouteEntry[]>();
	const add = (key: string, entry: IndexedRouteEntry) => {
		const list = index.get(key) ?? [];
		list.push(entry);
		index.set(key, list);
	};

	// 1. Index all 131 canonical MCP tools (and per-action routes on consolidated tools).
	for (const tool of buildMcpToolCatalog()) {
		if (tool.actionApiRoutes && tool.actionScopes) {
			for (const [action, routes] of Object.entries(tool.actionApiRoutes)) {
				const scopes = normalizeScopeList(tool.actionScopes[action]);
				const single = routes.length === 1;
				for (const r of routes) {
					add(routeKey(r.method, r.path), {
						source: `${tool.name}(action=${action})`,
						scopes,
						isSingleRoute: single,
					});
				}
			}
		} else {
			const scopes = normalizeScopeList(tool.scopes);
			const single = tool.apiRoutes.length === 1;
			for (const r of tool.apiRoutes) {
				add(routeKey(r.method, r.path), {
					source: tool.name,
					scopes,
					isSingleRoute: single,
				});
			}
		}
	}

	// 2. Index all MCP-eligible CLI commands from buildRegistry() for belt-and-braces coverage.
	for (const cmd of buildRegistry().all()) {
		if (cmd.annotations?.exposeInMcp === false || cmd.annotations?.internal) continue;
		const primary = cmd.annotations?.apiRoute;
		if (!primary) continue;
		const additional = cmd.annotations?.additionalApiRoutes ?? [];
		const allRoutes = [primary, ...additional];
		const scopes = normalizeScopeList(cmd.annotations?.mcpScopes);
		const single = allRoutes.length === 1;
		for (const r of allRoutes) {
			add(routeKey(r.method, r.path), {
				source: `cli:${cmd.name}`,
				scopes,
				isSingleRoute: single,
			});
		}
	}

	return index;
}

export function verifyManifestSync(manifest: CapabilityManifest): ManifestSyncReport {
	const manifestScopes = extractManifestScopes(manifest);
	const registryScopes = normalizeScopeList(ALL_SCOPES);
	const manifestScopeSet = new Set(manifestScopes);
	const registryScopeSet = new Set(registryScopes);

	const missingScopesInRegistry = manifestScopes.filter((s) => !registryScopeSet.has(s));
	const extraScopesInRegistry = registryScopes.filter((s) => !manifestScopeSet.has(s));

	const operations = manifest.operations ?? manifest.routes ?? manifest.capabilities ?? [];
	const routeIndex = buildRegistryRouteIndex();

	let checkedOperations = 0;
	const helperOperations: string[] = [];
	const unmappedOperations: ManifestSyncReport["unmappedOperations"] = [];
	const scopeMismatches: ManifestScopeMismatch[] = [];

	for (const op of operations) {
		if (!isMachineCallable(op)) continue;
		checkedOperations++;

		const key = routeKey(op.method, op.path);
		const expectedScopes = normalizeScopeList(op.scopes ?? op.required_scopes ?? op.requiredScopes);
		const entries = routeIndex.get(key);

		if (!entries || entries.length === 0) {
			const helper = INTERNAL_HELPER_ROUTES[key];
			if (helper) {
				helperOperations.push(key);
				const helperScopes = normalizeScopeList(helper.scopes);
				if (JSON.stringify(helperScopes) !== JSON.stringify(expectedScopes)) {
					scopeMismatches.push({
						route: key,
						manifestScopes: expectedScopes,
						registryScopes: helperScopes,
						sources: [`internal-helper:${helper.reason}`],
					});
				}
				continue;
			}
			unmappedOperations.push({
				route: key,
				scopes: expectedScopes,
				operationId: op.operationId ?? op.id,
			});
			continue;
		}

		// Compare scopes against single-route bindings first (authoritative 1:1 scope match);
		// fall back to multi-route/aggregate bindings if no single-route binding exists.
		const singleRouteEntries = entries.filter((e) => e.isSingleRoute);
		const compareEntries = singleRouteEntries.length > 0 ? singleRouteEntries : entries;

		const mismatched = compareEntries.filter((e) => {
			if (e.isSingleRoute) {
				return JSON.stringify(e.scopes) !== JSON.stringify(expectedScopes);
			}
			// Aggregate commands may require the union of multiple routes' scopes,
			// so every scope required by this route must be included in the command's scopes.
			const set = new Set(e.scopes);
			return !expectedScopes.every((s) => set.has(s));
		});

		if (mismatched.length > 0) {
			scopeMismatches.push({
				route: key,
				manifestScopes: expectedScopes,
				registryScopes: mismatched[0].scopes,
				sources: [...new Set(mismatched.map((m) => m.source))],
			});
		}
	}

	const ok =
		missingScopesInRegistry.length === 0 &&
		extraScopesInRegistry.length === 0 &&
		unmappedOperations.length === 0 &&
		scopeMismatches.length === 0;

	return {
		ok,
		manifestScopeCount: manifestScopes.length,
		registryScopeCount: registryScopes.length,
		missingScopesInRegistry,
		extraScopesInRegistry,
		checkedOperations,
		helperOperations,
		unmappedOperations,
		scopeMismatches,
	};
}

function parseArgs(argv: string[]): { manifestPath?: string } {
	let manifestPath: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--manifest" && argv[i + 1]) {
			manifestPath = argv[i + 1];
			i++;
		}
	}
	return { manifestPath };
}

function main() {
	const { manifestPath } = parseArgs(process.argv.slice(2));
	if (!manifestPath) {
		console.error("Usage: tsx scripts/verify-manifest-sync.ts --manifest <path-to-capability-manifest.json>");
		process.exit(1);
	}

	const absPath = resolve(process.cwd(), manifestPath);
	const raw = readFileSync(absPath, "utf-8");
	const manifest = JSON.parse(raw) as CapabilityManifest;
	const report = verifyManifestSync(manifest);

	console.log(`Manifest scopes:        ${report.manifestScopeCount}`);
	console.log(`Registry scopes:        ${report.registryScopeCount}`);
	console.log(`Machine operations:     ${report.checkedOperations}`);
	console.log(`Internal helpers:       ${report.helperOperations.length}`);
	console.log(`Unmapped operations:    ${report.unmappedOperations.length}`);
	console.log(`Scope mismatches:       ${report.scopeMismatches.length}`);

	if (report.missingScopesInRegistry.length > 0) {
		console.error("\nScopes in manifest missing from Registry:");
		for (const s of report.missingScopesInRegistry) console.error(`  - ${s}`);
	}
	if (report.extraScopesInRegistry.length > 0) {
		console.error("\nExtra scopes in Registry not in manifest:");
		for (const s of report.extraScopesInRegistry) console.error(`  - ${s}`);
	}
	if (report.unmappedOperations.length > 0) {
		console.error("\nMachine-callable manifest operations missing from Capability Registry:");
		for (const op of report.unmappedOperations) {
			const idSuffix = op.operationId ? ` (${op.operationId})` : "";
			console.error(`  - ${op.route}${idSuffix}  scopes=[${op.scopes.join(", ")}]`);
		}
	}
	if (report.scopeMismatches.length > 0) {
		console.error("\nScope drift between manifest and Capability Registry:");
		for (const m of report.scopeMismatches) {
			console.error(
				`  - ${m.route}: manifest=[${m.manifestScopes.join(", ")}] vs registry=[${m.registryScopes.join(", ")}] (${m.sources.join(", ")})`,
			);
		}
	}

	if (!report.ok) {
		console.error("\nManifest sync FAILED.");
		process.exit(1);
	}

	console.log("\nManifest sync PASSED (100% scope & route alignment).");
}

const entryPoint = process.argv[1] ? new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href : "";
if (import.meta.url === entryPoint) {
	main();
}
