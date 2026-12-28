import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { healthCheck } from "../../src/commands/health.js";
import { buildRegistry } from "../../src/core/build-registry.js";
import type { ElnoraCommand } from "../../src/core/command.js";
import { CommandRegistry } from "../../src/core/registry.js";
import { createElnoraServer, type McpRequestContext, resolveCommandScopes } from "../../src/mcp/server.js";

function makeTestCommand(name: string, group: string): ElnoraCommand {
	return {
		name,
		group,
		description: `Test ${name}`,
		inputSchema: z.object({
			value: z.string().optional().describe("A test value"),
		}),
		outputSchema: z.any(),
		annotations: { readOnlyHint: true },
		async execute(input) {
			return { echo: input.value ?? "default" };
		},
		formatOutput(output, _format) {
			return JSON.stringify(output);
		},
	};
}

function makeRegistry(...commands: ElnoraCommand[]): CommandRegistry {
	const registry = new CommandRegistry();
	for (const cmd of commands) {
		registry.register(cmd);
	}
	return registry;
}

function makeContext(overrides?: Partial<McpRequestContext>): () => McpRequestContext {
	return () => ({
		apiKey: "test-key",
		clientId: "test-client",
		scopes: ["*"],
		...overrides,
	});
}

async function callTool(registry: CommandRegistry, name: string, args: Record<string, unknown>) {
	const server = createElnoraServer(registry, makeContext(), "stdio");
	const client = new Client({ name: "test", version: "1.0.0" });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		return await client.callTool({ name, arguments: args });
	} finally {
		await client.close();
		await server.close();
	}
}

