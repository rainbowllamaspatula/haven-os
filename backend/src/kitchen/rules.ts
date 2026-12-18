/**
 * The Kitchen's brains (room ten, 8 Oct 2026) — every rule, pure, tested.
 *
 * Nothing in here touches Supabase or Home Assistant: store.ts loads rows and
 * hands them to these functions, so the routes, VOSJay's registry and
 * ChatJay's /mcp door can't drift apart on what "available" or "can make now"
 * means.
 *
 * The rules, from the build brief:
 *  - Available = quantity − earmarked. Earmarks are computed, never stored:
 *    the ingredient amounts of plan rows that are `planned` (dated today or
 *    later) or `deferred` with hold_until still ahead.
 *  - Can make now = every non-basic, non-sprinkle ingredient has available ≥
 *    amount (state items: in or low).
 *  - Defer holds until the end of the next Friday (house time) on or after the
 *    defer, then the row lapses and its ingredients go back to the pool.
 *  - Sprinkles never decrement and never block. Basics never block.
 *  - Suggestions only ever use available stock, so they never eat a planned
 *    meal.
 */

import { dayEnd, wall } from "../../../shared/place";

export const TRACKINGS = ["servings", "count", "state"] as const;
export const STATES = ["in", "low", "out"] as const;
export const RECIPE_SLOTS = ["breakfast", "lunch", "dinner"] as const;
export const PLAN_SLOTS = ["lunch", "dinner"] as const;
export const LOG_SLOTS = ["breakfast", "lunch", "dinner", "snack"] as const;
export const PLAN_STATUSES = ["planned", "eaten", "skipped", "deferred", "lapsed"] as const;
export const SOURCES = ["app", "chatjay", "vosjay"] as const;
export const STOCK_REASONS = ["receipt", "meal", "manual", "photo", "pepsi_button", "correction", "undo"] as const;

export type Tracking = (typeof TRACKINGS)[number];
export type StockState = (typeof STATES)[number];
export type RecipeSlot = (typeof RECIPE_SLOTS)[number];
export type PlanSlot = (typeof PLAN_SLOTS)[number];
export type LogSlot = (typeof LOG_SLOTS)[number];
export type PlanStatus = (typeof PLAN_STATUSES)[number];
export type Source = (typeof SOURCES)[number];
export type StockReason = (typeof STOCK_REASONS)[number];

// ── Spoons and rough time ───────────────────────────────────────────────────
// Two separate things a recipe asks of her: spoons (energy, 1–5) and a rough
// time from start to finish. Time is held in minutes but only ever as one of
// these rough steps, never to the minute.

export const SPOONS_MIN = 1;
export const SPOONS_MAX = 5;
export const TIME_STEPS = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240] as const;

/** The nearest rough step (a tie goes to the longer one: better to have time spare). */
export function roughMinutes(n: number): number {
	let best: number = TIME_STEPS[0];
	for (const t of TIME_STEPS) if (Math.abs(t - n) <= Math.abs(best - n)) best = t;
	return best;
}

/** "~15 min", "~1 hr", "~1½ hr". */
export function timeWords(minutes: number): string {
	const m = roughMinutes(minutes);
	if (m < 60) return `~${m} min`;
	return `~${qtyWords(m / 60)} hr`;
}

export const spoonWords = (n: number) => `${n} ${n === 1 ? "spoon" : "spoons"}`;

/** "2 spoons · ~15 min", for anywhere that only has room for words. */
export const paceWords = (r: { spoons: number; minutes: number }) => `${spoonWords(r.spoons)} · ${timeWords(r.minutes)}`;

// ── Amounts ─────────────────────────────────────────────────────────────────

const FRACTIONS: Record<string, string> = { "0.25": "¼", "0.5": "½", "0.75": "¾" };

/** 0.5 → "½", 1.5 → "1½", 2 → "2", 0.3 → "0.3": halves read like a person says them. */
export function qtyWords(n: number): string {
	const r = Math.round(n * 100) / 100;
	const whole = Math.floor(r);
	const frac = FRACTIONS[String(Math.round((r - whole) * 100) / 100)];
	if (frac) return whole ? `${whole}${frac}` : frac;
	return String(r);
}

