import { describe, expect, it } from "vitest";
import { NEUTRAL_PROFILE } from "../src/identity";
import { formatMoodBlock, MOODS } from "../src/mood";

// The companion is told the owner's mood by name. No pronoun is assumed for anyone.
const ALEX = { ...NEUTRAL_PROFILE, user_name: "Alex" };

describe("the mood, as the companion is told it", () => {
	for (const { id } of MOODS) {
		it(`${id} names the owner, and leaves nothing unfilled`, () => {
			const said = formatMoodBlock(id, ALEX);
			expect(said).toMatch(/^## Alex's mood right now\nAlex has set Alex's mood to \*\*/);
			expect(said).not.toMatch(/\b(she|he|her|him|hers|his)\b/i);
			expect(said).not.toMatch(/[{}]/);
		});
	}

	it("reads properly in the middle of a sentence", () => {
		expect(formatMoodBlock("bad_day", ALEX)).toContain("Meet Alex where Alex is");
		expect(formatMoodBlock("leave_me_alone", ALEX)).toContain("Not distress — Alex just doesn't want company");
	});
});
