/**
 * The Décor circuit — the theme engine (19 Jul 2026 brief).
 *
 * The design system is CANON, and canon lives in the database: the repo
 * compiles in a deliberately neutral default (a primed wall, nobody's
 * colours), and the house's actual aesthetic is a decor_theme_versions row
 * — token map in, CSS custom properties out, injected into the shell at
 * serve time and re-applied live by the client. No VDS value survives in
 * app code; the VDS theme is data entered through the Fuse Box.
 *
 * House rules, same as every config read since the cutover:
 *  - Per-request, never cached in module scope — a panel edit is live on
 *    the next call.
 *  - A bad paste must never brick the walls: reads SANITIZE (drop invalid
 *    entries, fall back to neutral per slot); writes VALIDATE LOUDLY
 *    (reject the save, name the slot). Zero themes is a legal state, not
 *    an error — that is the virgin-install / Haven-day-one look.
 *
 * Both modes ship per theme. The app wears the DARK values today (it has
 * been dark-only since the 30 May mockup — the light block is emitted
 * under [data-decor-mode="light"], which nothing sets yet; the day the
 * house grows a light switch, the data is already there).
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { readableInk } from "../../shared/readable";
import { COLOR_SLOTS, FONT_KEYS, FONT_SLOTS, FONT_STACKS, WRITING, type FontSlotKey } from "./look";

// The palette and the fonts: each house has its own (look.ts).
export { COLOR_SLOTS, FONT_KEYS, FONT_SLOTS, FONT_STACKS, type ColorSlot, type FontSlotKey } from "./look";

const COLOR_SLOT_KEYS = new Set(COLOR_SLOTS.map((s) => s.key));

// ── Token shapes ─────────────────────────────────────────────────────────────
export type ColorPair = { dark: string; light: string };
export type DecorTokens = {
	colors: Record<string, ColorPair>;
	fonts: Partial<Record<FontSlotKey, string>>;
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const SHORT_HEX = /^#[0-9a-fA-F]{3}$/;

/** Normalize a candidate hex: 6-digit passes, 3-digit expands, else null. */
export function normalizeHex(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const v = raw.trim();
	if (HEX.test(v)) return v.toUpperCase();
	if (SHORT_HEX.test(v)) {
		return ("#" + [...v.slice(1)].map((c) => c + c).join("")).toUpperCase();
	}
	return null;
}

/**
 * Validate a candidate token map for WRITING. Loud and specific: an unknown
 * slot, a non-hex colour, or a font outside the curated list rejects the
 * whole save (import never partially applies — confirm, then commit). Every
 * slot is optional; a missing slot resolves to neutral at read time.
 */
export function validateDecorTokens(
	value: unknown,
): { ok: true; tokens: DecorTokens } | { ok: false; error: string } {
	const v = value as Partial<DecorTokens> | null;
	if (!v || typeof v !== "object" || Array.isArray(v)) {
		return { ok: false, error: "tokens must be an object" };
	}
	const colors: Record<string, ColorPair> = {};
	if (v.colors !== undefined) {
		if (!v.colors || typeof v.colors !== "object" || Array.isArray(v.colors)) {
			return { ok: false, error: "tokens.colors must be an object" };
		}
		for (const [key, pair] of Object.entries(v.colors)) {
			if (!COLOR_SLOT_KEYS.has(key)) {
				return { ok: false, error: `"${key}" is not a colour slot this house has` };
			}
			const p = pair as Partial<ColorPair> | null;
			const dark = normalizeHex(p?.dark);
			const light = normalizeHex(p?.light);
			if (!dark || !light) {
				return {
					ok: false,
					error: `slot "${key}" needs dark and light as 6-digit hex colours`,
				};
			}
			colors[key] = { dark, light };
		}
	}
	const fonts: DecorTokens["fonts"] = {};
	if (v.fonts !== undefined) {
		if (!v.fonts || typeof v.fonts !== "object" || Array.isArray(v.fonts)) {
			return { ok: false, error: "tokens.fonts must be an object" };
		}
		for (const [slot, pick] of Object.entries(v.fonts)) {
			if (!FONT_SLOTS.some((f) => f.key === slot)) {
				return { ok: false, error: `"${slot}" is not a font slot (disp, body, mono)` };
			}
			if (typeof pick !== "string" || !FONT_KEYS.includes(pick)) {
				return {
					ok: false,
					error: `font "${String(pick)}" is not on the curated list (${FONT_KEYS.join(", ")})`,
				};
			}
			fonts[slot as FontSlotKey] = pick;
		}
	}
	return { ok: true, tokens: { colors, fonts } };
}

