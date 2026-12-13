import { describe, it, expect } from "vitest";
import * as entry from "../src/index";

// The Worker's entry module may only export functions and handlers.
//
// The local runtime (`wrangler dev`) treats every named export of the entry
// module as a possible entrypoint and refuses to start if one is anything
// else. On 10 Nov 2026 a number was exported from index.ts so a test could
// read it. Production deploys carried on, these tests carried on, and the
// local sandbox stopped starting for four weeks without anyone seeing it.
//
// A constant a test needs lives in its own file (see brain-limits.ts).

describe("the Worker's entry module", () => {
	it("exports nothing but functions, classes and the default handler", () => {
		const wrong = Object.entries(entry)
			.filter(([name]) => name !== "default")
			.filter(([, value]) => typeof value !== "function")
			.map(([name, value]) => `${name} (${typeof value})`);
		expect(wrong, "move these out of index.ts into their own file, or the local sandbox will not start").toEqual([]);
	});

	it("has a default handler that answers requests", () => {
		expect(typeof entry.default.fetch).toBe("function");
	});
});