/** One of something reads singular up to and including one: "½ pack", "1 pack", "1½ packs". */
export const isOne = (n: number) => n > 0 && n <= 1;

export type Item = {
	id: string;
	name: string;
	tracking: Tracking;
	quantity: number | null;
	state: StockState | null;
	reorder_at: number | null;
	is_staple: boolean;
	is_basic: boolean;
	auto_list: boolean;
	unit_label: string | null;
	/** False until someone has said how much is in: never auto-listed till then. */
	stock_set: boolean;
};

export type Product = {
	id: string;
	item_id: string;
	name: string;
	servings_per_pack: number;
	receipt_aliases: string[];
};

export type Ingredient = { item_id: string; amount: number | null; is_sprinkle: boolean };

export type Recipe = {
	id: string;
	name: string;
	/** Energy needed, 1–5. */
	spoons: number;
	/** Rough start-to-finish time, one of TIME_STEPS. */
	minutes: number;
	slots: RecipeSlot[];
	work_lunch: boolean;
	steps: string | null;
	notes: string;
	archived: boolean;
	kept_at: string | null;
	created_at: string;
	ingredients: Ingredient[];
};

/**
 * A pantry item on the side of one planned meal (garlic bread with the
 * pasta). It belongs to the meal on that day, not to the recipe, and behaves
 * exactly like one of its ingredients: it sets stock aside while the meal
 * holds, and goes when the meal does. qty is in the item's own units (null
 * for an in / low / out item); packs + product_id say how it was asked for.
 */
export type Extra = {
	id: string;
	plan_id: string;
	item_id: string;
	qty: number | null;
	packs: number | null;
	product_id: string | null;
};

export type PlanRow = {
	id: string;
	date: string | null;
	slot: PlanSlot | null;
	recipe_id: string;
	status: PlanStatus;
	deferred_at: string | null;
	deferred_from: string | null;
	hold_until: string | null;
	created_at: string;
	/** Loaded alongside the plan; absent means none. */
	extras?: Extra[];
};

/** One pantry item eaten as part of a log entry, as it was logged. */
export type LogItem = {
	item_id: string;
	/** The item's name when it was logged, so the log still reads if it's renamed. */
	name: string;
	/** In the item's own units; null for an in / low / out item (logged, never counted down). */
	qty: number | null;
	packs: number | null;
	product: string | null;
};

/** What a plan row was before a log marked it eaten — so an undo can put it back. */
export type PlanBefore = Pick<PlanRow, "status" | "date" | "slot" | "deferred_at" | "deferred_from" | "hold_until">;

export type LogRow = {
	id: string;
	eaten_on: string;
	slot: LogSlot;
	recipe_id: string | null;
	other_note: string | null;
	plan_id: string | null;
	source: Source;
	created_at: string;
	items?: LogItem[];
	plan_before?: PlanBefore | null;
};

export type KitchenSettings = {
	/** The Home Assistant to-do list the Kitchen keeps in step. */
	ha_list: string;
	/** The item the quick button takes one from. Empty: no button. */
	pepsi_item: string;
	/** Don't suggest what was eaten within this many days (today counts as 0). */
	repeat_days: number;
	/** "Not had in ages" — and "Keep it or let it go?" — after this many days. */
	ages_days: number;
	/** How far back "a favourite" counts. */
	favourite_days: number;
	/** Next meal is lunch until this house time, then dinner. */
	lunch_until: string;
	/** Weekend breakfast scrounge shows on Sat/Sun until this time. */
	breakfast_until: string;
	/** A lapsed meal is offered as "carry over?" for this many days. */
	carry_over_days: number;
	/** What a weekend breakfast scrounge looks at. */
	breakfast_items: string[];
};

