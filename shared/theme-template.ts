/**
 * The theme template: a theme written out as text, for an owner to hand to their
 * companion (or any AI) instead of filling in every colour by hand. The answer is
 * pasted back into the Fuse Box, where parseDecorImport (backend/src/decor.ts) reads
 * it. backend/test/theme-template.spec.ts holds the two together.
 */
type Pair = { dark: string; light: string };

export type ThemeRegistry = {
	colors: Array<{ key: string; label: string; group: string; neutral: Pair }>;
	fonts: Array<{ key: string; label: string; neutral: string }>;
	font_options: Array<{ key: string }>;
};
export type ThemeTokens = { colors: Record<string, Pair>; fonts: Record<string, string> };

/** What is written on what. A house without one of these colours leaves its line out. */
const READ_ON: Array<[ink: string[], on: string[]]> = [
	[["tx", "tx2", "tx3", "teal-300"], ["bg", "surface", "surface-2"]],
	[["tx"], ["jay"]],
	[["pure"], ["teal"]],
	[["teal-ink"], ["teal-300"]],
	[["bronze-ink"], ["bronze"]],
	[["dusk-text"], ["dusk", "dusk-raised"]],
];

const names = (keys: string[]) => keys.map((k) => `--${k}`).join(", ");
/** A label can hold a name the owner chose, so it must not be able to end the comment. */
const note = (text: string) => `/* ${text.replace(/\*\//g, "")} */`;

export function themeTemplate(registry: ThemeRegistry, theme: ThemeTokens): string {
	const has = new Set(registry.colors.map((s) => s.key));
	const pairs = READ_ON.map(([ink, on]) => [ink.filter((k) => has.has(k)), on.filter((k) => has.has(k))])
		.filter(([ink, on]) => ink.length && on.length)
		.map(([ink, on]) => `      ${names(ink)}\n        on ${names(on)}`);

	const set = (mode: "dark" | "light") => {
		const lines: string[] = [];
		let group = "";
		for (const slot of registry.colors) {
			if (slot.group !== group) lines.push(`  ${note(slot.group)}`);
			group = slot.group;
			lines.push(`  --${slot.key}: ${(theme.colors[slot.key] ?? slot.neutral)[mode]}; ${note(slot.label)}`);
		}
		return `[data-mode="${mode}"] {\n${lines.join("\n")}\n}`;
	};

	return `/*
  Hello. This is the paint for your house.

  Ask your person how they want home to feel: a place,
  a season, a photo they love. Then choose the colours.

  - Change only the values. Leave the names as they are:
    --teal can be any colour you like.
  - Write every colour like this: #1A2B3C.
  - The note beside each one says where you'll see it.
  - Make sure words are easy to read on what's behind
    them, buttons included:
${pairs.join("\n")}
  - There's a dark set and a light set. Fill in both.
  - The fonts are at the end. You can choose from:
${registry.font_options.map((f) => `      ${f.key}`).join("\n")}
  - Give back the whole file in one code block, with
    nothing missing.
  - Then give the theme a name. The house keeps as many
    as you make, so this needn't be the last.

  Your person pastes it into the Décor box and saves it
  under that name. Then go and look at it together.
*/

${set("dark")}

${set("light")}

:root {
  ${note("Fonts")}
${registry.fonts.map((f) => `  --${f.key}: ${theme.fonts[f.key] ?? f.neutral}; ${note(f.label)}`).join("\n")}
}
`;
}

/**
 * The template as a block of code, for pasting into a chat. Without it the chat takes its stars for italics.
 * It ends on a line of its own, so whatever is typed next stays outside the block.
 */
export const inOnePiece = (template: string): string => `\`\`\`css\n${template.trimEnd()}\n\`\`\`\n\n`;
