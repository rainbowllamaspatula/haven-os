/**
 * Whether words can be read on what's behind them, and which colour to write in.
 * The measure is the web's own (WCAG contrast): 4.5 is easy reading at any size.
 */
export const EASY = 4.5;

const channel = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const light = (hex: string) => {
	const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16) / 255));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** How far apart two colours (#RRGGBB) are, from 1 (the same) to 21 (black and white). */
export function contrast(a: string, b: string): number {
	const [x, y] = [light(a), light(b)];
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The first of these that's easy to read on `behind`. If none is, black or white: one of them always is. */
export function readableInk(behind: string, inks: string[]): string {
	const first = inks.find((ink) => contrast(ink, behind) >= EASY);
	return first ?? (contrast("#000000", behind) > contrast("#FFFFFF", behind) ? "#000000" : "#FFFFFF");
}
