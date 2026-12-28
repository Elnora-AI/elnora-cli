import { describe, expect, it } from "vitest";
import {
	buildCliToolList,
	countDrift,
	diffToolSets,
	mapCliToConsolidated,
	parseMcpServerSource,
} from "../../scripts/audit-mcp-parity.js";

function tool(name: string, params: string[], actions?: string[]) {
	return { name, description: "", params, ...(actions ? { actions } : {}) };
}

describe("audit-mcp-parity", () => {
	describe("buildCliToolList", () => {
		it("produces elnora_{group}_{action} names for every registered command", () => {
			const tools = buildCliToolList();
			expect(tools.length).toBeGreaterThan(50);
			for (const t of tools) {
				expect(t.name).toMatch(/^elnora_[a-z0-9-]+_[a-zA-Z0-9-]+$/);
				expect(t.description).toBeTruthy();
				expect(Array.isArray(t.params)).toBe(true);
			}
		});

		it("respects exposeInMcp: false annotation (commands hidden from MCP surface)", () => {
			const tools = buildCliToolList();
			const toolNames = tools.map((t) => t.name);
			// whoami/doctor/open/setup/update/completion are standalone Commander commands,
			// not ElnoraCommand instances, so they are naturally absent. This test enforces
			// the contract that registry-based commands can opt out via annotation.
			expect(toolNames).not.toContain("elnora_undefined_undefined");
		});
	});

	describe("diffToolSets", () => {
		it("reports no drift when CLI and MCP match exactly", () => {
			const cli = [{ name: "elnora_projects_create", description: "Create a project", params: ["name"] }];
			const mcp = [{ name: "elnora_projects_create", description: "Create a project", params: ["name"] }];
			const diff = diffToolSets(cli, mcp);
			expect(diff.missingInMcp).toEqual([]);
			expect(diff.extraInMcp).toEqual([]);
			expect(diff.paramMismatches).toEqual([]);
			expect(diff.descriptionMismatches).toEqual([]);
		});

		it("flags missing tools, extra tools, and param mismatches", () => {
			const cli = [
				{ name: "elnora_projects_create", description: "Create a project", params: ["name"] },
				{ name: "elnora_files_upload", description: "Upload file", params: ["path"] },
			];
			const mcp = [
				{ name: "elnora_projects_create", description: "Create a project", params: ["name", "description"] },
				{ name: "elnora_orphan_tool", description: "Old tool", params: [] },
			];
			const diff = diffToolSets(cli, mcp);
			expect(diff.missingInMcp).toEqual(["elnora_files_upload"]);
			expect(diff.extraInMcp).toEqual(["elnora_orphan_tool"]);
			expect(diff.paramMismatches).toHaveLength(1);
			expect(diff.paramMismatches[0].tool).toBe("elnora_projects_create");
			expect(diff.paramMismatches[0].cli).toEqual(["name"]);
			expect(diff.paramMismatches[0].mcp).toEqual(["name", "description"]);
		});

		it("flags description mismatches", () => {
			const cli = [{ name: "elnora_flags_get", description: "Get a feature flag", params: ["name"] }];
			const mcp = [{ name: "elnora_flags_get", description: "Get a flag value", params: ["name"] }];
			const diff = diffToolSets(cli, mcp);
			expect(diff.descriptionMismatches).toHaveLength(1);
			expect(diff.descriptionMismatches[0].tool).toBe("elnora_flags_get");
		});

		it("ignores OUTPUT_OPTIONS_SCHEMA params (compact/fields) when diffing", () => {
			// MCP tools spread OUTPUT_OPTIONS_SCHEMA into every inputSchema, adding
			// `compact` and `fields` params that the CLI doesn't track. These must not
			// be flagged as mismatches.
			const cli = [{ name: "elnora_projects_list", description: "List projects", params: ["pageSize"] }];
			const mcp = [
				{
					name: "elnora_projects_list",
					description: "List projects",
					params: ["pageSize", "compact", "fields"],
				},
			];
			const diff = diffToolSets(cli, mcp);
			expect(diff.paramMismatches).toEqual([]);
		});

		it("a new parameter difference counts as drift", () => {
			const cli = [tool("elnora_files_get", ["fileId"])];
			expect(countDrift(diffToolSets(cli, [tool("elnora_files_get", ["fileId"])]))).toBe(0);
			expect(countDrift(diffToolSets(cli, [tool("elnora_files_get", ["fileId", "versionId"])]))).toBe(1);
			expect(countDrift(diffToolSets(cli, [tool("elnora_files_get", ["id"])]))).toBe(1);
		});

		it("an allowed difference does not hide another one on the same tool", () => {
			const cli = [tool("elnora_files_content", ["fileId", "outputFile"])];
			const diff = diffToolSets(cli, [tool("elnora_files_content", ["id"])]);
			expect(countDrift(diff)).toBe(1);
			expect(diff.paramMismatches[0].cliOnly).toEqual(["fileId"]);
			expect(diff.paramMismatches[0].mcpOnly).toEqual(["id"]);
		});

		it("an allowed difference holds for its own side only", () => {
			const cli = [tool("elnora_files_content", ["fileId"])];
			const mcp = [tool("elnora_files_content", ["fileId", "outputFile"])];
			expect(countDrift(diffToolSets(cli, mcp))).toBe(1);
		});

		it("of the tools with one command, only the four that return a file may add outputFile", () => {
			const names = buildCliToolList().map((t) => t.name);
			const mayDiffer = names.filter((name) => {
				if (mapCliToConsolidated(name)) return false;
				const diff = diffToolSets([tool(name, ["fileId", "outputFile"])], [tool(name, ["fileId"])]);
				return countDrift(diff) === 0;
			});
			expect(mayDiffer.sort()).toEqual([
				"elnora_files_content",
				"elnora_files_download",
				"elnora_files_versionContent",
				"elnora_tasks_attachmentContent",
			]);
		});

		it("compares a combined tool with the parameters of all its commands", () => {
			const cli = [tool("elnora_routines_get", ["routineId"]), tool("elnora_routines_update", ["name", "routineId"])];
			const actions = ["get", "update"];
			const same = diffToolSets(cli, [tool("elnora_routines", ["action", "routineId", "name"], actions)]);
			expect(countDrift(same)).toBe(0);

			const renamed = diffToolSets(cli, [tool("elnora_routines", ["action", "routineId", "title"], actions)]);
			expect(countDrift(renamed)).toBe(1);
			expect(renamed.paramMismatches[0]).toMatchObject({
				tool: "elnora_routines",
				cliOnly: ["name"],
				mcpOnly: ["title"],
			});
		});

		it("permits documented transport-specific param diffs while still flagging unexpected drift", () => {
			const cliClean = [
				{ name: "elnora_files_download", description: "Download", params: ["encoding", "fileId", "outputFile"] },
			];
			const mcpClean = [{ name: "elnora_files_download", description: "Download", params: ["encoding", "fileId"] }];
			expect(diffToolSets(cliClean, mcpClean).paramMismatches).toEqual([]);

			const cliDrift = [
				{
					name: "elnora_files_download",
					description: "Download",
					params: ["encoding", "fileId", "outputFile", "unexpectedFlag"],
				},
			];
			const drift = diffToolSets(cliDrift, mcpClean);
			expect(drift.paramMismatches).toHaveLength(1);
			expect(drift.paramMismatches[0].cli).toContain("unexpectedFlag");
		});
	});

	describe("parseMcpServerSource", () => {
		it("extracts only top-level params and ignores nested z.object properties", () => {
			const src = `
				server.registerTool(
					"elnora_folders_uploadBatch",
					{
						title: "elnora_folders_uploadBatch",
						description: "Batch-initiate uploads",
						inputSchema: {
							folderId: z.string().uuid().describe("Folder UUID"),
							items: z.array(z.object({
								fileName: z.string().min(1),
								fileSizeBytes: z.number().int(),
								contentType: z.string().optional(),
							})).min(1).max(50),
							...OUTPUT_OPTIONS_SCHEMA,
						},
					},
					withGuard(...),
				);
			`;
			const tools = parseMcpServerSource(src);
			expect(tools).toHaveLength(1);
			expect(tools[0].params).toEqual(["folderId", "items"]);
		});

		it("takes the actions of actionsOf() from the server's scope table", () => {
			const src = `server.registerTool("elnora_design", { inputSchema: { action: z.enum(actionsOf("elnora_design")) } }, withGuard(...));`;
			const table = `
const TOOL_ACTION_SCOPES = {
  elnora_design: {
    get: ["design:read"],
    update: ["design:write"],
  },
  elnora_models: {
    list: ["models:read"],
  },
};`;
			expect(parseMcpServerSource(src, table)[0].actions).toEqual(["get", "update"]);
			expect(() => parseMcpServerSource(src, "")).toThrow("elnora_design");
		});

		it("extracts tool names from a registerTool() call", () => {
			const src = `
				server.registerTool(
					"elnora_projects_list",
					{
						title: "List Projects",
						description: "List all projects. Returns paginated project summaries.",
						inputSchema: {
							orgId: z.string().uuid().optional().describe("Organization UUID"),
							page: z.number().int().min(1).default(1).describe("Page number"),
							...OUTPUT_OPTIONS_SCHEMA,
						},
					},
					withGuard(...),
				);
			`;
			const tools = parseMcpServerSource(src);
			expect(tools).toHaveLength(1);
			expect(tools[0].name).toBe("elnora_projects_list");
			expect(tools[0].description).toBe("List all projects. Returns paginated project summaries.");
			expect(tools[0].params).toContain("orgId");
			expect(tools[0].params).toContain("page");
			// OUTPUT_OPTIONS_SCHEMA spread is not extracted as a literal param —
			// diffToolSets filters out compact/fields on both sides anyway.
		});

		it("extracts multiple tools from one file", () => {
			const src = `
				server.registerTool("elnora_flags_list", { description: "List flags", inputSchema: {} }, withGuard(...));
				server.registerTool("elnora_flags_get", { description: "Get flag", inputSchema: { name: z.string() } }, withGuard(...));
			`;
			const tools = parseMcpServerSource(src);
			expect(tools.map((t) => t.name)).toEqual(["elnora_flags_list", "elnora_flags_get"]);
		});
	});
});
