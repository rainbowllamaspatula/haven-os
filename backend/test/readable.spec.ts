/**
 * The house works out what to write in on its main colours (look.ts, WRITING), so
 * a theme can pick any colour at all and the words on its buttons can still be read.
 */
import { describe, expect, it } from "vitest";
import { contrast, EASY, readableInk } from "../../shared/readable";
import { COLOR_SLOTS, decorCss, type DecorTokens } from "../src/decor";
import { WRITING } from "../src/look";

const both = (dark: string, light = dark) => ({ dark, light });
const theme = (colors: DecorTokens["colors"]): DecorTokens => ({ colors, fonts: {} });

/** What a theme's page is given, dark and light. */
function worn(tokens: DecorTokens | null) {
	const [dark, light] = decorCss(tokens).split("\n");
	const read = (block: string) => new Map([...block.matchAll(/--([\w-]+): (#[0-9A-F]{6});/g)].map((m) => [m[1], m[2]]));
	return [read(dark), read(light)];
}

describe("the measure", () => {
	it("is the web's: black and white are 21 apart, a colour and itself 1", () => {
		expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
		expect(contrast("#315C57", "#315C57")).toBe(1);
		// A known pair: this grey is the palest that's easy to read on white.
		expect(contrast("#767676", "#FFFFFF")).toBeGreaterThan(EASY);
		expect(contrast("#777777", "#FFFFFF")).toBeLessThan(EASY);
	});

	it("keeps the first colour that reads, and falls back to black or white", () => {
		expect(readableInk("#315C57", ["#142320", "#FFFFFF"])).toBe("#FFFFFF");
		expect(readableInk("#EDA94E", ["#12100E", "#FFFFFF"])).toBe("#12100E");
		expect(readableInk("#808080", ["#7F7F7F"])).toBe("#000000");
	});

	it("always finds one, whatever is behind", () => {
		for (let r = 0; r < 256; r += 15)
			for (let g = 0; g < 256; g += 15)
				for (let b = 0; b < 256; b += 15) {
					const behind = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
					expect(contrast(readableInk(behind, []), behind)).toBeGreaterThanOrEqual(EASY);
				}
	});
});

describe("words on this house's main colours", () => {
	const deepTeal = theme({
		teal: both("#315C57", "#315F5B"),
		"teal-ink": both("#142320", "#FFFFFF"),
		bronze: both("#D4A373", "#8A4A2B"),
		"bronze-ink": both("#21160F", "#FFFFFF"),
		tx: both("#F5F0E6", "#1C2929"),
		pure: both("#FFFFFF"),
	});
	const themes = [null, deepTeal, ...["#000000", "#FFFFFF", "#808080", "#C4692C", "#FFE94A", "#2B1B6B"].map((c) => theme(Object.fromEntries(COLOR_SLOTS.map((s) => [s.key, both(c)]))))];

	it.each(WRITING.map((w) => [w.name, w] as const))("--%s can be read in any theme, dark and light", (_name, w) => {
		for (const t of themes) for (const set of worn(t)) expect(contrast(set.get(w.name)!, set.get(w.on)!)).toBeGreaterThanOrEqual(EASY);
	});

	it("nothing else is sent: every other name is a slot of the theme's", () => {
		const own = new Set([...COLOR_SLOTS.map((s) => s.key), ...WRITING.map((w) => w.name)]);
		for (const set of worn(deepTeal)) expect([...set.keys()].filter((k) => !own.has(k))).toEqual([]);
	});
});
