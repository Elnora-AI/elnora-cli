import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { filterFields, formatOutput } from "../../src/lib/output.js";

describe("filterFields", () => {
	test("filters object to selected fields", () => {
		const data = { id: "1", name: "Test", description: "Long text", status: "active" };
		expect(filterFields(data, ["id", "name"])).toEqual({ id: "1", name: "Test" });
	});

	test("filters array of objects", () => {
		const data = [
			{ id: "1", name: "A", extra: "x" },
			{ id: "2", name: "B", extra: "y" },
		];
		expect(filterFields(data, ["id"])).toEqual([{ id: "1" }, { id: "2" }]);
	});

	test("handles items wrapper", () => {
		const data = { items: [{ id: "1", name: "A" }], total: 1 };
		const result = filterFields(data, ["id"]) as { items: unknown[]; total: number };
		expect(result.items).toEqual([{ id: "1" }]);
		expect(result.total).toBe(1);
	});

	test("ignores missing fields", () => {
		const data = { id: "1", name: "Test" };
		expect(filterFields(data, ["id", "nonexistent"])).toEqual({ id: "1" });
	});

	test("returns primitives unchanged", () => {
		expect(filterFields(42, ["id"])).toBe(42);
		expect(filterFields(null, ["id"])).toBe(null);
	});
});

describe("formatOutput", () => {
	test("json format — pretty printed", () => {
		const result = formatOutput({ id: "1" }, { format: "json" });
		expect(JSON.parse(result)).toEqual({ id: "1" });
		expect(result).toContain("\n"); // pretty printed
	});

	test("compact json — no whitespace", () => {
		const result = formatOutput({ id: "1", name: "Test" }, { format: "json", compact: true });
		expect(result).not.toContain("\n");
		expect(result).not.toContain("  ");
		expect(JSON.parse(result)).toEqual({ id: "1", name: "Test" });
	});

	test("csv format for array", () => {
		const result = formatOutput(
			[
				{ id: "1", name: "A" },
				{ id: "2", name: "B" },
			],
			{ format: "csv" },
		);
		expect(result).toContain("id,name");
		expect(result).toContain("1,A");
		expect(result).toContain("2,B");
	});

	test("csv format escapes commas", () => {
		const result = formatOutput([{ name: "foo, bar" }], { format: "csv" });
		expect(result).toContain('"foo, bar"');
	});

	test("csv format neutralizes spreadsheet formulas", () => {
		const result = formatOutput(
			[{ "=heading": "=1+1", label: "+label", reference: "@name", version: "-draft", count: -2 }],
			{ format: "csv" },
		);
		expect(result).toBe("'=heading,label,reference,version,count\n'=1+1,'+label,'@name,'-draft,-2");
	});

	test("csv format neutralizes leading tabs and quotes carriage returns", () => {
		const result = formatOutput([{ tab: "\ttext", cr: "\rtext" }], { format: "csv" });
		expect(result).toBe("tab,cr\n'\ttext,\"'\rtext\"");
	});

	test("csv format handles items wrapper", () => {
		const result = formatOutput({ items: [{ id: "1" }], total: 1 }, { format: "csv" });
		expect(result).toContain("id");
		expect(result).toContain("1");
	});

	test("applies field filtering", () => {
		const result = formatOutput(
			{ id: "1", name: "Test", secret: "hidden" },
			{ format: "json", fields: ["id", "name"] },
		);
		const parsed = JSON.parse(result);
		expect(parsed.id).toBe("1");
		expect(parsed.name).toBe("Test");
		expect(parsed.secret).toBeUndefined();
	});

	test("a raw field stays as it is at any depth, and the rest is still scrubbed", () => {
		const uploadUrl = "https://bucket.s3.amazonaws.com/k?X-Amz-Signature=0123abcd";
		const data = { items: [{ uploadUrl, note: uploadUrl }] };
		const options = { format: "json" as const, compact: true, rawFields: ["uploadUrl"] };
		expect(JSON.parse(formatOutput(data, options))).toEqual({
			items: [{ uploadUrl, note: "https://bucket.s3.amazonaws.com/k?[REDACTED]" }],
		});
	});

	test("scrubs credentials in output", () => {
		const result = formatOutput({ key: "elnora_live_orgA_abcdefgh12345678" }, { format: "json" });
		expect(result).toContain("[REDACTED]");
		expect(result).not.toContain("elnora_live_");
	});

	test("csv returns empty for empty array", () => {
		const result = formatOutput([], { format: "csv" });
		expect(result).toBe("");
	});
});

