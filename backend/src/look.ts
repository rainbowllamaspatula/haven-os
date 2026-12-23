/**
 * How this house looks before anyone has put a theme on it: Lantern. The colours
 * and fonts each slot starts with, and the fonts a theme may pick. The app's copy
 * is frontend/src/look.css, with fonts.ts beside it (test/look.test.ts holds them
 * to each other). The slots' KEYS are in saved themes, so they never change.
 */

// ── The curated font list ────────────────────────────────────────────────────
// Bundled families only (the shell is offline-first and CDN-free — fonts.ts
// in the app imports @fontsource woff2s; a Google Fonts link would punch a hole in the
// no-network shell). The brief's minimum set: VDS's three + Haven's body face.
export const FONT_STACKS: Record<string, string> = {
	// Lantern's three — the shipped default (8 Aug 2026 brief).
	newsreader: "Newsreader, Georgia, 'Times New Roman', serif",
	"ibm-plex-sans": "'IBM Plex Sans', system-ui, -apple-system, sans-serif",
	"ibm-plex-mono": "'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, monospace",
	fraunces: "'Fraunces', Georgia, serif",
	inter: "'Inter', system-ui, sans-serif",
	"jetbrains-mono": "'JetBrains Mono', monospace",
	"atkinson-hyperlegible": "'Atkinson Hyperlegible', system-ui, sans-serif",
	// The system trio — an honest pick for a house that wants no bundled face.
	"system-sans": "system-ui, -apple-system, sans-serif",
	"system-serif": "Georgia, 'Times New Roman', serif",
	"system-mono": "ui-monospace, Consolas, monospace",
};
export const FONT_KEYS = Object.keys(FONT_STACKS);

export type FontSlotKey = "disp" | "body" | "mono";
export const FONT_SLOTS: Array<{ key: FontSlotKey; label: string; neutral: string }> = [
	{ key: "disp", label: "Display", neutral: "newsreader" },
	{ key: "body", label: "Body", neutral: "ibm-plex-sans" },
	{ key: "mono", label: "Mono", neutral: "ibm-plex-mono" },
];

// ── The colour slot registry ─────────────────────────────────────────────────
// Slot keys ARE the CSS custom property names the rooms already resolve
// through — the refactor keeps every var() in place. The names read
// VDS-flavoured ("teal", "bronze") because they shipped as stable accent
// IDENTIFIERS in prod data (workshop.blocks accents, 18 Jul) — a slot named
// teal may hold any colour, exactly as a Workshop accent named teal already
// can. Renaming them would break live rows; the label column is for humans.
//
// The neutral values are the compiled-in default: LANTERN (8 Aug 2026 brief),
// Haven's own identity. Dark-first — warm near-black night, amber that is
// only ever something you can press, dusk for anything that merely informs.
// The slot named "teal" wears lantern amber and the slot named "amber" wears
// brass — the keys are identifiers, not descriptions (see the teal ruling).
// Values come from the Lantern tokens file; tx2 and bronze-100 are derived
// midpoints (wick↔smoke) because Lantern's palette has two text steps where
// Haven's slot set has three.
export type ColorSlot = {
	key: string;
	label: string;
	group: "Surfaces" | "Text" | "Accents" | "Accent derivatives" | "Gradients";
	neutral: { dark: string; light: string };
};