/**
 * Sanitize stored tokens for READING: keep what validates, drop what
 * doesn't. The read path never throws over a bad row — a broken slot wears
 * neutral, the app stays dressed. (Writes go through validateDecorTokens,
 * so this only earns its keep against rows edited outside the panel.)
 */
export function sanitizeDecorTokens(value: unknown): DecorTokens {
	const out: DecorTokens = { colors: {}, fonts: {} };
	const v = value as Partial<DecorTokens> | null;
	if (!v || typeof v !== "object") return out;
	if (v.colors && typeof v.colors === "object") {
		for (const [key, pair] of Object.entries(v.colors)) {
			if (!COLOR_SLOT_KEYS.has(key)) continue;
			const dark = normalizeHex((pair as Partial<ColorPair>)?.dark);
			const light = normalizeHex((pair as Partial<ColorPair>)?.light);
			if (dark && light) out.colors[key] = { dark, light };
		}
	}
	if (v.fonts && typeof v.fonts === "object") {
		for (const f of FONT_SLOTS) {
			const pick = (v.fonts as Record<string, unknown>)[f.key];
			if (typeof pick === "string" && FONT_KEYS.includes(pick)) out.fonts[f.key] = pick;
		}
	}
	return out;
}

/** Resolve a (possibly partial) token map to a full one — neutral fills the gaps. */
export function resolveDecor(tokens: DecorTokens | null): {
	colors: Record<string, ColorPair>;
	fonts: Record<FontSlotKey, string>;
} {
	const colors: Record<string, ColorPair> = {};
	for (const slot of COLOR_SLOTS) {
		colors[slot.key] = tokens?.colors[slot.key] ?? slot.neutral;
	}
	const fonts = {} as Record<FontSlotKey, string>;
	for (const f of FONT_SLOTS) {
		fonts[f.key] = tokens?.fonts[f.key] ?? f.neutral;
	}
	return { colors, fonts };
}

/**
 * Emit the CSS the shell wears. Dark values into :root — the app is
 * dark-only today, so :root IS the worn mode — plus the light block under
 * [data-decor-mode="light"], carried for the future switch. Values are
 * validated hex / curated stacks, so the emission is structurally safe to
 * inline in HTML (no user text ever reaches this string).
 *
 * WRITING (look.ts) is what a house works out for itself: the colour of the words
 * on its main colours, so a theme can pick any colour and its buttons still read.
 */
export function decorCss(tokens: DecorTokens | null): string {
	const { colors, fonts } = resolveDecor(tokens);
	const set = (mode: "dark" | "light") => {
		const c = Object.fromEntries(COLOR_SLOTS.map((s) => [s.key, colors[s.key][mode]]));
		return [
			...COLOR_SLOTS.map((s) => `--${s.key}: ${c[s.key]};`),
			...WRITING.map((w) => `--${w.name}: ${readableInk(c[w.on], w.inks(c))};`),
		].join(" ");
	};
	const type = FONT_SLOTS.map((f) => `--${f.key}: ${FONT_STACKS[fonts[f.key]]};`).join(" ");
	return `:root { ${set("dark")} ${type} }\n[data-decor-mode="light"] { ${set("light")} }`;
}