describe("table format", () => {
	test("renders an array as an aligned table with header + separator", () => {
		const result = formatOutput(
			[
				{ id: "1", name: "Alpha" },
				{ id: "22", name: "Beta" },
			],
			{ format: "table" },
		);
		const lines = result.split("\n");
		expect(lines[0]).toMatch(/^id\s+name$/);
		expect(lines[1]).toMatch(/^-+\s+-+$/);
		expect(lines[2]).toContain("Alpha");
		expect(lines[3]).toContain("Beta");
	});

	test("table format removes terminal control characters", () => {
		const data = { items: [{ "na\u001bme": "Al\u0007p\u009bha" }], "pa\u007fge": "1\r" };
		expect(formatOutput(data, { format: "table" })).toBe("name\n-----\nAlpha\n\npage=1");
		expect(formatOutput(data, { format: "json" })).toBe(JSON.stringify(data, null, 2));
	});

	test("renders an items wrapper as a table with a metadata footer", () => {
		const result = formatOutput({ items: [{ id: "1", name: "A" }], totalCount: 99, page: 1 }, { format: "table" });
		expect(result).toContain("id");
		expect(result).toContain("name");
		// Sibling scalars (pagination context) surfaced in a footer, not dropped.
		expect(result).toContain("totalCount=99");
		expect(result).toContain("page=1");
	});

	test("raw string is not redacted (lossless file content)", () => {
		// A 40+ char alphanumeric-with-digit string would be scrubbed if treated as data.
		const content = "seqid_ABCDEFGHIJ0123456789KLMNOPQRSTUVWX42";
		expect(formatOutput(content, { format: "table" })).toBe(content);
		expect(formatOutput(content, { format: "json" })).toBe(JSON.stringify(content, null, 2));
	});

	test("renders a single object as a key/value block", () => {
		const result = formatOutput({ id: "1", name: "Test" }, { format: "table" });
		expect(result).toMatch(/id\s+1/);
		expect(result).toMatch(/name\s+Test/);
		expect(result).not.toContain("---"); // not a columnar table
	});

	test("empty list → No results.", () => {
		expect(formatOutput([], { format: "table" })).toBe("No results.");
	});

	test("raw string passes through unboxed", () => {
		expect(formatOutput("# A protocol\nstep 1", { format: "table" })).toBe("# A protocol\nstep 1");
	});

	test("still scrubs credentials", () => {
		const result = formatOutput([{ key: "elnora_live_orgA_abcdefgh12345678" }], { format: "table" });
		expect(result).toContain("[REDACTED]");
		expect(result).not.toContain("elnora_live_");
	});

	test("applies --fields before rendering", () => {
		const result = formatOutput([{ id: "1", name: "A", secret: "x" }], { format: "table", fields: ["id", "name"] });
		expect(result).toContain("name");
		expect(result).not.toContain("secret");
	});
});

