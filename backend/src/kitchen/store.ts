/**
 * The Kitchen's tables — reads, writes, and the snapshot the room renders.
 *
 * Three callers, one module (the tasks.ts pattern): the /api/kitchen routes,
 * VOSJay's registry and ChatJay's /mcp door (both through tools.ts in this
 * folder). No cache: the data is a few dozen rows, and after a write the
 * next read must show it.
 *
 * Every read runs plan housekeeping first (rules.planHousekeeping): a planned
 * meal whose day passed unlogged becomes deferred, and a deferred one whose
 * hold ran out lapses. So whichever door looks first, the earmarks are right.
 *
 * Writes return what the table holds afterwards. Stock changes go through the
 * kitchen_stock_apply function (clamped at 0, with its stock event, in one
 * transaction).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { clashes, Moved, wasOf } from "../changed";
import { validDate } from "../valid-date";
import {
	DEFAULT_SETTINGS,
	LOG_SLOTS,
	PLAN_SLOTS,
	RECIPE_SLOTS,
	SPOONS_MAX,
	SPOONS_MIN,
	TRACKINGS,
	STATES,
	addDays,
	availableOf,
	breakfastScrounge,
	canMake,
	computeEarmarks,
	dayLong,
	dayShort,
	holdUntilFor,
	holdsEarmark,
	isOne,
	levelOf,
	matchReceiptLine,
	mondayOf,
	nextMealSlot,
	perthClock,
	planHousekeeping,
	paceWords,
	planWhen,
	qtyWords,
	recipeStats,
	roughMinutes,
	showScrounge,
	sinceWords,
	slotLabel,
	suggest,
	timeWords,
	validateKitchenSettings,
	wantedList,
	wantsKeepOrGo,
	withExtras,
	type Clock,
	type Extra,
	type Ingredient,
	type Item,
	type KitchenSettings,
	type LogItem,
	type LogRow,
	type LogSlot,
	type PlanBefore,
	type PlanRow,
	type PlanSlot,
	type Product,
	type Recipe,
	type RecipeSlot,
	type Source,
	type StockReason,
	type StockState,
	type Suggestion,
	type Tracking,
	type WantedLine,
} from "./rules";
import { houseFormat } from "../../../shared/place";

// ── Loading ─────────────────────────────────────────────────────────────────

export type Kitchen = {
	clock: Clock;
	settings: KitchenSettings;
	/** The pantry: every item not archived. */
	items: Item[];
	/** Items taken out of the pantry — kept so they can be put back. */
	archived: Item[];
	/** Every item, archived too, so an old recipe or log still resolves. */
	itemById: Map<string, Item>;
	products: Product[];
	recipes: Recipe[];
	recipeById: Map<string, Recipe>;
	plan: PlanRow[];
	log: LogRow[];
};

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function fail(what: string, error: { message: string } | null): never {
	throw new Error(`The Kitchen couldn't ${what}: ${error?.message ?? "unknown error"}`);
}

const ITEM_COLS = "id, name, tracking, quantity, state, reorder_at, is_staple, is_basic, auto_list, unit_label, stock_set, archived_at";
const PLAN_COLS = "id, date, slot, recipe_id, status, deferred_at, deferred_from, hold_until, created_at";
const LOG_COLS = "id, eaten_on, slot, recipe_id, other_note, plan_id, source, created_at, items, plan_before";
const EXTRA_COLS = "id, plan_id, item_id, qty, packs, product_id";

export function normItem(r: Record<string, unknown>): Item {
	return {
		id: r.id as string,
		name: r.name as string,
		tracking: r.tracking as Tracking,
		quantity: num(r.quantity),
		state: (r.state as StockState | null) ?? null,
		reorder_at: num(r.reorder_at),
		is_staple: Boolean(r.is_staple),
		is_basic: Boolean(r.is_basic),
		auto_list: r.auto_list !== false,
		unit_label: (r.unit_label as string | null) ?? null,
		stock_set: r.stock_set !== false,
	};
}

const normExtra = (x: Record<string, unknown>): Extra => ({
	id: x.id as string,
	plan_id: x.plan_id as string,
	item_id: x.item_id as string,
	qty: num(x.qty),
	packs: num(x.packs),
	product_id: (x.product_id as string | null) ?? null,
});

const isArchivedRow = (r: Record<string, unknown>) => r.archived_at !== null && r.archived_at !== undefined;

/** The house's Kitchen settings. Missing or invalid is loud, like every config row. */
export async function loadSettings(supabase: SupabaseClient): Promise<KitchenSettings> {
	const { data, error } = await supabase.from("preferences").select("value").eq("key", "kitchen.settings").maybeSingle();
	if (error) fail("read kitchen.settings", error);
	if (!data?.value) throw new Error("kitchen.settings is missing — the Kitchen migration seeds it; open the Fuse Box and set it.");
	const valid = validateKitchenSettings({ ...DEFAULT_SETTINGS, ...(data.value as object) });
	if (!valid.ok) throw new Error(`kitchen.settings is invalid: ${valid.error}`);
	return valid.settings;
}

const held = new WeakMap<SupabaseClient, Promise<Kitchen>>();

/**
 * The Kitchen for a tool that only looks, read once for as long as this database client lives, which is one
 * message. "What shall I have for tea?" looked four times, 64 outside calls, and Cloudflare's free plan stops
 * a message at 50 (23 Dec 2026). A tool that changes something forgets it (kitchenChanged).
 */
export function kitchenOnce(supabase: SupabaseClient): Promise<Kitchen> {
	const here = held.get(supabase);
	if (here) return here;
	const k = loadKitchen(supabase);
	held.set(supabase, k);
	// One that couldn't be read isn't kept, so the next look tries again.
	k.catch(() => held.get(supabase) === k && held.delete(supabase));
	return k;
}

export const kitchenChanged = (supabase: SupabaseClient): void => void held.delete(supabase);

/** Everything the rules need, housekept. */
export async function loadKitchen(supabase: SupabaseClient, now = new Date()): Promise<Kitchen> {
	const clock = perthClock(now);
	const since = addDays(clock.today, -400);
	const [settings, itemsRes, productsRes, recipesRes, ingRes, planRes, logRes, extrasRes] = await Promise.all([
		loadSettings(supabase),
		supabase.from("kitchen_items").select(ITEM_COLS).order("name"),
		supabase.from("kitchen_products").select("id, item_id, name, servings_per_pack, receipt_aliases").order("name"),
		supabase
			.from("kitchen_recipes")
			.select("id, name, spoons, minutes, slots, work_lunch, steps, notes, archived, kept_at, created_at")
			.order("name"),
		supabase.from("kitchen_recipe_ingredients").select("recipe_id, item_id, amount, is_sprinkle"),
		supabase.from("kitchen_plan").select(PLAN_COLS).or(`date.is.null,date.gte.${addDays(clock.today, -120)}`),
		supabase.from("kitchen_log").select(LOG_COLS).gte("eaten_on", since).order("eaten_on", { ascending: false }),
		// All of them: a handful per week, and an old meal's extras simply find no row to sit on.
		supabase.from("kitchen_plan_extras").select(EXTRA_COLS),
	]);
	if (itemsRes.error) fail("read the pantry", itemsRes.error);
	if (productsRes.error) fail("read the products", productsRes.error);
	if (recipesRes.error) fail("read the recipes", recipesRes.error);
	if (ingRes.error) fail("read the ingredients", ingRes.error);
	if (planRes.error) fail("read the plan", planRes.error);
	if (logRes.error) fail("read the log", logRes.error);
	if (extrasRes.error) fail("read the plan extras", extrasRes.error);

	const itemRows = (itemsRes.data ?? []) as Record<string, unknown>[];
	const items = itemRows.filter((r) => !isArchivedRow(r)).map(normItem);
	const archived = itemRows.filter(isArchivedRow).map(normItem);
	const products = ((productsRes.data ?? []) as Record<string, unknown>[]).map((p) => ({
		id: p.id as string,
		item_id: p.item_id as string,
		name: p.name as string,
		servings_per_pack: Number(p.servings_per_pack),
		receipt_aliases: (p.receipt_aliases as string[] | null) ?? [],
	}));
	const ingsByRecipe = new Map<string, Ingredient[]>();
	for (const i of (ingRes.data ?? []) as Record<string, unknown>[]) {
		const list = ingsByRecipe.get(i.recipe_id as string) ?? [];
		list.push({ item_id: i.item_id as string, amount: num(i.amount), is_sprinkle: Boolean(i.is_sprinkle) });
		ingsByRecipe.set(i.recipe_id as string, list);
	}
	const recipes = ((recipesRes.data ?? []) as Record<string, unknown>[]).map(
		(r): Recipe => ({
			id: r.id as string,
			name: r.name as string,
			spoons: Number(r.spoons ?? 2),
			minutes: roughMinutes(Number(r.minutes ?? 15)),
			slots: (r.slots as RecipeSlot[] | null) ?? [],
			work_lunch: Boolean(r.work_lunch),
			steps: (r.steps as string | null) ?? null,
			notes: (r.notes as string | null) ?? "",
			archived: Boolean(r.archived),
			kept_at: (r.kept_at as string | null) ?? null,
			created_at: r.created_at as string,
			ingredients: ingsByRecipe.get(r.id as string) ?? [],
		}),
	);
	const plan = (planRes.data ?? []) as PlanRow[];
	const log = ((logRes.data ?? []) as LogRow[]).map((l) => ({ ...l, items: l.items ?? [], plan_before: l.plan_before ?? null }));
	const extrasByPlan = new Map<string, Extra[]>();
	for (const x of (extrasRes.data ?? []) as Record<string, unknown>[]) {
		const list = extrasByPlan.get(x.plan_id as string) ?? [];
		list.push(normExtra(x));
		extrasByPlan.set(x.plan_id as string, list);
	}
	for (const p of plan) p.extras = extrasByPlan.get(p.id) ?? [];

	const changes = planHousekeeping(plan, clock);
	for (const c of changes) {
		const { error } = await supabase
			.from("kitchen_plan")
			.update({ ...c.patch, updated_at: now.toISOString() })
			.eq("id", c.id);
		if (error) fail("tidy the plan", error);
		const row = plan.find((p) => p.id === c.id);
		if (row) Object.assign(row, c.patch);
	}

	return {
		clock,
		settings,
		items,
		archived,
		itemById: new Map([...items, ...archived].map((i) => [i.id, i])),
		products,
		recipes,
		recipeById: new Map(recipes.map((r) => [r.id, r])),
		plan,
		log,
	};
}

