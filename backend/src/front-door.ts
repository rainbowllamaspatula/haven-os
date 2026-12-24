/**
 * The front door in this house's own colours. The login page (auth.ts) is one
 * page for every house, and it stays as it is: what's changed is the page on its
 * way out (index.ts, dressedLoginPage), as the house's name is. Lantern's
 * colours come from look.ts, so the door matches the rooms behind it.
 */
import { COLOR_SLOTS } from "./look";

/** One of Lantern's colours, by its slot. */
export const lantern = (key: string): string => {
	const slot = COLOR_SLOTS.find((s) => s.key === key);
	if (!slot) throw new Error(`Lantern has no ${key}.`);
	return slot.neutral.dark;
};

/** What the page wears, and what it wears here. */
const WEARS: [string, string][] = [
	["#0f1417", lantern("bg")],
	["#e8eef0", lantern("tx")],
	["#161d21", lantern("surface")],
	["#243036", lantern("bd")],
	["#2c3a40", lantern("bd")],
	["#8aa0a6", lantern("tx2")],
	["#1B7B7E", lantern("teal")], // The slot's name: in Lantern it's amber.
	["#07100f", lantern("teal-ink")],
	["#239093", lantern("teal-hover")],
];

export function frontDoor(html: string): string {
	const dressed = WEARS.reduce((page, [was, now]) => page.replaceAll(was, now), html);
	return dressed
		.replace("h1 { margin", "h1 { font-family: Newsreader, Georgia, serif; margin")
		.replace("This is ours. Let yourself in.", "Welcome home. Let yourself in.");
}