export const DEFAULT_SETTINGS: KitchenSettings = {
	ha_list: "Shopping list",
	pepsi_item: "",
	repeat_days: 2,
	ages_days: 42,
	favourite_days: 60,
	lunch_until: "14:30",
	breakfast_until: "11:00",
	carry_over_days: 14,
	breakfast_items: ["Vienna loaf", "Philly", "Crackers", "Eggs", "Yoghurt"],
};

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** Validate a kitchen.settings value. Exported for the Fuse Box route + tests. */
export function validateKitchenSettings(
	value: unknown,
): { ok: true; settings: KitchenSettings } | { ok: false; error: string } {
	const v = value as Record<string, unknown> | null;
	if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "kitchen settings must be an object" };
	const out = {} as KitchenSettings;
	for (const key of ["ha_list", "pepsi_item"] as const) {
		const s = typeof v[key] === "string" ? (v[key] as string).trim() : "";
		// The quick button's item may be empty: then there's no button.
		if (!s && key !== "pepsi_item") return { ok: false, error: `${key} must be a name` };
		out[key] = s;
	}
	const ranges = { repeat_days: [0, 30], ages_days: [7, 365], favourite_days: [7, 365], carry_over_days: [1, 60] } as const;
	for (const [key, [lo, hi]] of Object.entries(ranges) as [keyof typeof ranges, readonly [number, number]][]) {
		const n = typeof v[key] === "number" ? (v[key] as number) : Number(v[key]);
		if (!Number.isInteger(n) || n < lo || n > hi) return { ok: false, error: `${key} must be a whole number from ${lo} to ${hi}` };
		out[key] = n;
	}
	for (const key of ["lunch_until", "breakfast_until"] as const) {
		const s = typeof v[key] === "string" ? (v[key] as string).trim() : "";
		if (!HHMM.test(s)) return { ok: false, error: `${key} must be a 24-hour time like 14:30` };
		out[key] = s.padStart(5, "0");
	}
	const raw = v.breakfast_items;
	const list = typeof raw === "string" ? raw.split(",") : Array.isArray(raw) ? raw : null;
	if (!list || list.some((x) => typeof x !== "string")) return { ok: false, error: "breakfast_items must be a list of item names" };
	out.breakfast_items = (list as string[]).map((s) => s.trim()).filter(Boolean);
	return { ok: true, settings: out };
}

// ── House time ──────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export type Clock = {
	/** Today in the house, YYYY-MM-DD. */
	today: string;
	/** Minutes since the house's midnight. */
	minutes: number;
	/** 0 = Sunday. */
	dow: number;
	now: Date;
};

export function perthClock(now = new Date()): Clock {
	const p = wall(now);
	return {
		today: p.toISOString().slice(0, 10),
		minutes: p.getUTCHours() * 60 + p.getUTCMinutes(),
		dow: p.getUTCDay(),
		now,
	};
}