export const COLOR_SLOTS: ColorSlot[] = [
	// Surfaces
	{ key: "bg", label: "App background", group: "Surfaces", neutral: { dark: "#12100E", light: "#FAF4E9" } },
	{ key: "surface", label: "Chrome / header", group: "Surfaces", neutral: { dark: "#1E1A16", light: "#FFFDF8" } },
	// Lantern defines two ground steps (night, night-raised); the app's
	// layering needs a third. Dark extends the night ramp one even step
	// (derived, same deltas); light reuses Lantern's sunk paper tone.
	{ key: "surface-2", label: "Raised cards", group: "Surfaces", neutral: { dark: "#2A241E", light: "#F2E9D8" } },
	// Slot KEYS are stable identifiers in live theme rows (the teal ruling);
	// labels resolve {companion} from Identity at the panel route.
	{ key: "jay", label: "{companion}'s bubble", group: "Surfaces", neutral: { dark: "#1E1A16", light: "#FFFDF8" } },
	{ key: "jay-border", label: "{companion}'s bubble border", group: "Surfaces", neutral: { dark: "#322A22", light: "#E4D8C3" } },
	{ key: "bd", label: "Borders", group: "Surfaces", neutral: { dark: "#322A22", light: "#E4D8C3" } },
	// Informational surfaces — dusk, the air outside the window. Never amber:
	// amber is only ever something you can press (Lantern's one rule).
	{ key: "dusk", label: "Info surface", group: "Surfaces", neutral: { dark: "#232E3D", light: "#E7EDF4" } },
	{ key: "dusk-raised", label: "Info surface — lifted", group: "Surfaces", neutral: { dark: "#2C3949", light: "#F1F5FA" } },
	// Text
	{ key: "tx", label: "Text — primary", group: "Text", neutral: { dark: "#FBF2E2", light: "#1E1A16" } },
	{ key: "tx2", label: "Text — secondary", group: "Text", neutral: { dark: "#CBBFAF", light: "#443D35" } },
	{ key: "tx3", label: "Text — muted", group: "Text", neutral: { dark: "#9A8C7C", light: "#6B6055" } },
	{ key: "dusk-text", label: "Text on info surface", group: "Text", neutral: { dark: "#C3D2E2", light: "#2B3A4E" } },
	// Accents
	{ key: "teal", label: "Primary accent", group: "Accents", neutral: { dark: "#EDA94E", light: "#C4692C" } },
	{ key: "teal-300", label: "Primary accent — light", group: "Accents", neutral: { dark: "#EDA94E", light: "#A0521F" } },
	{ key: "bronze", label: "Warm accent", group: "Accents", neutral: { dark: "#C4692C", light: "#C4692C" } },
	{ key: "bronze-100", label: "Warm accent — pale", group: "Accents", neutral: { dark: "#CBBFAF", light: "#6B6055" } },
	{ key: "sage", label: "Soft accent", group: "Accents", neutral: { dark: "#7FA36B", light: "#4F7343" } },
	{ key: "red", label: "Alarm", group: "Accents", neutral: { dark: "#C25248", light: "#9C3A32" } },
	{ key: "amber", label: "Warning", group: "Accents", neutral: { dark: "#D7B44C", light: "#8A6B1E" } },
	// Accent derivatives — the literals the Step 0 probe surfaced, promoted to
	// slots so they follow the theme instead of staying welded ink.
	{ key: "teal-100", label: "Primary tint (avatar text)", group: "Accent derivatives", neutral: { dark: "#12100E", light: "#FFF9EE" } },
	{ key: "teal-hover", label: "Primary hover", group: "Accent derivatives", neutral: { dark: "#C4692C", light: "#A0521F" } },
	{ key: "teal-ink", label: "Ink on primary", group: "Accent derivatives", neutral: { dark: "#12100E", light: "#FFF9EE" } },
	{ key: "bronze-ink", label: "Ink on warm accent", group: "Accent derivatives", neutral: { dark: "#FBF2E2", light: "#FFF9EE" } },
	{ key: "pure", label: "Pure (knobs, play glyph)", group: "Accent derivatives", neutral: { dark: "#FBF2E2", light: "#FFFFFF" } },
];

// ── What's written on what ───────────────────────────────────────────────────
/** Words on a main colour: the CSS name, the slot behind it, and the colours to try, in order (decorCss). */
export type Writing = { name: string; on: string; inks: (c: Record<string, string>) => string[] };
/** Halfway to black: what the light set writes in on ember (look.css). */
const deep = (hex: string) =>
	`#${[1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) >> 1).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

/** Lantern's amber wants dark words and a deep colour wants light ones, so the house works it out for each theme. */
export const WRITING: Writing[] = [
	{ name: "on-teal", on: "teal", inks: (c) => [c["teal-ink"], c.pure, deep(c.tx)] },
	{ name: "on-bronze", on: "bronze", inks: (c) => [c["bronze-ink"], c.pure, deep(c.tx)] },
];