// ── Finding things by name (Jay knows them by name) ─────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isKitchenId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

function byName<T extends { id: string; name: string }>(rows: T[], ref: string, noun: string, hint: string): T {
	const r = ref.trim();
	if (!r) throw new Error(`Which ${noun}? Pass its name or id.`);
	if (UUID.test(r)) {
		const hit = rows.find((x) => x.id === r);
		if (!hit) throw new Error(`No ${noun} has id ${r}. ${hint}`);
		return hit;
	}
	const lower = r.toLowerCase();
	const exact = rows.filter((x) => x.name.toLowerCase() === lower);
	if (exact.length === 1) return exact[0];
	const part = rows.filter((x) => x.name.toLowerCase().includes(lower));
	if (part.length === 1) return part[0];
	if (part.length > 1) throw new Error(`"${r}" matches more than one ${noun}: ${part.map((x) => x.name).join(", ")}. Say which.`);
	throw new Error(`No ${noun} called "${r}". ${hint}`);
}

export const findItem = (k: Kitchen, ref: string, includeArchived = false) =>
	byName(
		includeArchived ? [...k.items, ...k.archived] : k.items,
		ref,
		"pantry item",
		"kitchen_pantry lists them; kitchen_product_save makes a new one.",
	);
export const findRecipe = (k: Kitchen, ref: string, includeArchived = false) =>
	byName(
		includeArchived ? k.recipes : k.recipes.filter((r) => !r.archived),
		ref,
		"recipe",
		"kitchen_recipes lists them; kitchen_recipe_save adds one.",
	);

// ── The snapshot the room renders ───────────────────────────────────────────

export type PlannedMeal = {
	plan_id: string;
	recipe_id: string;
	name: string;
	spoons: number;
	minutes: number;
	time_words: string;
	pace_words: string;
	ready: boolean;
	missing: string[];
	note: string;
	extras: ExtraView[];
};

/** An extra as the room and Jay see it. */
export type ExtraView = {
	item_id: string;
	item: string;
	tracking: Tracking | null;
	qty: number | null;
	packs: number | null;
	product_id: string | null;
	words: string;
};

export type Cell = {
	plan: { id: string; recipe_id: string; name: string; status: PlanRow["status"]; extras: ExtraView[] } | null;
	eaten: { log_id: string; name: string; note: string | null }[];
};

export type ItemView = Item & {
	level: StockState;
	available: number | null;
	earmarked: number;
	earmark_uses: { recipe: string; amount: number; when: string }[];
	products: Product[];
};

export type RecipeView = {
	id: string;
	name: string;
	spoons: number;
	minutes: number;
	time_words: string;
	pace_words: string;
	slots: RecipeSlot[];
	work_lunch: boolean;
	archived: boolean;
	last_eaten: string | null;
	last_words: string;
	times_this_month: number;
	can_make: boolean;
	missing: string[];
	planned: string | null;
	keep_or_go: boolean;
};

/** "Thursday 8 October". */
export function dateWords(ymd: string): string {
	const d = new Date(`${ymd}T00:00:00Z`);
	const month = houseFormat({ month: "long", timeZone: "UTC" }).format(d);
	return `${dayLong(ymd)} ${d.getUTCDate()} ${month}`;
}

// ── Portions in words ───────────────────────────────────────────────────────

const fmt = qtyWords;

/** "1 pack of crisps", "2 servings of Garlic bread", "3 cans of cola", "Milk". */
export function portionWords(
	item: Pick<Item, "name" | "tracking" | "unit_label"> | undefined,
	qty: number | null,
	packs: number | null,
	product: string | null,
	fallbackName = "?",
): string {
	const name = item?.name ?? fallbackName;
	if (!item || item.tracking === "state" || qty === null) return name;
	// Pack names are often receipt-shaped ("Smith's Crispy Bacon 150g"), so packs read as packs.
	if (packs !== null && product) return `${fmt(packs)} ${isOne(packs) ? "pack" : "packs"} of ${name}`;
	if (item.tracking === "servings") return `${fmt(qty)} ${isOne(qty) ? "serving" : "servings"} of ${name}`;
	if (item.unit_label) return `${fmt(qty)} ${isOne(qty) ? item.unit_label.replace(/s$/, "") : item.unit_label} of ${name}`;
	return `${fmt(qty)} ${name}`;
}

export function extraView(k: Kitchen, x: Extra): ExtraView {
	const item = k.itemById.get(x.item_id);
	const product = x.product_id ? (k.products.find((p) => p.id === x.product_id)?.name ?? null) : null;
	return {
		item_id: x.item_id,
		item: item?.name ?? "(gone)",
		tracking: item?.tracking ?? null,
		qty: x.qty,
		packs: x.packs,
		product_id: x.product_id,
		words: portionWords(item, x.qty, x.packs, product),
	};
}

const extrasOf = (k: Kitchen, p: PlanRow) => (p.extras ?? k.plan.find((x) => x.id === p.id)?.extras ?? []).map((x) => extraView(k, x));

/** What a log entry was, in one line: "Chilli & naan + 1 pack of Smith's + chips at the pub". */
export function logWhat(k: Kitchen, l: Pick<LogRow, "recipe_id" | "other_note" | "items">): string {
	const items = l.items ?? [];
	if (!l.recipe_id && !items.length) return `Other: ${l.other_note ?? ""}`;
	return [
		l.recipe_id ? (k.recipeById.get(l.recipe_id)?.name ?? "A recipe") : null,
		...items.map((i) => portionWords(k.itemById.get(i.item_id), i.qty, i.packs, i.product, i.name)),
		l.other_note,
	]
		.filter(Boolean)
		.join(" + ");
}

export function plannedMeal(k: Kitchen, p: PlanRow): PlannedMeal | null {
	const base = k.recipeById.get(p.recipe_id);
	if (!base) return null;
	const r = withExtras(base, p.extras);
	const others = computeEarmarks(k.plan, k.recipeById, k.clock, p.id);
	const cm = canMake(r, k.itemById, others);
	const setAside = r.ingredients
		.filter((i) => !i.is_sprinkle && i.amount !== null)
		.map((i) => k.itemById.get(i.item_id)?.name.toLowerCase())
		.filter(Boolean) as string[];
	const list = setAside.length > 1 ? `${setAside.slice(0, -1).join(", ")} and ${setAside[setAside.length - 1]}` : setAside[0];
	const note = cm.ok
		? list
			? `Everything's in. ${list[0].toUpperCase()}${list.slice(1)} ${setAside.length > 1 ? "are" : "is"} set aside for this.`
			: "Everything's in."
		: `Missing: ${cm.missing.join(", ")}. It's on the list.`;
	return {
		plan_id: p.id,
		recipe_id: r.id,
		name: r.name,
		spoons: r.spoons,
		minutes: r.minutes,
		time_words: timeWords(r.minutes),
		pace_words: paceWords(r),
		ready: cm.ok,
		missing: cm.missing,
		note,
		extras: extrasOf(k, p),
	};
}

export function itemViews(k: Kitchen): ItemView[] {
	const marks = computeEarmarks(k.plan, k.recipeById, k.clock);
	return k.items.map((i) => {
		const m = marks.get(i.id);
		return {
			...i,
			level: levelOf(i),
			available: availableOf(i, marks),
			earmarked: m?.amount ?? 0,
			earmark_uses: (m?.uses ?? []).map((u) => ({ recipe: u.recipe, amount: u.amount, when: u.when })),
			products: k.products.filter((p) => p.item_id === i.id),
		};
	});
}

export function recipeViews(k: Kitchen, includeArchived = false): RecipeView[] {
	const marks = computeEarmarks(k.plan, k.recipeById, k.clock);
	return k.recipes
		.filter((r) => includeArchived || !r.archived)
		.map((r) => {
			const stats = recipeStats(r.id, k.log, k.clock.today);
			const holding = k.plan.find((p) => p.recipe_id === r.id && holdsEarmark(p, k.clock));
			// A planned recipe's own ingredients are set aside for it, so "can
			// make" asks about everything else's earmarks.
			const cm = holding ? canMake(r, k.itemById, computeEarmarks(k.plan, k.recipeById, k.clock, holding.id)) : canMake(r, k.itemById, marks);
			return {
				id: r.id,
				name: r.name,
				spoons: r.spoons,
				minutes: r.minutes,
				time_words: timeWords(r.minutes),
				pace_words: paceWords(r),
				slots: r.slots,
				work_lunch: r.work_lunch,
				archived: r.archived,
				last_eaten: stats.last_eaten,
				last_words: sinceWords(stats.last_eaten, k.clock.today),
				times_this_month: stats.times_this_month,
				can_make: cm.ok,
				missing: cm.missing,
				planned: holding ? planWhen(holding) : null,
				keep_or_go: wantsKeepOrGo(r, stats, k.clock.today, k.settings),
			};
		});
}

