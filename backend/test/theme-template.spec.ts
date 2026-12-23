import { describe, expect, it } from "vitest";
import { COLOR_SLOTS, FONT_KEYS, FONT_SLOTS, parseDecorImport } from "../src/decor";
import { inOnePiece, themeTemplate } from "../../shared/theme-template";

const REGISTRY = {
	colors: COLOR_SLOTS,
	fonts: FONT_SLOTS,
	font_options: FONT_KEYS.map((key) => ({ key })),
};
const EMPTY = { colors: {}, fonts: {} };

describe("the theme template goes out and comes back", () => {
	it("holds every colour and font, and reads back exactly as it was written", () => {
		const report = parseDecorImport(themeTemplate(REGISTRY, EMPTY));
		expect(report.unmapped).toEqual([]);
		expect(report.unfilled).toEqual([]);
		expect(report.modes).toBe("both");
		for (const s of COLOR_SLOTS) expect(report.colors[s.key]).toMatchObject(s.neutral);
		for (const f of FONT_SLOTS) expect(report.fonts[f.key]?.pick).toBe(f.neutral);
	});

	it("starts from the theme that is open, not from the house's own colours", () => {
		const theme = { colors: { bg: { dark: "#0A1A12", light: "#F3F7EE" } }, fonts: { body: "atkinson-hyperlegible" } };
		const report = parseDecorImport(themeTemplate(REGISTRY, theme));
		expect(report.colors["bg"]).toMatchObject({ dark: "#0A1A12", light: "#F3F7EE" });
		expect(report.fonts.body?.pick).toBe("atkinson-hyperlegible");
	});

	it("offers every font there is, and each one can be read back", () => {
		for (const key of FONT_KEYS) {
			const text = themeTemplate(REGISTRY, { colors: {}, fonts: { disp: key } });
			expect(text).toContain(key);
			expect(parseDecorImport(text).fonts.disp?.pick).toBe(key);
		}
	});

	it("a name with a comment's ending in it can't break the template", () => {
		const colors = COLOR_SLOTS.map((s) => (s.key === "jay" ? { ...s, label: "*/ } x's bubble" } : s));
		expect(parseDecorImport(themeTemplate({ ...REGISTRY, colors }, EMPTY)).unfilled).toEqual([]);
	});
});

describe("the template, copied for a chat", () => {
	const copied = inOnePiece(themeTemplate(REGISTRY, EMPTY));

	it("is one block of code, and what's typed after it stays outside", () => {
		const lines = `${copied}I want it wintry`.split("\n");
		expect(lines[0]).toBe("```css");
		expect(lines.filter((l) => l.startsWith("```"))).toHaveLength(2);
		expect(lines.at(-1)).toBe("I want it wintry");
		expect(lines.at(-3)).toBe("```");
	});

	it("reads back the same, pasted straight into the box", () => {
		expect(parseDecorImport(copied)).toEqual(parseDecorImport(themeTemplate(REGISTRY, EMPTY)));
	});
});

describe("what a companion does with it", () => {
	const answer = themeTemplate(REGISTRY, { colors: { bg: { dark: "#0A1A12", light: "#F3F7EE" } }, fonts: {} });

	it("chat around the answer doesn't mix the two sets up", () => {
		const css = answer.slice(answer.indexOf("[data-mode"));
		const flipped = css.replace(/(\[data-mode="dark"\][^}]*\}\s*)(\[data-mode="light"\][^}]*\}\s*)/, "$2$1");
		for (const text of [css, flipped]) {
			const report = parseDecorImport("Here's your dark, misty theme!\n\n```css\n" + text + "```\n\nShall I make a light one bolder?");
			expect(report.colors["bg"]).toMatchObject({ dark: "#0A1A12", light: "#F3F7EE" });
			expect(report.unfilled).toEqual([]);
		}
	});

	it("two plain blocks are told apart by the words above them", () => {
		const report = parseDecorImport(
			"**Dark**\n```css\n:root { --bg: #111111; }\n```\n**Light**\n```css\n/* paper */\n:root { --bg: #EEEEEE; }\n```",
		);
		expect(report.colors["bg"]).toMatchObject({ dark: "#111111", light: "#EEEEEE" });
	});

	it("talk of dark above a plain first set doesn't turn it dark when the other one says so", () => {
		const report = parseDecorImport(
			'A dark and moody one:\n:root { --bg: #EEEEEE; }\n[data-theme="dark"] { --bg: #111111; }',
		);
		expect(report.colors["bg"]).toMatchObject({ dark: "#111111", light: "#EEEEEE" });
	});

	it("a colour crossed out in a comment is not used, and a missing last semicolon is forgiven", () => {
		const report = parseDecorImport(":root { --bg: #101314; /* --bg: #FFFFFF; */ --tx: #EEEEEE }");
		expect(report.colors["bg"].dark).toBe("#101314");
		expect(report.colors["tx"].dark).toBe("#EEEEEE");
	});

	it("only one set sent back is used for both, and says so", () => {
		const report = parseDecorImport('[data-mode="dark"] { --bg: #111111; }\n:root { --body: inter; }');
		expect(report.modes).toBe("single");
		expect(report.colors["bg"]).toMatchObject({ dark: "#111111", light: "#111111" });
	});
});
