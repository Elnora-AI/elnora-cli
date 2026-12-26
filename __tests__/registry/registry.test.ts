import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { generateDocsReference } from "../../scripts/gen-docs-reference.js";
import { generateSkills, validateSkillMarkdown } from "../../scripts/gen-skills.js";
import { type CapabilityManifest, normalizeRoutePath, verifyManifestSync } from "../../scripts/verify-manifest-sync.js";
import { buildRegistry } from "../../src/core/build-registry.js";
import {
	ALL_SCOPES,
	BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS,
	buildMcpToolCatalog,
	CORE_SCOPES,
	checkToolScopes,
	DEFAULT_MAX_OUTPUT_CHARS,
	exportAtifToolDefinitions,
	getMcpToolDescriptor,
	isToolVisibleForScopes,
	normalizeScopes,
	resolveMaxOutputChars,
	resolveRequiredScopes,
	TOOL_ACTION_SCOPES,
	TOOL_SCOPES,
} from "../../src/registry/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe("@elnora-ai/cli/registry — canonical capability registry", () => {
	it("exposes exact 28 canonical scopes and 6 core work scopes", () => {
		expect(ALL_SCOPES).toHaveLength(28);
		expect(new Set(ALL_SCOPES).size).toBe(28);
		expect(CORE_SCOPES).toEqual([
			"tasks:read",
			"tasks:write",
			"messages:read",
			"messages:write",
			"files:read",
			"files:write",
		]);
		expect(normalizeScopes(["folders:read", "review:write", "search:read", "unknown:scope"]).sort()).toEqual([
			"files:read",
			"files:write",
			"messages:read",
			"tasks:read",
		]);
	});

	it("buildMcpToolCatalog() emits 131 flat z.object tools with valid non-empty JSON Schema and zero top-level unions", () => {
		const catalog = buildMcpToolCatalog();
		expect(catalog).toHaveLength(131);
		expect(Object.keys(TOOL_SCOPES)).toHaveLength(131);
		expect(Object.keys(TOOL_ACTION_SCOPES)).toHaveLength(10);

		const seenNames = new Set<string>();
		for (const tool of catalog) {
			expect(seenNames.has(tool.name)).toBe(false);
			seenNames.add(tool.name);
			expect(tool.description.length).toBeGreaterThan(5);
			expect(tool.apiRoutes.length).toBeGreaterThan(0);

			const jsonSchema = z.toJSONSchema(tool.inputSchema) as Record<string, unknown>;
			expect(jsonSchema.type).toBe("object");
			expect(jsonSchema.oneOf).toBeUndefined();
			expect(jsonSchema.anyOf).toBeUndefined();

			const props = jsonSchema.properties as Record<string, unknown> | undefined;
			expect(props).toBeDefined();
			expect(Object.keys(props ?? {}).length).toBeGreaterThanOrEqual(2); // at least compact + fields
			expect(props?.compact).toBeDefined();
			expect(props?.fields).toBeDefined();
		}

		// Verify domain properties are non-empty when output options are omitted for parameterized tools.
		const bareCatalog = buildMcpToolCatalog({ includeOutputOptions: false });
		const routines = bareCatalog.find((t) => t.name === "elnora_routines");
		expect(routines).toBeDefined();
		if (routines) {
			const schema = z.toJSONSchema(routines.inputSchema) as {
				properties?: Record<string, { enum?: string[] }>;
				oneOf?: unknown;
				anyOf?: unknown;
			};
			expect(schema.oneOf).toBeUndefined();
			expect(schema.anyOf).toBeUndefined();
			expect(schema.properties?.action?.enum).toHaveLength(10);
			expect(Object.keys(schema.properties ?? {}).length).toBeGreaterThan(8);
		}
	});

	it("provides strict per-action actionSchemas on every consolidated domain tool", () => {
		const catalog = buildMcpToolCatalog();
		const consolidated = catalog.filter((t) => t.actionScopes !== undefined);
		expect(consolidated).toHaveLength(10);

		for (const tool of consolidated) {
			expect(tool.actionSchemas).toBeDefined();
			const expectedActions = Object.keys(tool.actionScopes ?? {}).sort();
			const schemaActions = Object.keys(tool.actionSchemas ?? {}).sort();
			expect(schemaActions).toEqual(expectedActions);
		}

		const routines = getMcpToolDescriptor("elnora_routines");
		expect(routines?.actionSchemas?.get.safeParse({ action: "get" }).success).toBe(false);
		expect(
			routines?.actionSchemas?.get.safeParse({
				action: "get",
				routineId: "11111111-1111-4111-8111-111111111111",
			}).success,
		).toBe(true);
		expect(routines?.actionSchemas?.create.safeParse({ action: "create", name: "Daily" }).success).toBe(false);
		expect(
			routines?.actionSchemas?.create.safeParse({
				action: "create",
				name: "Daily",
				instructions: "Check assay queue",
			}).success,
		).toBe(true);

		const orgExport = getMcpToolDescriptor("elnora_orgs_export");
		expect(
			orgExport?.actionSchemas?.download.safeParse({
				action: "download",
				orgId: "11111111-1111-4111-8111-111111111111",
			}).success,
		).toBe(false);
		expect(
			orgExport?.actionSchemas?.download.safeParse({
				action: "download",
				orgId: "11111111-1111-4111-8111-111111111111",
				jobId: "22222222-2222-4222-8222-222222222222",
			}).success,
		).toBe(true);
	});

	it("resolveRequiredScopes enforces every conditional, per-action, and fail-closed rule", () => {
		// Conditional scopes
		expect(resolveRequiredScopes("elnora_tasks_create", { title: "No msg" })).toEqual(["tasks:write"]);
		expect(resolveRequiredScopes("elnora_tasks_create", { message: "   " })).toEqual(["tasks:write"]);
		expect(resolveRequiredScopes("elnora_tasks_create", { message: "Design PCR" })).toEqual([
			"tasks:write",
			"messages:write",
		]);
		expect(resolveRequiredScopes("elnora_tasks_create", { message: "Design PCR", stream: true })).toEqual([
			"tasks:write",
			"messages:write",
			"tasks:read",
			"messages:read",
		]);
		expect(resolveRequiredScopes("elnora_tasks_get", { includeMessages: false })).toEqual(["tasks:read"]);
		expect(resolveRequiredScopes("elnora_tasks_get", { includeMessages: true })).toEqual([
			"tasks:read",
			"messages:read",
		]);
		expect(resolveRequiredScopes("elnora_tasks_stopAgents", {})).toEqual([
			"tasks:write",
			"tasks:read",
			"messages:read",
		]);
		expect(resolveRequiredScopes("elnora_tasks_stopAgents", { agentId: "sub-1" })).toEqual(["tasks:write"]);
		expect(resolveRequiredScopes("elnora_tasks_stopAgents", { agent: "sub-1" })).toEqual(["tasks:write"]);

		// Multi-scope & public 1:1 tools
		expect(resolveRequiredScopes("elnora_tasks_attachments")).toEqual(["tasks:read", "files:read"]);
		expect(resolveRequiredScopes("elnora_tasks_withdrawQueued")).toEqual(["tasks:write", "messages:write"]);
		expect(resolveRequiredScopes("elnora_tasks_deleteAttachment")).toEqual(["tasks:write", "files:write"]);
		expect(resolveRequiredScopes("elnora_tasks_agents")).toEqual(["tasks:read", "messages:read"]);
		expect(resolveRequiredScopes("elnora_files_formats")).toEqual([]);
		expect(resolveRequiredScopes("elnora_whoami")).toEqual([]);
		expect(resolveRequiredScopes("elnora_health_check")).toEqual([]);

		// Per-action consolidated scopes
		expect(resolveRequiredScopes("elnora_models", { action: "catalogue" })).toEqual(["models:read"]);
		expect(resolveRequiredScopes("elnora_models", { action: "createBudgetRequest" })).toEqual(["usage:write"]);
		expect(resolveRequiredScopes("elnora_bulk", { action: "tasksArchive" })).toEqual(["tasks:write"]);
		expect(resolveRequiredScopes("elnora_bulk", { action: "filesUploadContent" })).toEqual(["files:write"]);
		expect(resolveRequiredScopes("elnora_credits_usage", { action: "balance" })).toEqual(["usage:read"]);
		expect(resolveRequiredScopes("elnora_credits_usage", { action: "createView" })).toEqual(["usage:write"]);

		// Fail-closed on unknown tools, missing/unknown actions, and prototype keys
		expect(resolveRequiredScopes("elnora_does_not_exist")).toBeUndefined();
		expect(resolveRequiredScopes("toString")).toBeUndefined();
		expect(resolveRequiredScopes("elnora_routines", {})).toBeUndefined();
		expect(resolveRequiredScopes("elnora_routines", { action: "approve" })).toBeUndefined();
		expect(resolveRequiredScopes("elnora_routines", { action: "constructor" })).toBeUndefined();
		expect(checkToolScopes("elnora_routines", ["routines:read"], { action: "delete" })).toEqual(["routines:write"]);
		expect(checkToolScopes("elnora_unknown_tool", ["*"])).toEqual(["tool_not_registered:elnora_unknown_tool"]);
	});

	it("isToolVisibleForScopes applies least-privilege and any-action visibility cleanly", () => {
		expect(isToolVisibleForScopes("elnora_files_formats", [])).toBe(true);
		expect(isToolVisibleForScopes("elnora_whoami", [])).toBe(true);
		expect(isToolVisibleForScopes("elnora_tasks_list", [])).toBe(false);
		expect(isToolVisibleForScopes("elnora_tasks_list", ["tasks:read"])).toBe(true);
		expect(isToolVisibleForScopes("elnora_tasks_stopAgents", ["tasks:write"])).toBe(true);

		// Consolidated tools: visible iff caller satisfies at least one action
		expect(isToolVisibleForScopes("elnora_models", ["usage:write"])).toBe(true);
		expect(isToolVisibleForScopes("elnora_models", ["tasks:read"])).toBe(false);
		expect(isToolVisibleForScopes("elnora_bulk", ["tasks:write"])).toBe(true);
		expect(isToolVisibleForScopes("elnora_bulk", ["tasks:read"])).toBe(false);

		// Legacy aliases + wildcard + unknown tool fail-closed
		expect(isToolVisibleForScopes("elnora_folders_roots", ["folders:read"])).toBe(true);
		expect(isToolVisibleForScopes("elnora_audit_list", ["*"])).toBe(true);
		expect(isToolVisibleForScopes("elnora_nonexistent", ["*"])).toBe(false);
	});

	it("preserves 8 MB maxOutputChars hints for bounded download/export/CSV tools", () => {
		expect(resolveMaxOutputChars("elnora_files_download")).toBe(BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS);
		expect(resolveMaxOutputChars("elnora_orgs_export", { action: "download" })).toBe(BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS);
		expect(resolveMaxOutputChars("elnora_orgs_export", { action: "status" })).toBe(DEFAULT_MAX_OUTPUT_CHARS);
		expect(resolveMaxOutputChars("elnora_credits_usage", { action: "eventsCsv" })).toBe(
			BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS,
		);
		expect(resolveMaxOutputChars("elnora_credits_usage", { action: "myActivityCsv" })).toBe(
			BOUNDED_PAYLOAD_MAX_OUTPUT_CHARS,
		);
		expect(resolveMaxOutputChars("elnora_credits_usage", { action: "balance" })).toBe(DEFAULT_MAX_OUTPUT_CHARS);
		expect(resolveMaxOutputChars("elnora_tasks_list")).toBe(DEFAULT_MAX_OUTPUT_CHARS);
	});

	it("tags sensitiveParams on free-text, PII, secret-adjacent, and bulk payload tools", () => {
		expect(getMcpToolDescriptor("elnora_tasks_create")?.sensitiveParams).toEqual(
			expect.arrayContaining(["message", "title", "fileRefs"]),
		);
		expect(getMcpToolDescriptor("elnora_account_update")?.sensitiveParams).toEqual(
			expect.arrayContaining(["firstName", "lastName"]),
		);
		expect(getMcpToolDescriptor("elnora_connections")?.sensitiveParams).toEqual(
			expect.arrayContaining(["headers", "secretId", "url", "allowedTools"]),
		);
		expect(getMcpToolDescriptor("elnora_orgs_invitationInfo")?.sensitiveParams).toContain("token");
		expect(getMcpToolDescriptor("elnora_bulk")?.sensitiveParams).toEqual(
			expect.arrayContaining(["ids", "uploads", "unsharePairs"]),
		);
	});

	it("keeps all 216 MCP-eligible CLI commands 100% aligned with the 131-tool MCP catalog", () => {
		const cliCommands = buildRegistry()
			.all()
			.filter((c) => c.annotations?.exposeInMcp !== false && !c.annotations?.internal);
		expect(cliCommands).toHaveLength(216);

		const catalogByName = new Map(buildMcpToolCatalog().map((t) => [t.name, t]));
		for (const cmd of cliCommands) {
			expect(cmd.annotations?.mcpScopes, `${cmd.name} missing mcpScopes`).toBeDefined();
			expect(cmd.annotations?.apiRoute, `${cmd.name} missing apiRoute`).toBeDefined();

			if (cmd.annotations?.hostedMcpExcluded) continue;

			const grp = cmd.annotations?.mcpGroup;
			const toolName = grp ? grp.tool : `elnora_${cmd.name.replace(/\./g, "_")}`;
			const desc = catalogByName.get(toolName);
			expect(desc, `${cmd.name} -> ${toolName} missing from MCP catalog`).toBeDefined();

			const catalogScopes = grp ? TOOL_ACTION_SCOPES[toolName]?.[grp.action] : TOOL_SCOPES[toolName];
			expect(catalogScopes, `${cmd.name} -> ${toolName}.${grp?.action ?? ""} missing scopes`).toBeDefined();
			expect([...(cmd.annotations?.mcpScopes ?? [])].sort()).toEqual([...(catalogScopes ?? [])].sort());
		}

		// Explicitly confirm files.formats reconciliation across CLI and MCP.
		const formatsCmd = cliCommands.find((c) => c.name === "files.formats");
		expect(formatsCmd?.annotations?.mcpScopes).toEqual([]);
		expect(TOOL_SCOPES.elnora_files_formats).toEqual([]);
	});

	it("exportAtifToolDefinitions() returns 131 valid ATIF-v1.7 tool definitions", () => {
		const defs = exportAtifToolDefinitions();
		expect(defs).toHaveLength(131);

		for (const def of defs) {
			expect(def.name).toMatch(/^elnora_[a-z0-9-]+(?:_[a-zA-Z0-9-]+)*$/);
			expect(def.description.length).toBeGreaterThan(5);
			expect(def.parameters.$schema).toBeUndefined();
			expect(def.parameters.type).toBe("object");
			expect(def.parameters.oneOf).toBeUndefined();
			expect(def.parameters.anyOf).toBeUndefined();
			expect(def.parameters.properties).toBeDefined();
		}

		// Scope-filtered export returns only tools visible to the granted scopes
		const publicOnly = exportAtifToolDefinitions({ scopes: [] });
		expect(publicOnly.map((d) => d.name).sort()).toEqual([
			"elnora_files_formats",
			"elnora_health_check",
			"elnora_orgs_invitationInfo",
			"elnora_orgs_list",
			"elnora_whoami",
		]);
	});

	it("src/registry/ source files have zero CLI or filesystem dependencies", () => {
		const registryDir = join(process.cwd(), "src", "registry");
		for (const file of readdirSync(registryDir).filter((f) => f.endsWith(".ts"))) {
			const src = readFileSync(join(registryDir, file), "utf-8");
			expect(src, `${file} must not import commander`).not.toMatch(/from\s+["']commander["']/);
			expect(src, `${file} must not import picocolors`).not.toMatch(/from\s+["']picocolors["']/);
			expect(src, `${file} must not import node:fs`).not.toMatch(/["'](?:node:)?fs["']/);
			expect(src, `${file} must not call process.exit`).not.toMatch(/\bprocess\.exit\b/);
		}
	});
});

describe("scripts/gen-skills.ts — deterministic Agent Skill generation", () => {
	it("generates all 18 valid < 500-line skills, retires elnora-projects, and emits zero stale --project flags", () => {
		const outDir = makeTempDir("elnora-skills-");
		// Seed a retired skill directory to verify automatic cleanup.
		mkdirSync(join(outDir, "elnora-projects"), { recursive: true });
		writeFileSync(join(outDir, "elnora-projects", "SKILL.md"), "retired", "utf-8");

		const result = generateSkills(outDir);
		expect(result.retiredRemoved).toEqual(["elnora-projects"]);
		expect(existsSync(join(outDir, "elnora-projects"))).toBe(false);
		expect(result.generated).toHaveLength(18);

		const expectedDirs = [
			"elnora-account",
			"elnora-agent",
			"elnora-bulk",
			"elnora-connections",
			"elnora-credits-usage",
			"elnora-design",
			"elnora-files",
			"elnora-folders",
			"elnora-models",
			"elnora-orgs",
			"elnora-platform",
			"elnora-review",
			"elnora-routines",
			"elnora-search",
			"elnora-secrets",
			"elnora-skills",
			"elnora-sources",
			"elnora-tasks",
		];
		expect(result.generated.map((g) => g.name).sort()).toEqual(expectedDirs);

		for (const item of result.generated) {
			const content = readFileSync(item.path, "utf-8");
			expect(() => validateSkillMarkdown(item.name, content)).not.toThrow();
			expect(item.lines).toBeLessThan(500);
			expect(content).toContain("--compact");
			expect(content).toContain("elnora_");
			expect(content).not.toMatch(/--(?:target-project|project-id|project)\b/);
			expect(content).not.toMatch(/ToolUniverse/i);
		}

		// Deterministic: a second run produces byte-identical files.
		const firstRunTasks = readFileSync(join(outDir, "elnora-tasks", "SKILL.md"), "utf-8");
		generateSkills(outDir);
		expect(readFileSync(join(outDir, "elnora-tasks", "SKILL.md"), "utf-8")).toBe(firstRunTasks);
	});
});

describe("scripts/verify-manifest-sync.ts — platform capability manifest verification", () => {
	it("normalizes /api/v1 prefixes, casing, trailing slashes, and typed route parameters", () => {
		expect(normalizeRoutePath("/api/v1/Tasks/{taskId:guid}/Attachments/{aid:guid}/content/")).toBe(
			"/tasks/{param}/attachments/{param}/content",
		);
		expect(normalizeRoutePath("/health")).toBe("/health");
	});

	it("passes on an aligned manifest including internal helpers and ignores non-machine-callable routes", () => {
		const manifest: CapabilityManifest = {
			scopes: [...ALL_SCOPES],
			operations: [
				{ method: "GET", path: "/api/v1/auth/whoami", machine_callable: true, scopes: [] },
				{ method: "GET", path: "/api/v1/formats", machine_callable: true, scopes: [] },
				{ method: "GET", path: "/api/v1/tasks/{taskId:guid}", machine_callable: true, scopes: ["tasks:read"] },
				{
					method: "DELETE",
					path: "/api/v1/tasks/{id}/queued-messages/{queuedId}",
					machine_callable: true,
					scopes: ["tasks:write", "messages:write"],
				},
				{
					method: "DELETE",
					path: "/api/v1/tasks/{id}/attachments/{aid}",
					machine_callable: true,
					scopes: ["tasks:write", "files:write"],
				},
				{
					method: "GET",
					path: "/api/v1/tasks/{id}/agents",
					machine_callable: true,
					scopes: ["tasks:read", "messages:read"],
				},
				{
					method: "POST",
					path: "/api/v1/model-settings/budget-requests",
					machine_callable: true,
					scopes: ["usage:write"],
				},
				{
					method: "POST",
					path: "/api/v1/auth/stream-token",
					machine_callable: true,
					scopes: ["tasks:read", "messages:read", "tasks:write"],
				},
				// Interactive-only route must be skipped cleanly
				{ method: "POST", path: "/api/v1/routines/{id}/approve", machine_callable: false, scopes: [] },
			],
		};

		const report = verifyManifestSync(manifest);
		expect(report.ok).toBe(true);
		expect(report.checkedOperations).toBe(8);
		expect(report.helperOperations).toEqual(["POST /auth/stream-token"]);
		expect(report.unmappedOperations).toEqual([]);
		expect(report.scopeMismatches).toEqual([]);
		expect(report.missingScopesInRegistry).toEqual([]);
		expect(report.extraScopesInRegistry).toEqual([]);
	});

	it("fails cleanly with actionable diffs on unmapped routes, scope drift, or scope catalog mismatch", () => {
		const drifted: CapabilityManifest = {
			scopes: [...ALL_SCOPES.filter((s) => s !== "feedback:write"), "invented:read"],
			operations: [
				{ method: "GET", path: "/api/v1/tasks/{id}/agents", machine_callable: true, scopes: ["tasks:read"] },
				{ method: "POST", path: "/api/v1/new-feature/run", machine_callable: true, scopes: ["tasks:write"] },
			],
		};

		const report = verifyManifestSync(drifted);
		expect(report.ok).toBe(false);
		expect(report.missingScopesInRegistry).toEqual(["invented:read"]);
		expect(report.extraScopesInRegistry).toEqual(["feedback:write"]);
		expect(report.unmappedOperations).toHaveLength(1);
		expect(report.unmappedOperations[0].route).toBe("POST /new-feature/run");
		expect(report.scopeMismatches).toHaveLength(1);
		expect(report.scopeMismatches[0].route).toBe("GET /tasks/{param}/agents");
	});
});

describe("scripts/gen-docs-reference.ts — Fumadocs CLI & scopes reference", () => {
	it("generates all 25 CLI group pages plus run.mdx, whoami.mdx, and 28-scope scopes.mdx", () => {
		const outDir = makeTempDir("elnora-docs-");
		const result = generateDocsReference(outDir);

		expect(result.groupPages).toEqual(
			expect.arrayContaining([
				"routines",
				"skills",
				"credits",
				"usage",
				"limits",
				"sources",
				"connections",
				"models",
				"design",
				"secrets",
				"bulk",
				"tasks",
				"files",
				"folders",
			]),
		);
		expect(existsSync(join(outDir, "run.mdx"))).toBe(true);
		expect(existsSync(join(outDir, "whoami.mdx"))).toBe(true);
		expect(existsSync(join(outDir, "scopes.mdx"))).toBe(true);
		expect(existsSync(join(outDir, "index.mdx"))).toBe(true);

		const meta = JSON.parse(readFileSync(join(outDir, "meta.json"), "utf-8")) as { pages: string[] };
		expect(meta.pages).toContain("index");
		expect(meta.pages).toContain("scopes");
		expect(meta.pages).toContain("run");
		expect(meta.pages).toContain("whoami");

		const scopesMdx = readFileSync(join(outDir, "scopes.mdx"), "utf-8");
		for (const scope of ALL_SCOPES) {
			expect(scopesMdx).toContain(`\`${scope}\``);
		}
	});
});