export function recipeDetail(k: Kitchen, r: Recipe) {
	const holding = k.plan.find((p) => p.recipe_id === r.id && holdsEarmark(p, k.clock));
	const marks = computeEarmarks(k.plan, k.recipeById, k.clock, holding?.id);
	const stats = recipeStats(r.id, k.log, k.clock.today);
	return {
		...recipeViews(k, true).find((v) => v.id === r.id)!,
		steps: r.steps,
		notes: r.notes,
		recent: stats.recent.map((x) => ({ ...x, label: slotLabel(x.eaten_on, x.slot) })),
		ingredients: r.ingredients.map((ing) => {
			const item = k.itemById.get(ing.item_id)!;
			return {
				item_id: ing.item_id,
				name: item?.name ?? "(gone)",
				tracking: item?.tracking,
				unit_label: item?.unit_label ?? null,
				amount: ing.amount,
				is_sprinkle: ing.is_sprinkle,
				is_basic: item?.is_basic ?? false,
				available: item ? availableOf(item, marks) : null,
				state: item?.state ?? null,
				level: item ? levelOf(item) : "out",
			};
		}),
	};
}

export function weekGrid(k: Kitchen, monday: string) {
	const days = Array.from({ length: 7 }, (_, n) => addDays(monday, n));
	return {
		monday,
		label: `${dayShort(days[0])} ${Number(days[0].slice(8))} – ${dayShort(days[6])} ${Number(days[6].slice(8))} ${houseFormat({ month: "short", timeZone: "UTC" }).format(new Date(`${days[6]}T00:00:00Z`))}`,
		days: days.map((date) => {
			const cell = (slot: PlanSlot): Cell => {
				const p = k.plan.find((x) => x.date === date && x.slot === slot && x.status === "planned") ??
					k.plan.find((x) => x.date === date && x.slot === slot && x.status === "eaten");
				const r = p ? k.recipeById.get(p.recipe_id) : undefined;
				return {
					plan: p && r ? { id: p.id, recipe_id: r.id, name: r.name, status: p.status, extras: extrasOf(k, p) } : null,
					eaten: k.log
						.filter((l) => l.eaten_on === date && l.slot === slot)
						.map((l) => ({
							log_id: l.id,
							name: l.recipe_id || l.items?.length ? logWhat(k, { ...l, other_note: null }) : "Other",
							note: l.other_note,
						})),
				};
			};
			return { date, day: dayShort(date), dom: Number(date.slice(8)), lunch: cell("lunch"), dinner: cell("dinner") };
		}),
	};
}

export function stillToEat(k: Kitchen) {
	return k.plan
		.filter((p) => p.status === "deferred" && holdsEarmark(p, k.clock))
		.map((p) => ({
			plan_id: p.id,
			recipe_id: p.recipe_id,
			name: k.recipeById.get(p.recipe_id)?.name ?? "A recipe",
			from: p.deferred_from ? dayShort(p.deferred_from) : null,
			from_date: p.deferred_from,
			hold_until: p.hold_until,
			extras: extrasOf(k, p),
		}));
}

export function carryOvers(k: Kitchen) {
	const cutoff = k.clock.now.getTime() - k.settings.carry_over_days * 86_400_000;
	return k.plan
		.filter((p) => p.status === "lapsed" && p.hold_until && Date.parse(p.hold_until) >= cutoff)
		.map((p) => ({
			plan_id: p.id,
			recipe_id: p.recipe_id,
			name: k.recipeById.get(p.recipe_id)?.name ?? "A recipe",
			from: p.deferred_from ? dayShort(p.deferred_from) : null,
			from_date: p.deferred_from,
			extras: extrasOf(k, p),
		}));
}

export type SuggestFilter = { max_spoons?: number | null; max_minutes?: number | null };

export function suggestFor(k: Kitchen, slot: RecipeSlot, filter: SuggestFilter = {}, exclude: string[] = []): Suggestion[] {
	return suggest({
		slot,
		max_spoons: filter.max_spoons ?? null,
		max_minutes: filter.max_minutes ?? null,
		exclude,
		recipes: k.recipes,
		items: k.itemById,
		marks: computeEarmarks(k.plan, k.recipeById, k.clock),
		log: k.log,
		settings: k.settings,
		today: k.clock.today,
	});
}

/** Today's next meal: the planned one, or three ideas. */
export function nextMeal(k: Kitchen, exclude: string[] = []) {
	const loggedToday = k.log.filter((l) => l.eaten_on === k.clock.today).map((l) => l.slot as LogSlot);
	const { date, slot } = nextMealSlot(k.clock, k.settings, loggedToday);
	const p = k.plan.find((x) => x.status === "planned" && x.date === date && x.slot === slot);
	const planned = p ? plannedMeal(k, p) : null;
	return {
		date,
		slot,
		when: date === k.clock.today ? slot : `tomorrow's ${slot}`,
		planned,
		suggestions: planned ? [] : suggestFor(k, slot, {}, exclude),
	};
}

export type ListRow = {
	id: string;
	item_id: string | null;
	label: string;
	reason: "plan" | "staple" | "hand";
	detail: string;
	ha_uid: string | null;
	on_ha: boolean;
	done: boolean;
	created_at: string;
};

export async function readList(supabase: SupabaseClient): Promise<ListRow[]> {
	const { data, error } = await supabase
		.from("kitchen_list")
		.select("id, item_id, label, reason, detail, ha_uid, on_ha, done, created_at")
		.order("created_at");
	if (error) fail("read the shopping list", error);
	return (data ?? []) as ListRow[];
}

export const wanted = (k: Kitchen): WantedLine[] => wantedList(k.items, k.recipeById, k.plan, k.clock);

/**
 * Meals a log could be eating: planned (any day) or waiting in Still to eat,
 * with their extras — what I ate pre-fills from when its recipe matches.
 */
export function openPlans(k: Kitchen) {
	return k.plan
		.filter((p) => p.status === "planned" || p.status === "deferred")
		.map((p) => ({ plan_id: p.id, recipe_id: p.recipe_id, status: p.status, date: p.date, slot: p.slot, when: planWhen(p), extras: extrasOf(k, p) }));
}

/** One day's log, newest first, each with its id (for undo) and what it was. */
export function dayLog(k: Kitchen, date = k.clock.today) {
	return k.log
		.filter((l) => l.eaten_on === date)
		.sort((a, b) => b.created_at.localeCompare(a.created_at))
		.map((l) => ({ log_id: l.id, slot: l.slot, what: logWhat(k, l), source: l.source, at: l.created_at }));
}

/** The pantry item the quick button counts down (Kitchen settings name it). Null: no button. */
export function pepsiItem(k: Kitchen) {
	const name = k.settings.pepsi_item.toLowerCase();
	return k.items.find((i) => i.name.toLowerCase() === name) ?? null;
}

/** Everything the room shows, in one read. */
export async function snapshot(supabase: SupabaseClient, k: Kitchen, week?: string) {
	const list = await readList(supabase);
	const monday = mondayOf(week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? week : k.clock.today);
	const marks = computeEarmarks(k.plan, k.recipeById, k.clock);
	const pepsi = pepsiItem(k);
	return {
		today: k.clock.today,
		today_words: dateWords(k.clock.today),
		this_monday: mondayOf(k.clock.today),
		next: nextMeal(k),
		scrounge: showScrounge(k.clock, k.settings) ? breakfastScrounge(k.items, marks, k.settings) : null,
		week: weekGrid(k, monday),
		this_week: weekGrid(k, mondayOf(k.clock.today)),
		still_to_eat: stillToEat(k),
		carry_over: carryOvers(k),
		open_plans: openPlans(k),
		today_log: dayLog(k),
		recipes: recipeViews(k, true),
		items: itemViews(k),
		list: list.filter((l) => !l.done),
		pepsi: pepsi ? { item_id: pepsi.id, name: pepsi.name, quantity: pepsi.quantity } : null,
		archived: k.archived.map((i) => ({ id: i.id, name: i.name, tracking: i.tracking })),
	};
}

// ── Writes: stock ───────────────────────────────────────────────────────────

/** One stock change through the database function. Returns the item as held. */
export async function applyStock(
	supabase: SupabaseClient,
	itemId: string,
	change: { delta?: number; set?: number; state?: StockState },
	reason: StockReason,
	source: Source,
	ref: string | null = null,
): Promise<Item> {
	const { data, error } = await supabase.rpc("kitchen_stock_apply", {
		p_item: itemId,
		p_delta: change.delta ?? null,
		p_set: change.set ?? null,
		p_state: change.state ?? null,
		p_reason: reason,
		p_ref: ref,
		p_source: source,
	});
	if (error) fail("change the stock", error);
	if (!data) throw new Error("That pantry item was deleted before the change landed — nothing was written.");
	return normItem(data as Record<string, unknown>);
}

/**
 * One stock line as a database function answers it ({ item_id, was, item }):
 * bring the kitchen in hand up to date with the item as now held, and say
 * what changed in words the caller can show.
 */
function takeHeld(k: Kitchen, s: { item_id: string; was: number | string | null; item: Record<string, unknown> }): { name: string; was: number | null; now: number | null } {
	const held = normItem(s.item);
	const item = k.itemById.get(s.item_id);
	if (item) Object.assign(item, held);
	else k.itemById.set(held.id, held);
	return { name: held.name, was: s.was === null || s.was === undefined ? null : Number(s.was), now: held.quantity };
}

// ── Portions: an item and how much of it ────────────────────────────────────

/** An item and how much: qty in its own units (servings or a count), or packs of one of its pack sizes. */
export type PortionInput = {
	/** The item's name or id. */
	item: string;
	qty?: number | string | null;
	packs?: number | string | null;
	/** Which pack size, by name or id — only needed when the item has more than one. */
	product?: string | null;
};

export type Portion = { item: Item; qty: number | null; packs: number | null; product: Product | null };

const optPositive = (v: unknown, what: string): number | null => {
	if (v === null || v === undefined || v === "") return null;
	const n = typeof v === "number" ? v : Number(v);
	if (!Number.isFinite(n) || n <= 0) throw new Error(`${what} is a positive number.`);
	return n;
};

/**
 * One item and an amount, checked before anything is written. Servings (or
 * the count) by default, 1 if nothing's said; packs need a pack size: the
 * item's only one, or the one named. In / low / out items take no amount.
 */