export function addDays(ymd: string, days: number): string {
	const d = new Date(`${ymd}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + days);
	return d.toISOString().slice(0, 10);
}

export const dowOf = (ymd: string) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
export const daysBetween = (from: string, to: string) =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** Monday of the house's week holding `ymd`. */
export function mondayOf(ymd: string): string {
	const dow = dowOf(ymd);
	return addDays(ymd, dow === 0 ? -6 : 1 - dow);
}

/** "Fri" / "Friday". */
export const dayShort = (ymd: string) => WEEKDAYS[dowOf(ymd)].slice(0, 3);
export const dayLong = (ymd: string) => WEEKDAYS[dowOf(ymd)];

/** "Fri dinner" — how a plan slot reads everywhere. */
export const slotLabel = (date: string, slot: string) => `${dayShort(date)} ${slot}`;

const toMinutes = (hhmm: string) => {
	const [h, m] = hhmm.split(":").map(Number);
	return h * 60 + m;
};

/**
 * When a defer stops holding: the end of the first Friday on or after `ymd`
 * (house time) — i.e. the instant Saturday begins there. Deferring on a Friday
 * holds to the end of that same Friday, so the weekend is always free.
 */
export function holdUntilFor(ymd: string): string {
	const dow = dowOf(ymd);
	const friday = addDays(ymd, (5 - dow + 7) % 7);
	return new Date(dayEnd(friday)).toISOString();
}

// ── Plan housekeeping ───────────────────────────────────────────────────────

export type PlanChange = { id: string; status: "deferred" | "lapsed"; patch: Partial<PlanRow> };

/**
 * What time has done to the plan since anyone looked. A planned meal whose
 * day has passed without a "Had it" is deferred (defer is the default — it
 * keeps holding its ingredients until the end of that week's Friday), and a
 * deferred meal whose hold has run out lapses, freeing its ingredients and
 * waiting as "carry over?". Nothing is ever deleted here.
 */
export function planHousekeeping(plan: PlanRow[], clock: Clock): PlanChange[] {
	const nowMs = clock.now.getTime();
	const out: PlanChange[] = [];
	for (const p of plan) {
		if (p.status === "planned" && p.date && p.date < clock.today) {
			const hold = holdUntilFor(p.date);
			const lapsed = Date.parse(hold) <= nowMs;
			out.push({
				id: p.id,
				status: lapsed ? "lapsed" : "deferred",
				patch: {
					status: lapsed ? "lapsed" : "deferred",
					deferred_from: p.date,
					deferred_at: clock.now.toISOString(),
					hold_until: hold,
					date: null,
					slot: null,
				},
			});
		} else if (p.status === "deferred" && p.hold_until && Date.parse(p.hold_until) <= nowMs) {
			out.push({ id: p.id, status: "lapsed", patch: { status: "lapsed" } });
		}
	}
	return out;
}

/** Does this plan row hold its ingredients right now? */
export function holdsEarmark(p: PlanRow, clock: Clock): boolean {
	if (p.status === "planned") return p.date !== null && p.date >= clock.today;
	if (p.status === "deferred") return p.hold_until !== null && Date.parse(p.hold_until) > clock.now.getTime();
	return false;
}

// ── Earmarks, availability, can make now ────────────────────────────────────

export type EarmarkUse = { plan_id: string; recipe: string; amount: number; when: string };
export type Earmarks = Map<string, { amount: number; uses: EarmarkUse[] }>;

/** "Fri dinner", or "deferred from Tue" for a meal waiting in Still to eat. */
export function planWhen(p: PlanRow): string {
	if (p.date && p.slot) return slotLabel(p.date, p.slot);
	return p.deferred_from ? `still to eat, from ${dayShort(p.deferred_from)}` : "still to eat";
}

/**
 * Item id → what planned meals have set aside. Sprinkles and amount-less
 * (state) ingredients set nothing aside. `exceptPlanId` leaves one meal out —
 * how a planned meal asks "is everything in for ME?".
 */
export function computeEarmarks(
	plan: PlanRow[],
	recipes: Map<string, Recipe>,
	clock: Clock,
	exceptPlanId?: string,
): Earmarks {
	const marks: Earmarks = new Map();
	const mark = (item_id: string, use: EarmarkUse) => {
		const m = marks.get(item_id) ?? { amount: 0, uses: [] };
		m.amount += use.amount;
		m.uses.push(use);
		marks.set(item_id, m);
	};
	for (const p of plan) {
		if (p.id === exceptPlanId || !holdsEarmark(p, clock)) continue;
		const r = recipes.get(p.recipe_id);
		if (!r) continue;
		for (const ing of r.ingredients) {
			if (ing.is_sprinkle || ing.amount === null) continue;
			mark(ing.item_id, { plan_id: p.id, recipe: r.name, amount: ing.amount, when: planWhen(p) });
		}
		// Extras hold exactly like ingredients.
		for (const x of p.extras ?? []) {
			if (x.qty === null) continue;
			mark(x.item_id, { plan_id: p.id, recipe: `${r.name} (extra)`, amount: x.qty, when: planWhen(p) });
		}
	}
	return marks;
}

/**
 * A planned meal as one ingredient list: the recipe's own, plus that day's
 * extras (an extra of something the recipe already takes adds to its
 * amount). What "is everything in for this meal?" checks against.
 */
export function withExtras(recipe: Recipe, extras: Extra[] | undefined): Recipe {
	if (!extras?.length) return recipe;
	const ingredients = recipe.ingredients.map((i) => ({ ...i }));
	for (const x of extras) {
		const same = ingredients.find((i) => i.item_id === x.item_id && !i.is_sprinkle);
		if (same) {
			if (same.amount !== null && x.qty !== null) same.amount += x.qty;
		} else ingredients.push({ item_id: x.item_id, amount: x.qty, is_sprinkle: false });
	}
	return { ...recipe, ingredients };
}

/** Quantity minus what's set aside, never below 0. Null for state items. */
export function availableOf(item: Item, marks: Earmarks): number | null {
	if (item.tracking === "state") return null;
	return Math.max(0, (item.quantity ?? 0) - (marks.get(item.id)?.amount ?? 0));
}

/** in / low / out on the shelf (ignoring earmarks). */
export function levelOf(item: Item): StockState {
	if (item.tracking === "state") return item.state ?? "out";
	const q = item.quantity ?? 0;
	if (q <= 0) return "out";
	if (item.reorder_at !== null && q <= item.reorder_at) return "low";
	return "in";
}

export type CanMake = { ok: boolean; missing: string[] };

/**
 * Every non-basic, non-sprinkle ingredient is there: available ≥ amount for
 * numbers (an amount-less one just needs some), in or low for state items.
 */
export function canMake(recipe: Recipe, items: Map<string, Item>, marks: Earmarks): CanMake {
	const missing: string[] = [];
	for (const ing of recipe.ingredients) {
		if (ing.is_sprinkle) continue;
		const item = items.get(ing.item_id);
		if (!item) continue;
		if (item.is_basic) continue;
		if (item.tracking === "state") {
			if (item.state === "out") missing.push(item.name);
			continue;
		}
		const avail = availableOf(item, marks) ?? 0;
		const need = ing.amount ?? Number.MIN_VALUE;
		if (avail < need || avail <= 0) missing.push(item.name);
	}
	return { ok: missing.length === 0, missing };
}

// ── The log, read back ──────────────────────────────────────────────────────

export type RecipeStats = { last_eaten: string | null; times_this_month: number; recent: { eaten_on: string; slot: LogSlot }[] };

/** Last eaten and times this (house calendar) month — calculated, never stored. */
export function recipeStats(recipeId: string, log: LogRow[], today: string): RecipeStats {
	const mine = log
		.filter((l) => l.recipe_id === recipeId)
		.sort((a, b) => b.eaten_on.localeCompare(a.eaten_on) || b.created_at.localeCompare(a.created_at));
	const month = today.slice(0, 7);
	return {
		last_eaten: mine[0]?.eaten_on ?? null,
		times_this_month: mine.filter((l) => l.eaten_on.startsWith(month)).length,
		recent: mine.slice(0, 5).map((l) => ({ eaten_on: l.eaten_on, slot: l.slot })),
	};
}

/** "today", "yesterday", "Thursday", "3 weeks ago" — relative to today. */
export function sinceWords(ymd: string | null, today: string): string {
	if (!ymd) return "never";
	const d = daysBetween(ymd, today);
	if (d <= 0) return "today";
	if (d === 1) return "yesterday";
	if (d < 7) return dayLong(ymd);
	const w = Math.round(d / 7);
	return w === 1 ? "a week ago" : `${w} weeks ago`;
}

// ── Suggestions ─────────────────────────────────────────────────────────────

export type Suggestion = {
	recipe_id: string;
	name: string;
	spoons: number;
	minutes: number;
	time_words: string;
	pace_words: string;
	last_eaten: string | null;
	why: string;
};

/** "4 servings of chips left", "6 eggs left" — the headline ingredient's stock, for the card. */
function stockLine(recipe: Recipe, items: Map<string, Item>, marks: Earmarks): string | null {
	for (const ing of recipe.ingredients) {
		const item = items.get(ing.item_id);
		if (!item || ing.is_sprinkle || item.is_basic || item.tracking === "state") continue;
		const a = availableOf(item, marks) ?? 0;
		const name = item.name.toLowerCase();
		if (item.tracking === "servings") return `${qtyWords(a)} ${isOne(a) ? "serving" : "servings"} of ${name} left`;
		// Counts: "6 eggs left", "1 tin of tinned chilli left".
		if (!item.unit_label) return `${qtyWords(a)} ${name} left`;
		const unit = isOne(a) ? item.unit_label.replace(/s$/, "") : item.unit_label;
		return `${qtyWords(a)} ${unit} of ${name} left`;
	}
	return null;
}

/**
 * Three ideas for a slot from AVAILABLE stock. Recipes for the slot that can
 * be made now, minus `exclude` (Show me different ones) and anything eaten in
 * the last repeat_days. Favourites (most eaten lately) lead; when something
 * hasn't been had in ages it takes the third place, so the library gets
 * remembered. Only if fewer than three fresh ideas exist do recent repeats
 * make up the numbers — something to eat beats nothing.
 */
export function suggest(opts: {
	slot: RecipeSlot;
	/** Only recipes needing at most this many spoons. */
	max_spoons?: number | null;
	/** Only recipes that take at most this long, roughly. */
	max_minutes?: number | null;
	exclude?: string[];
	recipes: Recipe[];
	items: Map<string, Item>;
	marks: Earmarks;
	log: LogRow[];
	settings: KitchenSettings;
	today: string;
	count?: number;
}): Suggestion[] {
	const { slot, recipes, items, marks, log, settings, today } = opts;
	const count = opts.count ?? 3;
	const exclude = new Set(opts.exclude ?? []);
	const favSince = addDays(today, -settings.favourite_days);

	type Cand = { r: Recipe; last: string | null; since: number; freq: number };
	const cands: Cand[] = [];
	for (const r of recipes) {
		if (r.archived || !r.slots.includes(slot) || exclude.has(r.id)) continue;
		if (opts.max_spoons && r.spoons > opts.max_spoons) continue;
		if (opts.max_minutes && r.minutes > opts.max_minutes) continue;
		if (!canMake(r, items, marks).ok) continue;
		const mine = log.filter((l) => l.recipe_id === r.id);
		const last = mine.reduce<string | null>((m, l) => (m === null || l.eaten_on > m ? l.eaten_on : m), null);
		cands.push({
			r,
			last,
			since: last ? daysBetween(last, today) : Number.POSITIVE_INFINITY,
			freq: mine.filter((l) => l.eaten_on >= favSince).length,
		});
	}

	const byFavour = (a: Cand, b: Cand) => b.freq - a.freq || b.since - a.since || a.r.name.localeCompare(b.r.name);
	const fresh = cands.filter((c) => c.since >= settings.repeat_days).sort(byFavour);
	const recent = cands.filter((c) => c.since < settings.repeat_days).sort((a, b) => b.since - a.since || byFavour(a, b));

	const picks: Cand[] = fresh.slice(0, count);
	// The "not had in ages" one: if none made the cut on favour, it takes the last place.
	const ages = fresh.find((c) => c.since >= settings.ages_days && c.last !== null);
	if (ages && !picks.includes(ages) && picks.length === count) picks[count - 1] = ages;
	for (const c of recent) if (picks.length < count) picks.push(c);

	return picks.map((c) => {
		let why: string;
		if (c.last === null) why = stockLine(c.r, items, marks) ?? "Not had yet";
		else if (c.since >= settings.ages_days) why = `Not had in ${Math.round(c.since / 7)} weeks`;
		else if (c.since < settings.repeat_days) why = `Had ${sinceWords(c.last, today)}, but it's what's in`;
		else if (c.freq >= 4) why = `A favourite · last had ${sinceWords(c.last, today)}`;
		else why = `Last had ${sinceWords(c.last, today)}`;
		return {
			recipe_id: c.r.id,
			name: c.r.name,
			spoons: c.r.spoons,
			minutes: c.r.minutes,
			time_words: timeWords(c.r.minutes),
			pace_words: paceWords(c.r),
			last_eaten: c.last,
			why,
		};
	});
}

/**
 * Weekend breakfast is a scrounge, not a recipe: the configured breakfast
 * items that are actually available (not set aside for a planned meal).
 */
export function breakfastScrounge(items: Item[], marks: Earmarks, settings: KitchenSettings): string[] {
	const wanted = settings.breakfast_items.map((n) => n.toLowerCase());
	return items
		.filter((i) => wanted.includes(i.name.toLowerCase()))
		.filter((i) => (i.tracking === "state" ? i.state !== "out" : (availableOf(i, marks) ?? 0) > 0))
		.sort((a, b) => wanted.indexOf(a.name.toLowerCase()) - wanted.indexOf(b.name.toLowerCase()))
		.map((i) => i.name);
}

// ── Next meal ───────────────────────────────────────────────────────────────

export const isWeekend = (clock: Clock) => clock.dow === 0 || clock.dow === 6;

/** The weekend breakfast scrounge shows Sat/Sun mornings only. */
export const showScrounge = (clock: Clock, settings: KitchenSettings) =>
	isWeekend(clock) && clock.minutes < toMinutes(settings.breakfast_until);

/**
 * The next meal to think about: lunch until lunch_until, then dinner — and a
 * slot already logged today moves on to the next one. After dinner's been
 * had, it's tomorrow's lunch.
 */
export function nextMealSlot(clock: Clock, settings: KitchenSettings, loggedToday: LogSlot[]): { date: string; slot: PlanSlot } {
	const lunchDone = loggedToday.includes("lunch");
	const dinnerDone = loggedToday.includes("dinner");
	if (clock.minutes < toMinutes(settings.lunch_until) && !lunchDone && !dinnerDone) return { date: clock.today, slot: "lunch" };
	if (!dinnerDone) return { date: clock.today, slot: "dinner" };
	return { date: addDays(clock.today, 1), slot: "lunch" };
}

// ── The shopping list the Kitchen wants ─────────────────────────────────────

export type WantedLine = { item_id: string; label: string; reason: "plan" | "staple"; detail: string };

function amountWords(item: Item, n: number): string {
	if (item.tracking === "servings") return `${qtyWords(n)} ${isOne(n) ? "serving" : "servings"}`;
	return `${qtyWords(n)}${item.unit_label ? ` ${item.unit_label}` : ""}`;
}

/**
 * What should be on the list right now, and why. (a) A meal that's holding
 * its ingredients needs more than is in: For the plan. (b) Any item with a
 * reorder_at, at or below it — or a staple (or a basic) that's low/out:
 * Staples running low. An item with no reorder_at that isn't a staple or a
 * basic only lists for the plan. An item marked auto_list false (super
 * noodles) is never listed. One whose stock has never been set (a brand-new
 * item isn't "out", it's unknown) never lists as running low — but if a
 * holding meal needs it, it lists For the plan as "not counted yet": check,
 * or buy. The plan reason wins when both apply.
 */
export function wantedList(items: Item[], recipes: Map<string, Recipe>, plan: PlanRow[], clock: Clock): WantedLine[] {
	const marks = computeEarmarks(plan, recipes, clock);
	const out: WantedLine[] = [];
	const stateNeeds = new Map<string, string[]>();
	for (const p of plan) {
		if (!holdsEarmark(p, clock)) continue;
		const base = recipes.get(p.recipe_id);
		const r = base ? withExtras(base, p.extras) : undefined;
		for (const ing of r?.ingredients ?? []) {
			if (ing.is_sprinkle || ing.amount !== null) continue;
			stateNeeds.set(ing.item_id, [...(stateNeeds.get(ing.item_id) ?? []), `${r!.name} · ${planWhen(p)}`]);
		}
	}
	const usesWords = (uses: EarmarkUse[]) => `${uses[0].recipe} · ${uses[0].when}${uses.length > 1 ? ` (+${uses.length - 1} more)` : ""}`;
	for (const item of items) {
		if (!item.auto_list) continue;
		const mark = marks.get(item.id);
		if (!item.stock_set) {
			const why = mark ? usesWords(mark.uses) : stateNeeds.get(item.id)?.[0];
			if (why) out.push({ item_id: item.id, label: item.name, reason: "plan", detail: `${why} · not counted yet` });
			continue;
		}
		if (item.tracking !== "state" && mark && (item.quantity ?? 0) < mark.amount) {
			out.push({ item_id: item.id, label: item.name, reason: "plan", detail: usesWords(mark.uses) });
			continue;
		}
		if (item.tracking === "state" && item.state === "out" && stateNeeds.has(item.id)) {
			out.push({ item_id: item.id, label: item.name, reason: "plan", detail: stateNeeds.get(item.id)![0] });
			continue;
		}
		if (!item.is_staple && !item.is_basic && item.reorder_at === null) continue;
		const level = levelOf(item);
		if (level === "in") continue;
		if (item.tracking === "state") {
			out.push({ item_id: item.id, label: item.name, reason: "staple", detail: level === "out" ? "Out" : "Running low" });
		} else {
			const q = item.quantity ?? 0;
			const left = q <= 0 ? "None left" : `${amountWords(item, q)} left`;
			const at = item.reorder_at !== null ? ` · reorder at ${amountWords(item, item.reorder_at)}` : "";
			out.push({ item_id: item.id, label: item.name, reason: "staple", detail: `${left}${at}` });
		}
	}
	return out;
}

// ── Receipts ────────────────────────────────────────────────────────────────

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export type ReceiptMatch =
	| { kind: "product"; product: Product; item: Item }
	| { kind: "item"; item: Item }
	| { kind: "none" };

/**
 * One receipt line to a product or an item. A product's receipt alias wins
 * (exact, then contained either way), then a product name, then an item name.
 * Anything ambiguous or unknown is unmatched — Jay resolves it with
 * kitchen_product_save rather than the Kitchen guessing.
 */
export function matchReceiptLine(text: string, products: Product[], items: Item[]): ReceiptMatch {
	const t = norm(text);
	if (!t) return { kind: "none" };
	const itemById = new Map(items.map((i) => [i.id, i]));
	const one = <T>(hits: T[]): T | null => (hits.length === 1 ? hits[0] : null);

	const aliasExact = products.filter((p) => p.receipt_aliases.some((a) => norm(a) === t));
	const aliasPart = products.filter((p) => p.receipt_aliases.some((a) => norm(a) && (t.includes(norm(a)) || norm(a).includes(t))));
	const p = one(aliasExact) ?? (aliasExact.length ? null : one(aliasPart));
	if (p && itemById.has(p.item_id)) return { kind: "product", product: p, item: itemById.get(p.item_id)! };

	const named = products.filter((pr) => {
		const item = itemById.get(pr.item_id);
		return item && norm(`${item.name} ${pr.name}`) === t;
	});
	if (named.length === 1) return { kind: "product", product: named[0], item: itemById.get(named[0].item_id)! };

	const itemExact = items.filter((i) => norm(i.name) === t);
	if (itemExact.length === 1) return { kind: "item", item: itemExact[0] };
	return { kind: "none" };
}

// ── Recipes worth a nudge ───────────────────────────────────────────────────

/**
 * "Keep it or let it go?" — not had in ages_days (or never, once it's been in
 * the library that long), and not answered Keep within that time either.
 */
export function wantsKeepOrGo(recipe: Recipe, stats: RecipeStats, today: string, settings: KitchenSettings): boolean {
	if (recipe.archived) return false;
	const since = (ymd: string) => daysBetween(ymd, today);
	if (recipe.kept_at && since(recipe.kept_at.slice(0, 10)) < settings.ages_days) return false;
	if (stats.last_eaten) return since(stats.last_eaten) >= settings.ages_days;
	return since(recipe.created_at.slice(0, 10)) >= settings.ages_days;
}
