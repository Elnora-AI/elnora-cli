import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isBinaryFile } from "../../src/lib/formats.generated.js";

interface BinaryCase {
	name: string;
	contentType: string | null;
	storedExtension?: string;
	binary: boolean;
	why: string;
}

const { cases } = JSON.parse(readFileSync(new URL("../fixtures/binary-vectors.json", import.meta.url), "utf8")) as {
	cases: BinaryCase[];
};

describe("isBinaryFile", () => {
	it("matches every shared case", () => {
		expect(cases).toHaveLength(46);
		const wrong = cases.filter((c) => isBinaryFile(c.name, c.contentType, c.storedExtension) !== c.binary);
		expect(wrong).toEqual([]);
	});
});