export function resolvePortion(k: Kitchen, raw: PortionInput): Portion {
	const ref = typeof raw?.item === "string" ? raw.item.trim() : "";
	if (!ref) throw new Error("Every item names a pantry item.");
	const item = findItem(k, ref);
	const qty = optPositive(raw.qty, `${item.name}'s qty`);
	const packs = optPositive(raw.packs, `${item.name}'s packs`);
	if (item.tracking === "state") return { item, qty: null, packs: null, product: null };
	if (qty !== null && packs !== null) throw new Error(`${item.name}: give qty OR packs, not both.`);
	if (packs === null) return { item, qty: qty ?? 1, packs: null, product: null };

	const packsOf = k.products.filter((p) => p.item_id === item.id);
	let product: Product | null = null;
	const want = typeof raw.product === "string" ? raw.product.trim().toLowerCase() : "";
	if (want) {
		product = packsOf.find((p) => p.id === raw.product || p.name.toLowerCase() === want) ?? null;
		if (!product) throw new Error(`${item.name} has no pack called "${raw.product}". Its packs: ${packsOf.map((p) => p.name).join(", ") || "none"}.`);
	} else {
		const sizes = new Set(packsOf.map((p) => p.servings_per_pack));
		if (sizes.size === 0) throw new Error(`${item.name} has no pack size yet — give qty instead, or add a pack with kitchen_product_save.`);
		if (sizes.size > 1) {
			throw new Error(`${item.name} comes in more than one pack (${packsOf.map((p) => `${p.name}: ${p.servings_per_pack}`).join(", ")}) — say which with product.`);
		}
		product = packsOf[0];
	}
	return { item, qty: packs * product.servings_per_pack, packs, product };
}

// ── Writes: the log ─────────────────────────────────────────────────────────