// ── The active theme, per request ────────────────────────────────────────────

function db(env: Env): SupabaseClient {
	return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
		auth: { persistSession: false, autoRefreshToken: false },
	});
}

export type ActiveDecor = { id: string; name: string; tokens: DecorTokens } | null;

/** The version the house currently wears, or null (neutral default). */
export async function loadActiveDecor(env: Env): Promise<ActiveDecor> {
	const { data, error } = await db(env)
		.from("decor_theme_versions")
		.select("id, name, tokens")
		.eq("is_active", true)
		.maybeSingle();
	if (error) throw new Error(`decor load failed: ${error.message}`);
	if (!data) return null;
	return { id: data.id, name: data.name, tokens: sanitizeDecorTokens(data.tokens) };
}

/**
 * Inject the active theme into the served shell. index.html carries an
 * empty <style id="decor"></style>; the Worker fills it at serve time so a
 * themed install paints right on the very first frame — no flash. data-live
 * marks a server fill; the boot script prefers its own last-good copy
 * (localStorage is newer than a stale precached shell) and seeds from this
 * when it has none.
 */
export function injectDecor(html: string, css: string | null, themeColor?: string): string {
	if (!css) return html;
	let out = html.replace(
		'<style id="decor"></style>',
		`<style id="decor" data-live="1">${css}</style>`,
	);
	// The PWA status bar should match the themed background from the first
	// frame too. themeColor is a validated hex (resolveDecor output), so the
	// replacement is structurally safe.
	if (themeColor) {
		out = out.replace(
			/<meta name="theme-color" content="#[0-9a-fA-F]{3,8}" \/>/,
			`<meta name="theme-color" content="${themeColor}" />`,
		);
	}
	return out;
}

// ── Import — paste a :root-style token file ──────────────────────────────────
// A design file of CSS custom properties is already this shape. The
// parser maps recognised custom properties onto slots and reports the rest
// honestly; it never saves anything itself — the client shows the mapping,
// Elle confirms, and the confirmed tokens go through the normal save route
// (import never partially applies).

// Source-name aliases → slot keys. Direct slot names always work; these
// cover the VDS drop-in block's vocabulary (and Haven files built on it).
const IMPORT_ALIASES: Record<string, string> = {
	background: "bg",
	"surface-variant": "surface-2",
	border: "bd",
	"text-primary": "tx",
	"text-secondary": "tx2",
	"text-tertiary": "tx3",
	"primary-500": "teal",
	"primary-300": "teal-300",
	"primary-100": "teal-100",
	"secondary-300": "bronze",
	"secondary-100": "bronze-100",
	"tertiary-300": "sage",
	"error-500": "red",
	"warning-500": "amber",
	"font-display": "disp",
	"font-body": "body",
	"font-mono": "mono",
};

function slotForSource(name: string): string | null {
	const key = name.toLowerCase();
	if (COLOR_SLOT_KEYS.has(key) || FONT_SLOTS.some((f) => f.key === key)) return key;
	return IMPORT_ALIASES[key] ?? null;
}