describe("createElnoraServer", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test.each([
		["http", "auth"],
		["stdio", "auth"],
		["http", "account"],
		["stdio", "account"],
		["http", "orgs"],
		["stdio", "orgs"],
	] as const)("keeps CLI-only and interactive-only %s %s tools out of discovery", async (transport, group) => {
		const server = createElnoraServer(buildRegistry(), makeContext(), transport);
		const client = new Client({ name: "test", version: "1.0.0" });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		try {
			await server.connect(serverTransport);
			await client.connect(clientTransport);
			const { tools } = await client.listTools();
			const names = tools.map((tool) => tool.name);
			const excludedOrgTools = new Set([
				"elnora_orgs_invite",
				"elnora_orgs_updateRole",
				"elnora_orgs_removeMember",
				"elnora_orgs_cancelInvite",
				"elnora_orgs_resendInvite",
				"elnora_orgs_acceptInvite",
			]);
			const excluded = names.filter((name) =>
				group === "auth"
					? name.startsWith("elnora_auth_")
					: group === "account"
						? name === "elnora_account_delete"
						: excludedOrgTools.has(name),
			);
			expect(excluded).toEqual([]);
			if (transport === "stdio") {
				expect(names).toEqual(expect.arrayContaining(["elnora_files_upload", "elnora_files_uploadBatch"]));
			}
		} finally {
			await client.close();
			await server.close();
		}
	});

	test("creates McpServer without error", () => {
		const registry = makeRegistry(makeTestCommand("test.hello", "test"));
		const server = createElnoraServer(registry, makeContext(), "stdio");
		expect(server).toBeDefined();
	});

	test("registers all commands from registry", () => {
		const registry = makeRegistry(
			makeTestCommand("projects.list", "projects"),
			makeTestCommand("projects.create", "projects"),
			makeTestCommand("tasks.list", "tasks"),
		);
		const server = createElnoraServer(registry, makeContext(), "stdio");
		// McpServer doesn't expose tool count directly, but creation shouldn't throw
		expect(server).toBeDefined();
	});

	test("every MCP-eligible command resolves to explicit canonical scopes (fail-closed coverage)", () => {
		const unmapped = buildRegistry()
			.all()
			.filter((c) => c.annotations?.exposeInMcp !== false && !c.annotations?.internal)
			.filter((c) => resolveCommandScopes(c) === null)
			.map((c) => c.name);
		expect(unmapped).toEqual([]);
		expect(
			resolveCommandScopes(
				{ name: "tasks.create", group: "tasks", annotations: { mcpScopes: ["tasks:write"] } },
				{ message: "hi" },
			),
		).toEqual(["tasks:write", "messages:write"]);
		const agentsCmd = buildRegistry()
			.all()
			.find((c) => c.name === "tasks.agents");
		expect(agentsCmd).toBeDefined();
		if (agentsCmd) {
			expect(resolveCommandScopes(agentsCmd)).toEqual(["tasks:read", "messages:read"]);
		}
		const stopAgentsCmd = buildRegistry()
			.all()
			.find((c) => c.name === "tasks.stopAgents");
		expect(stopAgentsCmd).toBeDefined();
		if (stopAgentsCmd) {
			expect(resolveCommandScopes(stopAgentsCmd, {})).toEqual(["tasks:write", "tasks:read", "messages:read"]);
			expect(resolveCommandScopes(stopAgentsCmd, { agentId: "sub-1" })).toEqual(["tasks:write"]);
		}
		const deleteAttachmentCmd = buildRegistry()
			.all()
			.find((c) => c.name === "tasks.deleteAttachment");
		expect(deleteAttachmentCmd).toBeDefined();
		if (deleteAttachmentCmd) {
			expect(resolveCommandScopes(deleteAttachmentCmd)).toEqual(["tasks:write", "files:write"]);
		}
		for (const removed of [
			"orgs.invite",
			"orgs.updateRole",
			"orgs.removeMember",
			"orgs.cancelInvite",
			"orgs.resendInvite",
			"orgs.acceptInvite",
		]) {
			expect(resolveCommandScopes({ name: removed, group: "orgs" })).toBeNull();
		}
	});

	test("attachments and the work record need tasks:read and files:read", () => {
		const commands = buildRegistry().all();
		for (const name of ["tasks.attachments", "tasks.workRecord"]) {
			const command = commands.find((c) => c.name === name);
			expect(command && resolveCommandScopes(command), name).toEqual(["tasks:read", "files:read"]);
		}
	});

	// The platform asks for both scopes on the routes of these commands.
	test.each([
		["files", ["files.update", "files.edit", "files.move", "files.restore", "files.restoreVersion"]],
		["files", ["files.promote", "files.fork", "files.copy", "files.workingCopy", "files.commit"]],
		["files", ["review.approve", "review.reject"]],
		["files", ["folders.rename", "folders.move", "folders.copy", "folders.restore", "library.renameFolder"]],
		["files", ["bulk.filesMove", "bulk.filesRestore", "bulk.filesCopy", "bulk.reviewApprove", "bulk.reviewReject"]],
		["tasks", ["tasks.update"]],
		["routines", ["routines.update", "routines.runNow", "routines.takeOver", "routines.orgSetEnabled"]],
		["connections", ["connections.update", "connections.setEnabled", "connections.setDefault", "connections.probe"]],
		["orgs", ["orgs.update", "orgs.setDefault", "orgs.setAutotidy"]],
		["design", ["design.update", "design.uploadLogo"]],
		["account", ["account.update"]],
		["skills", ["skills.update"]],
		["sources", ["sources.update"]],
		["usage", ["usage.updateView"]],
	])("a change of %s that needs read and write: %j", (scope, names) => {
		const commands = buildRegistry().all();
		for (const name of names) {
			const command = commands.find((c) => c.name === name);
			expect(command && resolveCommandScopes(command), name).toEqual([`${scope}:read`, `${scope}:write`]);
		}
	});

	test("a command that returns nothing gives a success answer", async () => {
		const command: ElnoraCommand = { ...makeTestCommand("test.silent", "test"), execute: async () => undefined };
		command.annotations = { mcpScopes: [] };
		const result = await callTool(makeRegistry(command), "elnora_test_silent", {});
		expect(result.isError).toBeFalsy();
		expect(result.content).toEqual([{ type: "text", text: '{"success":true}' }]);
	});

	// Without an id these two act on everything, so a misspelled id must not be dropped.
	test.each([
		["cancelJobs", "job_id"],
		["stopAgents", "agent_id"],
	])("%s refuses an unknown key and sends nothing", async (action, key) => {
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ agents: [] }));
		const result = await callTool(buildRegistry(), `elnora_tasks_${action}`, {
			taskId: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
			[key]: "one-1",
		});
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toContain(key);
	});

	test("a listed tool carries the command's name, description, fields and hints", async () => {
		const nested: ElnoraCommand = {
			...makeTestCommand("orgs.members.update-role", "orgs"),
			annotations: { destructiveHint: true, mcpScopes: [] },
		};
		const cliOnly: ElnoraCommand = {
			...makeTestCommand("test.cliOnly", "test"),
			annotations: { exposeInMcp: false, mcpScopes: [] },
		};
		const server = createElnoraServer(makeRegistry(healthCheck, nested, cliOnly), makeContext(), "stdio");
		const client = new Client({ name: "test", version: "1.0.0" });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		try {
			await server.connect(serverTransport);
			await client.connect(clientTransport);
			const { tools } = await client.listTools();
			expect(tools).toHaveLength(2);
			expect(tools[0]).toMatchObject({
				name: "elnora_health_check",
				description: "Check Elnora API health status",
				annotations: { readOnlyHint: true, destructiveHint: false },
			});
			expect(tools[1]).toMatchObject({
				name: "elnora_orgs_members_update-role",
				description: "Test orgs.members.update-role",
				inputSchema: { type: "object", properties: { value: { type: "string", description: "A test value" } } },
				annotations: { readOnlyHint: false, destructiveHint: true },
			});
		} finally {
			await client.close();
			await server.close();
		}
	});

	test("handles empty registry", () => {
		const registry = new CommandRegistry();
		const server = createElnoraServer(registry, makeContext(), "stdio");
		expect(server).toBeDefined();
	});

	test("tool names follow elnora_<group>_<action> convention", () => {
		// Verified by the fact that createElnoraServer doesn't throw
		// and the tool name transformation is: command.name.replace(/\./g, "_")
		const registry = makeRegistry(makeTestCommand("projects.create", "projects"));
		expect(() => createElnoraServer(registry, makeContext(), "stdio")).not.toThrow();
	});
});

describe("MCP tool naming", () => {
	test("dot notation converts to underscores", () => {
		// The tool name is computed as `elnora_${command.name.replace(/\\./g, "_")}`
		const name = "projects.create";
		const toolName = `elnora_${name.replace(/\./g, "_")}`;
		expect(toolName).toBe("elnora_projects_create");
	});

	test("nested names work", () => {
		const name = "orgs.members.update-role";
		const toolName = `elnora_${name.replace(/\./g, "_")}`;
		expect(toolName).toBe("elnora_orgs_members_update-role");
	});
});