export type LogInput = {
	slot: LogSlot;
	date?: string | null;
	recipe_id?: string | null;
	other_note?: string | null;
	plan_id?: string | null;
	/**
	 * Pantry items eaten in this entry. Left out (undefined) on a planned meal,
	 * the meal's extras are taken as eaten; given (even empty), what's given is
	 * what was eaten.
	 */
	items?: PortionInput[] | null;
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;

type StockLine = { name: string; was: number | null; now: number | null };

/**
 * Log something eaten: one row holding any mix of a recipe, pantry items and
 * a note. A library recipe decrements its ingredients (never the sprinkles);
 * counted items decrement by their amount; in / low / out items are logged
 * but never counted down (the result names them, so someone can ask "low or
 * out?"); a note touches nothing. A meal that was planned (passed as
 * plan_id, or found: the same recipe planned for that day, or waiting in
 * Still to eat) is marked eaten, so its earmark — extras too — releases
 * rather than being eaten twice. What the plan row was is kept on the log
 * row, for undo.
 */
export async function logMeal(supabase: SupabaseClient, k: Kitchen, input: LogInput, source: Source) {
	if (!(LOG_SLOTS as readonly string[]).includes(input.slot)) throw new Error(`slot is one of: ${LOG_SLOTS.join(", ")}.`);
	const date = input.date ? input.date.trim() : k.clock.today;
	if (!YMD.test(date)) throw new Error("date must look like 2026-10-08.");
	const note = input.other_note?.trim() || null;
	let recipe: Recipe | null = null;
	if (input.recipe_id) {
		recipe = k.recipeById.get(input.recipe_id) ?? null;
		if (!recipe) throw new Error("No such recipe.");
	}
	if (input.items !== undefined && input.items !== null && !Array.isArray(input.items)) throw new Error("items is a list of { item, qty?, packs? }.");
	// Resolve every item before writing anything, so a bad one writes nothing.
	let portions: Portion[] | null = input.items ? input.items.map((raw) => resolvePortion(k, raw)) : null;

	let plan: PlanRow | null = null;
	if (input.plan_id) {
		plan = k.plan.find((p) => p.id === input.plan_id) ?? null;
		if (!plan) throw new Error("No such plan entry.");
		if (plan.status === "eaten") throw new Error("That planned meal is already logged as eaten.");
		recipe ??= k.recipeById.get(plan.recipe_id) ?? null;
	} else if (recipe) {
		plan =
			k.plan.find((p) => p.status === "planned" && p.recipe_id === recipe!.id && p.date === date && (p.slot === input.slot || input.slot === "snack")) ??
			k.plan.find((p) => p.status === "planned" && p.recipe_id === recipe!.id && p.date === date) ??
			k.plan.find((p) => p.status === "deferred" && p.recipe_id === recipe!.id) ??
			null;
	}

	// The planned meal's extras, when nobody said otherwise.
	const extrasFromPlan = portions === null && plan !== null && (plan.extras?.length ?? 0) > 0;
	if (extrasFromPlan) {
		portions = plan!.extras!.flatMap((x) => {
			const item = k.itemById.get(x.item_id);
			if (!item) return [];
			const product = x.product_id ? (k.products.find((p) => p.id === x.product_id) ?? null) : null;
			return [{ item, qty: item.tracking === "state" ? null : x.qty, packs: product ? x.packs : null, product }];
		});
	}
	portions ??= [];

	if (!recipe && !note && !portions.length) throw new Error("Log a recipe, some pantry items, or say what it was with other_note.");

	const items: LogItem[] = portions.map((p) => ({ item_id: p.item.id, name: p.item.name, qty: p.qty, packs: p.packs, product: p.product?.name ?? null }));
	const planBefore: PlanBefore | null = plan
		? { status: plan.status, date: plan.date, slot: plan.slot, deferred_at: plan.deferred_at, deferred_from: plan.deferred_from, hold_until: plan.hold_until }
		: null;

	// What comes out of stock: the recipe's ingredients (never a sprinkle, never
	// an in / low / out item), then the pantry items eaten with it.
	const take: { item_id: string; delta: number }[] = [];
	if (recipe) {
		for (const ing of recipe.ingredients) {
			if (ing.is_sprinkle || ing.amount === null) continue;
			const item = k.itemById.get(ing.item_id);
			if (!item || item.tracking === "state") continue;
			take.push({ item_id: item.id, delta: -ing.amount });
		}
	}
	const stateItems: { item: string; state: StockState | null; ask: string }[] = [];
	for (const p of portions) {
		if (p.item.tracking === "state" || p.qty === null) {
			stateItems.push({ item: p.item.name, state: p.item.state, ask: `${p.item.name} is tracked in / low / out — is it low or out now?` });
			continue;
		}
		take.push({ item_id: p.item.id, delta: -p.qty });
	}

	// One database function, so one transaction (kitchen_log_meal): the
	// planned meal is marked eaten, the meal is logged, and every ingredient
	// comes out of stock, or none of that happens. It used to be three kinds
	// of request in a row, and a failure part-way left a meal logged with
	// only some of its ingredients taken (audit 4.5, Wave 4).
	//
	// Marking the planned meal eaten is still the gate against two taps of
	// Had it (audit 3.12): inside the function it only changes a row that is
	// not eaten yet, and refuses the whole meal otherwise.
	const slot: PlanSlot = (PLAN_SLOTS as readonly string[]).includes(input.slot) ? (input.slot as PlanSlot) : (plan?.slot ?? "dinner");
	const patch = plan ? { status: "eaten" as const, date: plan.date ?? date, slot: plan.slot ?? slot } : null;
	const { data, error } = await supabase.rpc("kitchen_log_meal", {
		p_log: { eaten_on: date, slot: input.slot, recipe_id: recipe?.id ?? null, other_note: note, items, plan_before: planBefore },
		p_plan_id: plan?.id ?? null,
		p_plan_patch: patch,
		p_stock: take,
		p_source: source,
	});
	if (error) {
		if (/already logged as eaten/.test(error.message)) throw new Error("That planned meal is already logged as eaten.");
		if (/deleted before the change landed/.test(error.message)) throw new Error("That pantry item was deleted before the change landed — nothing was written.");
		fail("log that", error);
	}
	const done = data as { log: LogRow; stock: { item_id: string; was: number | string | null; item: Record<string, unknown> }[] };
	if (plan && patch) Object.assign(plan, patch);
	const row = { ...done.log, items, plan_before: planBefore };
	k.log.unshift(row);
	const stock: StockLine[] = done.stock.map((s) => takeHeld(k, s));

	return {
		log: {
			id: row.id,
			eaten_on: row.eaten_on,
			slot: row.slot,
			what: logWhat(k, row),
			recipe: recipe?.name ?? null,
			items: items.map((i) => portionWords(k.itemById.get(i.item_id), i.qty, i.packs, i.product, i.name)),
			other_note: note,
			source: row.source,
		},
		plan_marked_eaten: plan ? { plan_id: plan.id, was: planWhen({ ...plan, ...planBefore!, status: "planned" }) } : null,
		...(extrasFromPlan ? { extras_from_plan: items.map((i) => i.name) } : {}),
		stock,
		...(stateItems.length ? { state_items: stateItems } : {}),
		last_eaten: recipe ? recipeStats(recipe.id, k.log, k.clock.today).last_eaten : null,
	};
}

/**
 * Undo one log entry, as if it never happened: the stock it took goes back
 * (each item by exactly what came off, after the clamp), the plan entry it
 * marked eaten returns to what it was (planned on its day, or waiting in
 * Still to eat), and the row is deleted. The shopping list follows on its own
 * at the next sync, since it's worked out from stock and plan. Checked first:
 * a plan that can't go back into its slot (something else is planned there
 * now) stops the undo before anything changes.
 */
export async function undoLog(supabase: SupabaseClient, k: Kitchen, logId: string, source: Source) {
	if (!isKitchenId(logId)) throw new Error("Which log entry? Pass its log_id (kitchen_today lists today's).");
	const { data, error } = await supabase.from("kitchen_log").select(LOG_COLS).eq("id", logId).maybeSingle();
	if (error) fail("read that log entry", error);
	if (!data) throw new Error("That log entry isn't there — it may already have been undone.");
	const row = { ...(data as LogRow), items: (data as LogRow).items ?? [] };
	const what = logWhat(k, row);

	// The plan entry: what goes back, and whether it can.
	const plan = row.plan_id ? (k.plan.find((p) => p.id === row.plan_id) ?? null) : null;
	let restore: Record<string, unknown> | null = null;
	if (plan && plan.status === "eaten") {
		const before: PlanBefore = row.plan_before ?? {
			// Logged before undo existed: it was planned for the day it was eaten.
			status: "planned",
			date: plan.date,
			slot: plan.slot,
			deferred_at: null,
			deferred_from: null,
			hold_until: null,
		};
		if (before.status === "planned") {
			const taken = k.plan.find((p) => p.id !== plan.id && p.status === "planned" && p.date === before.date && p.slot === before.slot);
			if (taken) {
				throw new Error(
					`Can't undo: ${slotLabel(before.date!, before.slot!)} has ${k.recipeById.get(taken.recipe_id)?.name ?? "another meal"} planned now. Clear or move that first.`,
				);
			}
		}
		restore = { ...before };
	}

	// One database function, so one transaction (kitchen_log_undo): the stock
	// this entry took goes back, the planned meal goes back, and the row is
	// removed, or none of that happens. Done as separate requests, a failure
	// after the stock went back left the row there, and undoing it again put
	// the stock back a second time (audit 4.5, Wave 4).
	const undone = await supabase.rpc("kitchen_log_undo", { p_log_id: logId, p_plan_id: plan && restore ? plan.id : null, p_plan_restore: restore, p_source: source });
	if (undone.error) {
		if (/already have been undone/.test(undone.error.message)) throw new Error("That log entry isn't there — it may already have been undone.");
		fail("undo that", undone.error);
	}
	const back = undone.data as { stock: { item_id: string; was: number | string | null; item: Record<string, unknown> }[]; plan: Record<string, unknown> | null };
	const stock: StockLine[] = back.stock.map((s) => takeHeld(k, s));

	let planRestored: { plan_id: string; status: string; when: string } | null = null;
	if (plan && back.plan) {
		Object.assign(plan, back.plan);
		planRestored = { plan_id: plan.id, status: plan.status, when: planWhen(plan) };
	}

	const at = k.log.findIndex((l) => l.id === logId);
	if (at >= 0) k.log.splice(at, 1);

	return { undone: { log_id: logId, eaten_on: row.eaten_on, slot: row.slot, what }, stock, plan_restored: planRestored };
}

// ── Writes: the plan ────────────────────────────────────────────────────────

export const PLAN_ACTIONS = ["add", "swap", "skip", "defer", "clear", "carry_over", "let_go", "extras"] as const;
export type PlanAction = (typeof PLAN_ACTIONS)[number];

export type PlanInput = {
	action: PlanAction;
	plan_id?: string | null;
	date?: string | null;
	slot?: string | null;
	recipe_id?: string | null;
	with_plan_id?: string | null;
	/** add: the meal's extras; extras: the whole new list (empty clears them). */
	extras?: PortionInput[] | null;
};

/** Replace a plan row's extras with these (already resolved). */
async function setExtras(supabase: SupabaseClient, p: PlanRow, portions: Portion[]) {
	// One database function (kitchen_extras_set): the old extras go and the new
	// ones arrive together. As two requests, a failure between them left the
	// meal with no extras at all.
	const { data, error } = await supabase.rpc("kitchen_extras_set", {
		p_plan_id: p.id,
		p_rows: portions.map((x) => ({ item_id: x.item.id, qty: x.qty, packs: x.packs, product_id: x.product?.id ?? null })),
	});
	if (error) fail("save the extras", error);
	p.extras = ((data ?? []) as Record<string, unknown>[]).map(normExtra);
}

async function planUpdate(supabase: SupabaseClient, id: string, patch: Record<string, unknown>) {
	const { data, error } = await supabase
		.from("kitchen_plan")
		.update({ ...patch, updated_at: new Date().toISOString() })
		.eq("id", id)
		.select(PLAN_COLS)
		.single();
	if (error) {
		if (error.code === "23505") throw new Error("That slot already has a meal planned — swap it or clear it first.");
		fail("change the plan", error);
	}
	return data as PlanRow;
}

/**
 * The plan's verbs, with the earmark rules falling out of the status:
 *  add: a recipe into a lunch/dinner slot (it starts holding at once).
 *  swap: with another planned meal (exchange slots), or replace the recipe.
 *  skip: released at once. defer: off the grid into Still to eat, holding
 *  until the end of the next Friday. clear: a mistake, removed entirely.
 *  carry_over: a deferred or lapsed meal gets a day and a slot again.
 *  let_go: a lapsed meal's "carry over?" answered no.
 *  extras: set a meal's extras (pantry items on the side, held like its
 *  ingredients); add takes them too. They follow their meal through skip,
 *  defer, carry_over and a swap of days; replacing the recipe leaves them on
 *  the slot, since they're the day's, not the recipe's.
 */
export async function planAction(supabase: SupabaseClient, k: Kitchen, input: PlanInput) {
	const find = (id: string | null | undefined) => {
		const p = id ? k.plan.find((x) => x.id === id) : null;
		if (!p) throw new Error("No such plan entry — kitchen_today shows the plan with ids.");
		return p;
	};
	const dateSlot = () => {
		const date = (input.date ?? "").trim();
		const slot = (input.slot ?? "").trim().toLowerCase();
		if (!YMD.test(date)) throw new Error("date must look like 2026-10-09.");
		if (!(PLAN_SLOTS as readonly string[]).includes(slot)) throw new Error("slot is lunch or dinner (breakfast is never planned).");
		if (date < k.clock.today) throw new Error("That day has gone — plan today or later.");
		return { date, slot: slot as PlanSlot };
	};
	const name = (p: PlanRow) => k.recipeById.get(p.recipe_id)?.name ?? "A recipe";
	const extrasIn = () => {
		if (input.extras === undefined || input.extras === null) return null;
		if (!Array.isArray(input.extras)) throw new Error("extras is a list of { item, qty?, packs? }.");
		return input.extras.map((x) => resolvePortion(k, x));
	};

	switch (input.action) {
		case "add": {
			const { date, slot } = dateSlot();
			if (!input.recipe_id || !k.recipeById.has(input.recipe_id)) throw new Error("Which recipe? Pass recipe.");
			const extras = extrasIn();
			const { data, error } = await supabase
				.from("kitchen_plan")
				.insert({ date, slot, recipe_id: input.recipe_id, status: "planned" })
				.select(PLAN_COLS)
				.single();
			if (error) {
				if (error.code === "23505") throw new Error(`${slotLabel(date, slot)} already has a meal planned — swap it or clear it first.`);
				fail("add to the plan", error);
			}
			const row = { ...(data as PlanRow), extras: [] };
			k.plan.push(row);
			if (extras?.length) await setExtras(supabase, row, extras);
			return { action: "added", plan: planOut(k, row) };
		}
		case "extras": {
			const p = find(input.plan_id);
			if (p.status === "eaten" || p.status === "skipped") throw new Error(`That meal is ${p.status} — extras go on a planned, deferred or lapsed one.`);
			const extras = extrasIn();
			if (extras === null) throw new Error("Pass extras: the full list for this meal ([] clears them).");
			await setExtras(supabase, p, extras);
			return { action: extras.length ? "extras_set" : "extras_cleared", plan: planOut(k, p) };
		}
		case "swap": {
			const p = find(input.plan_id);
			if (input.with_plan_id) {
				const q = find(input.with_plan_id);
				if (p.status !== "planned" || q.status !== "planned") throw new Error("Swapping days works between two planned meals.");
				// Exchange recipes rather than dates: no moment where two meals share a
				// slot. The extras belong to the meal, so they travel with it.
				const a = await planUpdate(supabase, p.id, { recipe_id: q.recipe_id });
				const b = await planUpdate(supabase, q.id, { recipe_id: p.recipe_id });
				const pIds = (p.extras ?? []).map((x) => x.id);
				const qIds = (q.extras ?? []).map((x) => x.id);
				if (pIds.length) {
					const up = await supabase.from("kitchen_plan_extras").update({ plan_id: q.id }).in("id", pIds);
					if (up.error) fail("move the extras", up.error);
				}
				if (qIds.length) {
					const up = await supabase.from("kitchen_plan_extras").update({ plan_id: p.id }).in("id", qIds);
					if (up.error) fail("move the extras", up.error);
				}
				const pExtras = (q.extras ?? []).map((x) => ({ ...x, plan_id: p.id }));
				const qExtras = (p.extras ?? []).map((x) => ({ ...x, plan_id: q.id }));
				Object.assign(p, a, { extras: pExtras });
				Object.assign(q, b, { extras: qExtras });
				return { action: "swapped", plans: [planOut(k, p), planOut(k, q)] };
			}
			if (!input.recipe_id || !k.recipeById.has(input.recipe_id)) throw new Error("Swap for what? Pass recipe, or with_plan_id.");
			if (p.status !== "planned" && p.status !== "deferred") throw new Error(`That meal is ${p.status}; only planned or deferred meals swap.`);
			const was = name(p);
			// Extras are the day's, not the recipe's: they stay on the slot.
			const held = await planUpdate(supabase, p.id, { recipe_id: input.recipe_id });
			Object.assign(p, held);
			return { action: "replaced", was, plan: planOut(k, p) };
		}
		case "skip": {
			const p = find(input.plan_id);
			if (p.status !== "planned" && p.status !== "deferred") throw new Error(`That meal is already ${p.status}.`);
			const held = await planUpdate(supabase, p.id, { status: "skipped" });
			Object.assign(p, held);
			return { action: "skipped", plan: planOut(k, p) };
		}
		case "defer": {
			const p = find(input.plan_id);
			if (p.status !== "planned") throw new Error(`Only a planned meal defers; that one is ${p.status}.`);
			const held = await planUpdate(supabase, p.id, {
				status: "deferred",
				deferred_at: new Date().toISOString(),
				deferred_from: p.date,
				hold_until: holdUntilFor(k.clock.today),
				date: null,
				slot: null,
			});
			Object.assign(p, held);
			return { action: "deferred", plan: planOut(k, p) };
		}
		case "clear": {
			const p = find(input.plan_id);
			if (p.status === "eaten") throw new Error("That meal's been eaten — it stays in the history.");
			const gone = await supabase.from("kitchen_plan_extras").delete().eq("plan_id", p.id);
			if (gone.error) fail("clear its extras", gone.error);
			const { error } = await supabase.from("kitchen_plan").delete().eq("id", p.id);
			if (error) fail("clear that from the plan", error);
			k.plan.splice(k.plan.indexOf(p), 1);
			return { action: "cleared", was: `${name(p)} · ${planWhen(p)}` };
		}
		case "carry_over": {
			const p = find(input.plan_id);
			if (p.status !== "deferred" && p.status !== "lapsed") throw new Error("Only a deferred or lapsed meal carries over.");
			const { date, slot } = dateSlot();
			const held = await planUpdate(supabase, p.id, { status: "planned", date, slot, hold_until: null, deferred_at: null });
			Object.assign(p, held);
			return { action: "carried_over", plan: planOut(k, p) };
		}
		case "let_go": {
			const p = find(input.plan_id);
			if (p.status !== "lapsed" && p.status !== "deferred") throw new Error("Only a deferred or lapsed meal can be let go.");
			const held = await planUpdate(supabase, p.id, { status: "skipped" });
			Object.assign(p, held);
			return { action: "let_go", plan: planOut(k, p) };
		}
		default:
			throw new Error(`action is one of: ${PLAN_ACTIONS.join(", ")}.`);
	}
}

/** A plan row as held, in words, with what it's holding right now. */
export function planOut(k: Kitchen, p: PlanRow) {
	const r = k.recipeById.get(p.recipe_id);
	const holds = holdsEarmark(p, k.clock);
	return {
		plan_id: p.id,
		recipe: r?.name ?? "A recipe",
		recipe_id: p.recipe_id,
		status: p.status,
		when: planWhen(p),
		date: p.date,
		slot: p.slot,
		...(p.status === "deferred" && p.hold_until ? { holding_until: p.hold_until } : {}),
		extras: extrasOf(k, p).map((x) => x.words),
		set_aside: holds
			? [
					...(r?.ingredients ?? [])
						.filter((i) => !i.is_sprinkle && i.amount !== null)
						.map((i) => `${qtyWords(i.amount!)} ${k.itemById.get(i.item_id)?.name ?? "?"}`),
					...(p.extras ?? []).filter((x) => x.qty !== null).map((x) => `${qtyWords(x.qty!)} ${k.itemById.get(x.item_id)?.name ?? "?"} (extra)`),
				]
			: [],
	};
}

// ── Writes: recipes, items, products ────────────────────────────────────────

const pick = <T extends string>(v: unknown, allowed: readonly T[]): T | null =>
	typeof v === "string" && (allowed as readonly string[]).includes(v.trim().toLowerCase()) ? (v.trim().toLowerCase() as T) : null;

const positive = (v: unknown): number | null => {
	if (v === null || v === undefined || v === "") return null;
	const n = typeof v === "number" ? v : Number(v);
	if (!Number.isFinite(n) || n <= 0) throw new Error("Amounts are positive numbers.");
	return n;
};

export type IngredientInput = { item: string; amount?: number | string | null; is_sprinkle?: boolean; tracking?: string };

/**
 * Create or edit a recipe. ingredients, when given, replace the whole list;
 * each names a pantry item (by name or id). A name the pantry doesn't know
 * needs `tracking` to be created alongside — never a silent new item.
 */
export async function saveRecipe(supabase: SupabaseClient, k: Kitchen, input: Record<string, unknown>) {
	const current = input.id ? findRecipe(k, String(input.id), true) : null;
	const built = buildRecipe(k, input, current);
	if (current) recipeMoved(k, current, input, built);
	const { fields, ings, toCreate } = built;

	for (const c of toCreate) {
		const made = await createItem(supabase, k, { name: c.name, tracking: c.tracking });
		for (const i of ings ?? []) if (i.item_id === `new:${c.name.toLowerCase()}`) {
			i.item_id = made.id;
			if (made.tracking === "state") i.amount = null;
		}
	}

	// One database function, so one transaction (kitchen_recipe_save): the
	// recipe's own fields and its whole ingredient list change together, or
	// not at all. As separate requests, the old ingredient list was deleted
	// first, and if the new one then failed to go in, the recipe was left with
	// no ingredients (audit 4.5, Wave 4). `ings` null leaves the list alone.
	const { data, error } = await supabase.rpc("kitchen_recipe_save", { p_id: current?.id ?? null, p_fields: fields, p_ingredients: ings });
	if (error) fail("save the recipe", error.code === "23505" ? { message: "a recipe already has that name" } : error);
	return data as string;
}

type RecipeBuild = {
	fields: Record<string, unknown>;
	/** The whole new ingredient list, or null when the save leaves ingredients alone. */
	ings: { item_id: string; amount: number | null; is_sprinkle: boolean }[] | null;
	toCreate: { name: string; tracking: Tracking }[];
};

/**
 * What a recipe save would write, worked out before anything is written, so
 * a bad field or ingredient writes nothing. `current` is the recipe being
 * edited, or null for a new one. Also run over `_was`, what the form started
 * from, so that is in the same terms as what is being saved (recipeMoved).
 */
function buildRecipe(k: Kitchen, input: Record<string, unknown>, current: Recipe | null): RecipeBuild {
	const fields: Record<string, unknown> = {};
	if (input.name !== undefined) {
		const n = String(input.name ?? "").trim();
		if (!n) throw new Error("A recipe needs a name.");
		if (n.length > 120) throw new Error("Recipe names are capped at 120 characters.");
		fields.name = n;
	} else if (!current) throw new Error("A recipe needs a name.");
	if (input.spoons !== undefined) {
		const n = Number(input.spoons);
		if (!Number.isInteger(n) || n < SPOONS_MIN || n > SPOONS_MAX) throw new Error(`spoons is a whole number from ${SPOONS_MIN} (barely any energy) to ${SPOONS_MAX} (a lot).`);
		fields.spoons = n;
	} else if (!current) throw new Error(`A recipe needs spoons: ${SPOONS_MIN} to ${SPOONS_MAX}, the energy it takes.`);
	if (input.minutes !== undefined) {
		const n = Number(input.minutes);
		if (!Number.isFinite(n) || n <= 0) throw new Error("minutes is the rough time start to finish, e.g. 15, 30 or 60.");
		fields.minutes = roughMinutes(n);
	} else if (!current) throw new Error("A recipe needs a rough time in minutes, start to finish (e.g. 15, 30, 60).");
	if (input.slots !== undefined) {
		const raw = Array.isArray(input.slots) ? input.slots : String(input.slots).split(",");
		const slots = raw.map((s) => pick(s, RECIPE_SLOTS));
		if (slots.some((s) => !s)) throw new Error("slots are breakfast, lunch and/or dinner.");
		fields.slots = [...new Set(slots)];
	}
	if (input.work_lunch !== undefined) fields.work_lunch = input.work_lunch === true || input.work_lunch === "true";
	if (input.steps !== undefined) fields.steps = String(input.steps ?? "").replace(/\r\n/g, "\n").trim() || null;
	if (input.notes !== undefined) fields.notes = String(input.notes ?? "").replace(/\r\n/g, "\n");
	if (input.archived !== undefined) fields.archived = input.archived === true || input.archived === "true";
	if (input.keep === true) fields.kept_at = new Date().toISOString();

	// Resolve ingredients before writing anything, so a bad one writes nothing.
	let ings: { item_id: string; amount: number | null; is_sprinkle: boolean }[] | null = null;
	const toCreate: { name: string; tracking: Tracking }[] = [];
	if (input.ingredients !== undefined) {
		if (!Array.isArray(input.ingredients)) throw new Error("ingredients is a list of { item, amount, is_sprinkle }.");
		ings = [];
		for (const raw of input.ingredients as IngredientInput[]) {
			const ref = String(raw?.item ?? "").trim();
			if (!ref) throw new Error("Every ingredient names an item.");
			let item: Item | null = null;
			try {
				item = findItem(k, ref);
			} catch (e) {
				const tracking = pick(raw.tracking, TRACKINGS);
				if (!tracking || isKitchenId(ref)) throw e;
				toCreate.push({ name: ref, tracking });
			}
			const amount = positive(raw.amount);
			const id = item?.id ?? `new:${ref.toLowerCase()}`;
			if (ings.some((i) => i.item_id === id)) throw new Error(`${ref} is in the list twice.`);
			ings.push({ item_id: id, amount: item?.tracking === "state" ? null : amount, is_sprinkle: raw.is_sprinkle === true });
		}
	}
	return { fields, ings, toCreate };
}

/** An ingredient list in one order, so two lists holding the same things compare equal. */
const ingredientsInOrder = (list: readonly Ingredient[]) =>
	list.map((i) => ({ item_id: i.item_id, amount: i.amount, is_sprinkle: i.is_sprinkle })).sort((a, b) => a.item_id.localeCompare(b.item_id));

/** A built save, or a recipe as held, in terms that compare: slots and ingredients in one order. */
function comparable(fields: Record<string, unknown>, ings: readonly Ingredient[] | null): Record<string, unknown> {
	return {
		...fields,
		...(Array.isArray(fields.slots) ? { slots: [...(fields.slots as string[])].sort() } : {}),
		...(ings ? { ingredients: ingredientsInOrder(ings) } : {}),
	};
}

/**
 * Was a part of the recipe she is saving changed while she had the form open?
 * (changed.ts) The form sends only what she changed, with `_was`: what each of
 * those held when it opened. Throws Moved, before anything is written, if the
 * recipe holds something else now and not what she wants.
 *
 * A `_was` that can't be built (it names an ingredient the pantry no longer
 * has, say) is not checked. A save without one is applied as before, so Jay's
 * recipe tool is not affected.
 */
function recipeMoved(k: Kitchen, current: Recipe, input: Record<string, unknown>, saving: RecipeBuild) {
	const was = wasOf(input);
	if (!was) return;
	let started: RecipeBuild;
	try {
		started = buildRecipe(k, was, current);
	} catch {
		return;
	}
	const held = comparable(
		{ name: current.name, spoons: current.spoons, minutes: current.minutes, slots: current.slots, work_lunch: current.work_lunch, steps: current.steps ?? null, notes: current.notes ?? "", archived: current.archived },
		current.ingredients,
	);
	const moved = clashes(held, comparable(started.fields, started.ings), comparable(saving.fields, saving.ings));
	if (moved.length) throw new Moved(moved);
}

export type ItemInput = {
	name: string;
	tracking: Tracking;
	is_staple?: boolean;
	is_basic?: boolean;
	auto_list?: boolean;
	reorder_at?: number | null;
	unit_label?: string | null;
	/** What's in to start with: a quantity, or a state for in / low / out items. */
	start?: StockStart | null;
	source?: Source;
};

export type StockStart = { set: number } | { state: StockState };

const given = (v: unknown) => v !== undefined && v !== null && v !== "";

/**
 * What's in now, from `quantity` (numbers) or `state` (in / low / out), for
 * an item tracked as `tracking`. Null when neither was passed; a refusal when
 * the wrong one was.
 */
export function stockStart(tracking: Tracking, input: Record<string, unknown>): StockStart | null {
	if (tracking === "state") {
		if (!given(input.state)) {
			if (given(input.quantity)) throw new Error("An in / low / out item takes state (in, low or out), not quantity.");
			return null;
		}
		const st = pick(input.state, STATES);
		if (!st) throw new Error("state is in, low or out.");
		return { state: st };
	}
	if (!given(input.quantity)) {
		if (given(input.state)) throw new Error(`A ${tracking} item takes quantity (a number), not state.`);
		return null;
	}
	const n = Number(input.quantity);
	if (!Number.isFinite(n) || n < 0) throw new Error("quantity is a number, 0 or more.");
	return { set: n };
}

/**
 * A new pantry item. With a starting amount it's set at once (with its stock
 * event); without one it's "not counted yet" — out on paper, but never
 * auto-listed until someone says what's in.
 */
export async function createItem(supabase: SupabaseClient, k: Kitchen, input: ItemInput): Promise<Item> {
	const name = input.name.trim();
	if (!name) throw new Error("A pantry item needs a name.");
	const gone = k.archived.find((i) => i.name.toLowerCase() === name.toLowerCase());
	if (gone) throw new Error(`${gone.name} was taken out of the pantry — put it back (archived: false) rather than making it again.`);
	const state = input.tracking === "state";
	const { data, error } = await supabase
		.from("kitchen_items")
		.insert({
			name,
			tracking: input.tracking,
			quantity: state ? null : 0,
			state: state ? "out" : null,
			is_staple: input.is_staple ?? false,
			is_basic: input.is_basic ?? false,
			auto_list: input.auto_list ?? true,
			reorder_at: state ? null : (input.reorder_at ?? null),
			unit_label: input.unit_label ?? null,
			stock_set: false,
		})
		.select(ITEM_COLS)
		.single();
	if (error) fail("add that to the pantry", error.code === "23505" ? { message: `the pantry already has ${name}` } : error);
	let item = normItem(data as Record<string, unknown>);
	if (input.start) item = await applyStock(supabase, item.id, input.start, "manual", input.source ?? "app");
	k.items.push(item);
	k.itemById.set(item.id, item);
	return item;
}

/**
 * Edit an item's settings — and, on request, what's in (quantity or state,
 * through applyStock so it leaves its event), how it's tracked, and whether
 * it's in the pantry at all.
 *
 * tracking: servings ↔ count keeps the number. To in / low / out, the state
 * is the one passed, or else what the number said (in, low or out); recipe
 * amounts for it are cleared (state items have none) and reorder_at goes.
 * From in / low / out to a number, the quantity is the one passed — without
 * one it's 0 and "not counted yet", so it can't auto-list on a guess.
 *
 * archived: true takes it out of the pantry (refused while a live recipe
 * uses it); false puts it back.
 */
/**
 * The Kitchen settings name two things by item name (the quick button's item,
 * the weekend breakfast list), so a rename carries over to them rather than
 * quietly breaking the button.
 */
async function followRename(supabase: SupabaseClient, k: Kitchen, from: string, to: string) {
	const was = from.toLowerCase();
	const pepsi = k.settings.pepsi_item.toLowerCase() === was;
	const breakfast = k.settings.breakfast_items.some((n) => n.toLowerCase() === was);
	if (!pepsi && !breakfast) return;
	const settings: KitchenSettings = {
		...k.settings,
		pepsi_item: pepsi ? to : k.settings.pepsi_item,
		breakfast_items: k.settings.breakfast_items.map((n) => (n.toLowerCase() === was ? to : n)),
	};
	const { error } = await supabase.from("preferences").update({ value: settings, updated_at: new Date().toISOString() }).eq("key", "kitchen.settings");
	if (error) fail("carry the new name into the Kitchen settings", error);
	k.settings = settings;
}

export async function updateItem(
	supabase: SupabaseClient,
	k: Kitchen,
	item: Item,
	input: Record<string, unknown>,
	source: Source = "app",
): Promise<Item> {
	const patch: Record<string, unknown> = {};
	const wasArchived = k.archived.some((i) => i.id === item.id);
	if (input.item_name !== undefined) {
		const n = String(input.item_name).trim();
		if (!n) throw new Error("item_name can't be empty.");
		const clash = [...k.items, ...k.archived].find((i) => i.id !== item.id && i.name.toLowerCase() === n.toLowerCase());
		if (clash) throw new Error(`There's already an item called ${clash.name}${k.archived.includes(clash) ? " (taken out of the pantry — put it back from Removed)" : ""}.`);
		if (n !== item.name) patch.name = n;
	}
	for (const key of ["is_staple", "is_basic", "auto_list"] as const) {
		if (input[key] !== undefined) patch[key] = input[key] === true || input[key] === "true";
	}

	let tracking = item.tracking;
	if (input.tracking !== undefined && input.tracking !== null && input.tracking !== "") {
		const t = pick(input.tracking, TRACKINGS);
		if (!t) throw new Error("tracking is servings, count or state (in / low / out).");
		tracking = t;
	}
	const retrack = tracking !== item.tracking;
	const start = stockStart(tracking, input);
	if (retrack) {
		patch.tracking = tracking;
		if (tracking === "state") {
			patch.quantity = null;
			patch.state = levelOf(item);
			patch.reorder_at = null;
		} else if (item.tracking === "state") {
			patch.state = null;
			patch.quantity = 0;
			patch.stock_set = false;
		}
	}

	if (input.reorder_at !== undefined) {
		if (tracking === "state") throw new Error(`${item.name} is tracked in / low / out — it has no reorder number.`);
		const v = input.reorder_at;
		if (v === null || v === "") patch.reorder_at = null;
		else {
			const n = Number(v);
			if (!Number.isFinite(n) || n < 0) throw new Error("reorder_at is a number, 0 or more.");
			patch.reorder_at = n;
		}
	}
	if (input.unit_label !== undefined) patch.unit_label = String(input.unit_label ?? "").trim() || null;

	if (input.archived !== undefined) {
		const archive = input.archived === true || input.archived === "true";
		if (archive && !wasArchived) {
			const users = k.recipes.filter((r) => !r.archived && r.ingredients.some((i) => i.item_id === item.id));
			if (users.length) {
				throw new Error(
					`${item.name} is in ${users.map((r) => r.name).join(", ")} — take it out of ${users.length > 1 ? "those recipes" : "that recipe"} first.`,
				);
			}
			patch.archived_at = new Date().toISOString();
		} else if (!archive && wasArchived) patch.archived_at = null;
	}

	let held = item;
	if (Object.keys(patch).length) {
		const { data, error } = await supabase
			.from("kitchen_items")
			.update({ ...patch, updated_at: new Date().toISOString() })
			.eq("id", item.id)
			.select(ITEM_COLS)
			.single();
		if (error) fail("change that pantry item", error.code === "23505" ? { message: "another item already has that name" } : error);
		held = normItem(data as Record<string, unknown>);
		if (retrack && tracking === "state") {
			const amounts = await supabase.from("kitchen_recipe_ingredients").update({ amount: null }).eq("item_id", item.id);
			if (amounts.error) fail("clear the recipe amounts", amounts.error);
			for (const r of k.recipes) for (const i of r.ingredients) if (i.item_id === item.id) i.amount = null;
		}
		if ("archived_at" in patch) {
			const from = patch.archived_at ? k.items : k.archived;
			const to = patch.archived_at ? k.archived : k.items;
			const at = from.findIndex((i) => i.id === item.id);
			if (at >= 0) from.splice(at, 1);
			to.push(item);
		}
	}
	if (start) held = await applyStock(supabase, item.id, start, "manual", source);
	if (patch.name) await followRename(supabase, k, item.name, held.name);
	Object.assign(item, held);
	k.itemById.set(item.id, item);
	return item;
}

const cleanAliases = (v: unknown): string[] | null => {
	const raw = typeof v === "string" ? v.split(",") : Array.isArray(v) ? v : null;
	if (!raw) return null;
	const out: string[] = [];
	for (const a of raw) {
		if (typeof a !== "string") return null;
		const t = a.trim().slice(0, 80);
		if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
	}
	return out;
};

/**
 * Create or edit a product (a specific pack of an item), creating the item
 * too if the pantry doesn't know it (tracking then required; quantity or
 * state starts it off). Also carries the item's own settings (staple, basic,
 * reorder_at, auto_list, unit, tracking, what's in, archived) — so "mark salt
 * as a basic" is one call. Without a product name it edits only the item.
 */
export async function saveProduct(supabase: SupabaseClient, k: Kitchen, input: Record<string, unknown>, source: Source = "app") {
	let product: Product | null = null;
	if (input.id) {
		product = k.products.find((p) => p.id === input.id) ?? null;
		if (!product) throw new Error("No product has that id.");
	}
	let item: Item | null = product ? (k.itemById.get(product.item_id) ?? null) : null;
	let createdItem = false;
	if (!item) {
		const ref = String(input.item ?? "").trim();
		if (!ref) throw new Error("Which item is this a pack of? Pass item.");
		try {
			// Putting an item back is the one edit that reaches past the pantry.
			item = findItem(k, ref, input.archived === false || input.archived === "false");
		} catch (e) {
			const tracking = pick(input.tracking, TRACKINGS);
			if (!tracking || isKitchenId(ref)) {
				throw new Error(`${(e as Error).message} To make it, pass tracking (servings, count or state).`);
			}
			item = await createItem(supabase, k, {
				name: ref,
				tracking,
				is_staple: input.is_staple === true,
				is_basic: input.is_basic === true,
				auto_list: input.auto_list !== false,
				reorder_at: input.reorder_at === undefined || input.reorder_at === null ? null : Number(input.reorder_at),
				unit_label: typeof input.unit_label === "string" ? input.unit_label : null,
				start: stockStart(tracking, input),
				source,
			});
			createdItem = true;
		}
	}
	const was = { tracking: item.tracking };
	if (!createdItem) item = await updateItem(supabase, k, item, input, source);
	const retracked = was.tracking !== item.tracking ? { from: was.tracking, to: item.tracking } : null;

	const name = input.name !== undefined ? String(input.name).trim() : product?.name;
	if (!name) return { item, product: null, created_item: createdItem, retracked };

	const fields: Record<string, unknown> = { name, item_id: item.id };
	if (input.servings_per_pack !== undefined) {
		const n = positive(input.servings_per_pack);
		if (n === null) throw new Error("servings_per_pack is a positive number.");
		fields.servings_per_pack = n;
	}
	if (input.receipt_aliases !== undefined) {
		const a = cleanAliases(input.receipt_aliases);
		if (!a) throw new Error("receipt_aliases is a list of receipt spellings.");
		fields.receipt_aliases = a;
	}
	if (input.add_aliases !== undefined) {
		const a = cleanAliases(input.add_aliases);
		if (!a) throw new Error("add_aliases is a list of receipt spellings.");
		const base = (fields.receipt_aliases as string[] | undefined) ?? product?.receipt_aliases ?? [];
		fields.receipt_aliases = cleanAliases([...base, ...a]);
	}
	const existing = product ?? k.products.find((p) => p.item_id === item!.id && p.name.toLowerCase() === name.toLowerCase()) ?? null;
	const cols = "id, item_id, name, servings_per_pack, receipt_aliases";
	const res = existing
		? await supabase.from("kitchen_products").update({ ...fields, updated_at: new Date().toISOString() }).eq("id", existing.id).select(cols).single()
		: await supabase.from("kitchen_products").insert(fields).select(cols).single();
	if (res.error) fail("save the product", res.error);
	const held = res.data as Product;
	held.servings_per_pack = Number(held.servings_per_pack);
	return { item, product: held, created_item: createdItem, retracked };
}

// ── Writes: receipts and the stock verbs ────────────────────────────────────

export type ReceiptLine = { text: string; packs?: number | string | null; qty?: number | string | null };

/**
 * A receipt, line by line. A matched product adds packs × servings per pack
 * (a big tin of sweetcorn adds 4); a matched item adds qty (default 1); a
 * state item goes back to "in". Anything unmatched comes back for Jay to
 * resolve with kitchen_product_save — nothing is guessed.
 *
 * `key` is the receipt's printed date and number (receiptKey). With it the
 * receipt is known again however its lines were read; without it, only by the
 * same list of lines inside a day.
 */
export async function applyReceipt(supabase: SupabaseClient, k: Kitchen, lines: ReceiptLine[], source: Source, ref: string | null, again = false, key: string | null = null) {
	const added: { line: string; item: string; product: string | null; added: number | string; now: number | string | null }[] = [];
	const unmatched: string[] = [];
	const receiptRef = ref ?? `receipt ${new Date().toISOString().slice(0, 16)}`;
	// Work out every line first. Nothing is written until all of them are known.
	type Change = { key: string; item_id: string; delta?: number; state?: "in" };
	const recognised: { line: string; item: Item; product: string | null; change: Change }[] = [];
	for (const line of lines) {
		const text = String(line?.text ?? "").trim();
		if (!text) continue;
		const m = matchReceiptLine(text, k.products, k.items);
		if (m.kind === "none") {
			unmatched.push(text);
			continue;
		}
		const item = m.item;
		const product = m.kind === "product" ? m.product.name : null;
		const key = receiptLineKey(line);
		if (item.tracking === "state") {
			recognised.push({ line: text, item, product, change: { key, item_id: item.id, state: "in" } });
			continue;
		}
		const packs = Number(line.packs ?? (m.kind === "product" ? (line.qty ?? 1) : 1));
		const qty = Number(line.qty ?? 1);
		const delta = m.kind === "product" ? (Number.isFinite(packs) && packs > 0 ? packs : 1) * m.product.servings_per_pack : Number.isFinite(qty) && qty > 0 ? qty : 1;
		recognised.push({ line: text, item, product, change: { key, item_id: item.id, delta } });
	}
	if (!recognised.length && !unmatched.length) return { added, unmatched };

	// One database function, so one transaction (kitchen_receipt_apply). It
	// also remembers the receipt, every line on it and which of them it has
	// added: the same receipt adds only the lines it hasn't yet. So a re-run
	// can't add anything twice, and a re-run after a line has been recognised
	// adds just that line (audit 4.5, Wave 4). A line it finds worded another
	// way than the first time is held back and named, not added.
	const { data, error } = await supabase.rpc("kitchen_receipt_apply", {
		p_fingerprint: await receiptFingerprint(lines),
		p_ref: receiptRef,
		p_source: source,
		p_lines: lines.map((l) => ({ key: receiptLineKey(l), text: String(l?.text ?? "").trim(), packs: l?.packs ?? null, qty: l?.qty ?? null })).filter((l) => l.text),
		p_changes: recognised.map((r) => r.change),
		p_again: again,
		p_receipt_key: key,
	});
	if (error) {
		if (/deleted before it could be added/.test(error.message)) throw new Error("A pantry item on this receipt was deleted before it could be added — nothing was added.");
		fail("add the receipt", error);
	}
	const out = data as { again_of: string | null; results: { item?: Record<string, unknown>; skipped?: boolean; reworded?: boolean }[] };
	const already: string[] = [];
	const reworded: { line: string; item: string }[] = [];
	recognised.forEach((r, i) => {
		const result = out.results[i];
		if (!result?.item) {
			if (result?.reworded) reworded.push({ line: r.line, item: r.item.name });
			else already.push(r.line);
			return;
		}
		const held = normItem(result.item);
		Object.assign(r.item, held);
		added.push({ line: r.line, item: r.item.name, product: r.product, added: r.change.state ? "in" : r.change.delta!, now: r.change.state ? "in" : held.quantity });
	});
	return {
		added,
		unmatched,
		...(already.length ? { already_added: already } : {}),
		...(reworded.length ? { looks_already_added: reworded } : {}),
		...(already.length || reworded.length ? { first_added_at: out.again_of } : {}),
	};
}

/**
 * The receipt's own name: its printed date and number, "2026-12-12 9143".
 * Only the number's digits count ("TRANS 09793" and "9793" are one receipt).
 * Null when either wasn't read. A date that isn't one is refused rather than
 * ignored, so a slip can't quietly turn the check off.
 */
export function receiptKey(date: unknown, number: unknown): string | null {
	const on = String(date ?? "").trim();
	if (on && !validDate(on)) throw new Error("receipt_date is the date printed on the receipt, as YYYY-MM-DD.");
	const digits = String(number ?? "").replace(/\D/g, "").replace(/^0+/, "");
	return on && digits ? `${on} ${digits}` : null;
}

/** A receipt line in one form: its words in lower case with single spaces, and its amounts. */
export function receiptLineKey(line: ReceiptLine): string {
	const text = String(line?.text ?? "").trim().toLowerCase().replace(/\s+/g, " ");
	const amount = (v: unknown) => (v === null || v === undefined || v === "" ? "" : String(Number(v)));
	return `${text}|${amount(line?.packs)}|${amount(line?.qty)}`;
}

/**
 * A whole receipt as one short string. Every line counts, recognised or not,
 * and the order doesn't: the same receipt read again gives the same string,
 * and a different shop that happens to share a line gives a different one.
 */
export async function receiptFingerprint(lines: ReceiptLine[]): Promise<string> {
	const keys = lines.map(receiptLineKey).filter((k) => !k.startsWith("|")).sort();
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(keys.join("\n")));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export const STOCK_MODES = ["receipt", "set", "adjust", "state"] as const;
export type StockMode = (typeof STOCK_MODES)[number];

export function stockOut(i: Item) {
	return {
		item: i.name,
		tracking: i.tracking,
		...(i.tracking === "state" ? { state: i.state } : { quantity: i.quantity, unit: i.unit_label ?? i.tracking }),
		level: levelOf(i),
	};
}

export { holdsEarmark, levelOf, STATES };