describe("markdown format", () => {
	test("renders an array as a GitHub pipe table", () => {
		const result = formatOutput(
			[
				{ id: "1", name: "A" },
				{ id: "2", name: "B" },
			],
			{ format: "markdown" },
		);
		const lines = result.split("\n");
		expect(lines[0]).toBe("| id | name |");
		expect(lines[1]).toBe("| --- | --- |");
		expect(lines[2]).toBe("| 1 | A |");
	});

	test("renders a single object as headed key/value", () => {
		const result = formatOutput({ id: "1", name: "Test" }, { format: "markdown" });
		expect(result).toContain("**id:** 1");
		expect(result).toContain("**name:** Test");
	});

	test("escapes pipe characters in cells", () => {
		const result = formatOutput([{ name: "a|b" }], { format: "markdown" });
		expect(result).toContain("a\\|b");
	});

	test("escapes backslashes as well as pipes (complete escaping)", () => {
		const result = formatOutput([{ path: "a\\b|c" }], { format: "markdown" });
		// input a\b|c → a\\b\|c
		expect(result).toContain("a\\\\b\\|c");
	});

	test("markdown cells and keys hold no escape codes", () => {
		const row = { "na\u001bme": "Al\u001b]52;c;aGk=\u0007pha\r\nBe\u009bta" };
		expect(formatOutput({ items: [row], "pa\u007fge": "1\u001b" }, { format: "markdown" })).toBe(
			"| name |\n| --- |\n| Al]52;c;aGk=pha Beta |\n\n_page: 1_",
		);
		expect(formatOutput(row, { format: "markdown" })).toBe("**name:** Al]52;c;aGk=pha Beta");
	});

	test("a markdown string loses escape codes and keeps its lines", () => {
		expect(formatOutput("# Title\u001b[2J\n\tstep\u0007 1\n", { format: "markdown" })).toBe("# Title[2J\n\tstep 1\n");
	});

	test("empty list → italic No results", () => {
		expect(formatOutput([], { format: "markdown" })).toBe("_No results._");
	});
});

test.each(["table", "csv", "markdown"] as const)(
	"%s output keeps prose that only looks like a credential",
	(format) => {
		const text = formatOutput([{ id: 1, content: "Marketing authorization: EMA" }], { format });
		expect(text).toContain("Marketing authorization: EMA");
	},
);

test("CSV shows a nested value as JSON", () => {
	const rows = [{ id: 1, member: { id: 7, name: "Ana" }, note: null }];
	expect(formatOutput(rows, { format: "csv" }).trim()).toBe('id,member,note\n1,"{""id"":7,""name"":""Ana""}",');
});

describe("table hyperlinks (single-object view)", () => {
	const saved: Record<string, string | undefined> = {};
	beforeEach(() => {
		saved.NO_COLOR = process.env.NO_COLOR;
		saved.FORCE_COLOR = process.env.FORCE_COLOR;
		delete process.env.NO_COLOR;
		process.env.FORCE_COLOR = "1"; // force color so OSC 8 is emitted
	});
	afterEach(() => {
		if (saved.NO_COLOR === undefined) delete process.env.NO_COLOR;
		else process.env.NO_COLOR = saved.NO_COLOR;
		if (saved.FORCE_COLOR === undefined) delete process.env.FORCE_COLOR;
		else process.env.FORCE_COLOR = saved.FORCE_COLOR;
	});

	test("wraps a URL value in an OSC 8 link", () => {
		const result = formatOutput({ url: "https://elnora.ai/x" }, { format: "table" });
		expect(result).toContain("\x1b]8;;https://elnora.ai/x\x07");
	});

	test("leaves non-URL values plain", () => {
		const result = formatOutput({ name: "Alpha" }, { format: "table" });
		expect(result).not.toContain("\x1b]8;;");
	});

	test("does not hyperlink inside columnar list tables (would break alignment)", () => {
		const result = formatOutput([{ url: "https://elnora.ai/x" }], { format: "table" });
		expect(result).not.toContain("\x1b]8;;");
	});

	test("does not wrap a URL value containing control chars in an OSC 8 link", () => {
		const evil = `https://a${String.fromCharCode(0x1b)}b`;
		const result = formatOutput({ url: evil }, { format: "table" });
		expect(result).not.toContain("\x1b]8;;");
	});
});