/** Match a pasted font to the list: by its name there, or by its first family. */
function fontKeyForStack(value: string): string | null {
	const first = value.split(",")[0]?.trim().replace(/^['"]|['"]$/g, "").toLowerCase() ?? "";
	for (const [key, stack] of Object.entries(FONT_STACKS)) {
		const stackFirst = stack.split(",")[0].trim().replace(/^['"]|['"]$/g, "").toLowerCase();
		if (first === key || first === stackFirst) return key;
	}
	return null;
}

export type ImportReport = {
	/** slot → mapped pair (and which source var each mode came from). */
	colors: Record<string, { dark: string; light: string; source: string }>;
	fonts: Partial<Record<FontSlotKey, { pick: string; source: string }>>;
	/** Source custom properties we recognised nothing for — listed honestly. */
	unmapped: string[];
	/** Slots the paste didn't fill — these will wear the neutral default. */
	unfilled: string[];
	/** Whether the paste carried distinct light/dark blocks or one for both. */
	modes: "both" | "single";
};

type Mode = "dark" | "light";
const lastMode = (text: string) => text.toLowerCase().match(/dark|light/g)?.pop() as Mode | undefined;

/**
 * Split a paste into its blocks, and say which mode each one is for. A selector
 * that names a mode decides. If none in the paste says dark, the words above a
 * block do ("**Dark**", then a plain :root). Anything else is light. What a
 * companion says around its answer never counts against a selector.
 */
function importBlocks(text: string): Array<{ mode: Mode; body: string }> {
	// A comment is never a colour, but it may be the heading over a block.
	const plain = text.replace(/\/\*([\s\S]*?)\*\//g, (_, words: string) => `\n${lastMode(words) ?? ""}\n`);
	const found = [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, before, body]) => {
		// The selector is the last line before the brace, with any above it that end in a comma.
		const selector = before.trimEnd().match(/(?:[^\n]*,[ \t]*\n)*[^\n]*$/)?.[0] ?? "";
		return { before, body, named: /dark/i.test(selector) ? ("dark" as const) : lastMode(selector) };
	});
	// A bare list of declarations with no selector at all: treat as one block.
	if (found.length === 0) return [{ mode: "light", body: plain }];
	const darkIsNamed = found.some((b) => b.named === "dark");
	return found.map((b) => ({
		mode: b.named ?? (darkIsNamed ? undefined : lastMode(b.before)) ?? "light",
		body: b.body,
	}));
}

/**
 * Parse a :root-style token file, or a filled-in theme template
 * (shared/theme-template.ts). A paste with colours for only one mode fills BOTH
 * (a dark-only house pastes a dark-only file).
 */
export function parseDecorImport(text: string): ImportReport {
	const decl = /--([a-zA-Z0-9-]+)\s*:\s*([^;{}]+)(?:;|$)/g;
	const perMode: Record<Mode, Record<string, { value: string; source: string }>> = {
		dark: {},
		light: {},
	};
	const unmapped = new Set<string>();
	const fontPicks: ImportReport["fonts"] = {};

	for (const { mode, body } of importBlocks(text)) {
		let d: RegExpExecArray | null;
		decl.lastIndex = 0;
		while ((d = decl.exec(body)) !== null) {
			const source = d[1];
			const value = d[2].trim();
			const slot = slotForSource(source);
			if (!slot) {
				unmapped.add(`--${source}`);
				continue;
			}
			if (FONT_SLOTS.some((f) => f.key === slot)) {
				const pick = fontKeyForStack(value);
				if (pick) fontPicks[slot as FontSlotKey] = { pick, source: `--${source}` };
				else unmapped.add(`--${source}`);
				continue;
			}
			const hex = normalizeHex(value);
			if (!hex) {
				// Recognised name, unusable value (a var() chain, an rgb()) — honest.
				unmapped.add(`--${source}`);
				continue;
			}
			perMode[mode][slot] = { value: hex, source: `--${source}` };
		}
	}

	const colors: ImportReport["colors"] = {};
	for (const slot of COLOR_SLOTS) {
		const dark = perMode.dark[slot.key];
		const light = perMode.light[slot.key];
		if (dark || light) {
			// One mode present fills both — a half-filled slot never half-applies.
			const d = (dark ?? light)!;
			const l = (light ?? dark)!;
			colors[slot.key] = { dark: d.value, light: l.value, source: d.source };
		}
	}
	const modes = Object.keys(perMode.dark).length && Object.keys(perMode.light).length ? "both" : "single";
	const unfilled = COLOR_SLOTS.map((s) => s.key).filter((k) => !colors[k]);

	return { colors, fonts: fontPicks, unmapped: [...unmapped].sort(), unfilled, modes };
}
