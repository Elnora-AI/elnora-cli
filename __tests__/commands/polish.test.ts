import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addDoctorCommand } from "../../src/commands/doctor.js";
import { addOpenCommand, URLS } from "../../src/commands/open.js";
import { addWhoamiCommand } from "../../src/commands/whoami.js";
import { ElnoraApiClient } from "../../src/lib/client.js";

describe("doctor command", () => {
	test("registers on program", () => {
		const program = new Command();
		addDoctorCommand(program);
		const cmd = program.commands.find((c) => c.name() === "doctor");
		expect(cmd).toBeDefined();
		expect(cmd?.description()).toContain("Check");
	});
});

describe("whoami command", () => {
	const origOutTTY = process.stdout.isTTY;

	beforeEach(() => {
		vi.stubEnv("ELNORA_API_KEY", "elnora_live_made_up_test_key");
		Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
	});

	afterEach(() => {
		Object.defineProperty(process.stdout, "isTTY", { value: origOutTTY, configurable: true });
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	test("registers on program", () => {
		const program = new Command();
		addWhoamiCommand(program);
		const cmd = program.commands.find((c) => c.name() === "whoami");
		expect(cmd).toBeDefined();
	});

	test("whoami prints names without escape codes", async () => {
		const esc = "\u001b]52;c;aGk=\u0007";
		vi.spyOn(ElnoraApiClient.prototype, "get").mockResolvedValue({
			userId: 7,
			email: `ada@example.com${esc}`,
			displayName: `Ada${esc}\nRole:          Owner`,
			organizationId: `org-1${esc}`,
			organizationName: `Lab${esc}`,
			role: `Member${esc}`,
			authType: `ApiKey${esc}`,
			scopes: [`tasks:read${esc}`, "files:read"],
		});
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const program = new Command();
		addWhoamiCommand(program);
		await program.parseAsync(["whoami"], { from: "user" });

		const lines = log.mock.calls
			.map(([text = ""]) => text)
			.join("\n")
			.split("\n");
		expect(lines.slice(3)).toEqual([
			"User:          Ada]52;c;aGk=Role:          Owner <ada@example.com]52;c;aGk=> (#7)",
			"Organization:  Lab]52;c;aGk= (org-1]52;c;aGk=)",
			"Role:          Member]52;c;aGk=",
			"Auth type:     ApiKey]52;c;aGk=",
			"Scopes:        tasks:read]52;c;aGk= files:read",
			"",
		]);
	});
});

describe("open command", () => {
	test("registers on program", () => {
		const program = new Command();
		addOpenCommand(program);
		const cmd = program.commands.find((c) => c.name() === "open");
		expect(cmd).toBeDefined();
		expect(cmd?.description()).toContain("browser");
	});

	test("every platform link is the home page or a settings section", () => {
		const sections: Record<string, string[]> = {
			"/settings": ["api-keys", "integrations", "knowledge-base", "routines", "skills"],
			"/settings/organization": ["billing", "models", "usage"],
		};
		const wrong = Object.values(URLS).filter((link) => {
			const url = new URL(link);
			if (url.host !== "platform.elnora.ai" || link === "https://platform.elnora.ai") return false;
			return !sections[url.pathname]?.includes(url.searchParams.get("section") ?? "");
		});
		expect(wrong).toEqual([]);
	});
});
