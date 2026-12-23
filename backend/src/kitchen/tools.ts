/**
 * The Kitchen's ten tools, one set for both of Jay's bodies (the
 * task-tools.ts pattern): VOSJay reaches them through the registry (tools.ts,
 * the "kitchen" capability), ChatJay through the /mcp door (mcp-server.ts).
 *
 * One job per tool. Every write returns the state AS HELD after the write,
 * read back from the tables (the 30 Sept lesson) — plus what the shopping
 * list did about it, and whether Home Assistant answered. When something
 * fails the tool throws plainly and each door nets that into an honest
 * is_error: Jay says what failed rather than claiming success.
 *
 * House facts the descriptions carry, because the companion's suggestions
 * must respect them, are the house's own: its rooms.ts fills {+kitchen_facts}
 * (and {+kitchen_quick}, about the item the quick button counts down).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
	LOG_SLOTS,
	PLAN_SLOTS,
	RECIPE_SLOTS,
	SPOONS_MAX,
	SPOONS_MIN,
	STATES,
	TIME_STEPS,
	daysBetween,
	levelOf,
	type RecipeSlot,
	type Source,
	type StockReason,
	type StockState,
} from "./rules";
import {
	PLAN_ACTIONS,
	STOCK_MODES,
	applyReceipt,
	applyStock,
	carryOvers,
	dayLog,
	findItem,
	findRecipe,
	itemViews,
	kitchenChanged,
	kitchenOnce,
	loadKitchen,
	logMeal,
	nextMeal,
	planAction,
	readList,
	receiptKey,
	recipeDetail,
	recipeViews,
	saveProduct,
	saveRecipe,
	stillToEat,
	stockOut,
	suggestFor,
	undoLog,
	wanted,
	weekGrid,
	type Kitchen,
	type PortionInput,
	type ReceiptLine,
} from "./store";
import { LIST_AT_ONCE } from "../this-house";
import { addAll, shoppingListOf, syncList, type SyncResult } from "./shopping";
import { NO_HOME_ASSISTANT } from "../../../shared/kitchen-list";
import { mondayOf } from "./rules";
import { filled } from "../room-code";
import { roomsHere } from "../rooms-here";
import { named } from "../house-place";

export type Door = "vosjay" | "chatjay";

export type KitchenTool = {
	name: string;
	blurb: string;
	keywords: string[];
	description: string;
	input_schema: Record<string, unknown>;
	run: (env: Env, supabase: SupabaseClient, input: Record<string, unknown>, door: Door) => Promise<string>;
};

/** One pantry item and an amount, as Jay passes it (log items and plan extras). */
const PORTION_SCHEMA = {
	type: "object",
	properties: {
		item: { type: "string", description: "The pantry item's name or id." },
		qty: { type: "number", description: "In the item's own units (servings, or a count). Default 1. Halves are fine: 0.5 is half a bag." },
		packs: { type: "number", description: "Instead of qty: how many packs (a bag of Smith's is 2 servings). 0.5 is half a pack." },
		product: { type: "string", description: "Which pack, only if the item comes in more than one size." },
	},
	required: ["item"],
};

/** The companion's list of items → the store's, refusing the one the quick button keeps count of. */
function portionsIn(k: Kitchen, v: unknown, what: string): PortionInput[] | null {
	if (v === undefined || v === null) return null;
	if (!Array.isArray(v)) throw new Error(`${what} is a list of { item, qty?, packs?, product? }.`);
	const pepsi = k.settings.pepsi_item.toLowerCase();
	return v.map((x) => {
		const o = (x ?? {}) as Record<string, unknown>;
		const ref = text(o.item);
		const hit = k.items.find((i) => i.id === ref || i.name.toLowerCase() === ref.toLowerCase());
		if (hit && hit.name.toLowerCase() === pepsi) throw new Error(filled(roomsHere(), `Leave ${hit.name} out — {+kitchen_quick_button|it's kept up to date with its own button}.`));
		return { item: ref, qty: o.qty as number | null, packs: o.packs as number | null, product: text(o.product) || null };
	});
}

/** search_tools finds the Kitchen by these. */
export const KITCHEN_KEYWORDS = [
	"kitchen", "food", "meal", "meals", "lunch", "dinner", "breakfast", "eat", "ate", "eaten", "hungry",
	"recipe", "recipes", "pantry", "stock", "shopping", "groceries", "pepsi", "cook", "snack",
];

/** The house's own facts about its kitchen (rooms.ts fills it; a house with none says nothing). */
const HOUSE = "{+kitchen_facts}";

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** After a write: the HA list brought into line. Never throws — a failure is reported. */
async function settleList(env: Env, supabase: SupabaseClient, _k: Kitchen) {
	try {
		const fresh = await loadKitchen(supabase);
		const r = await syncList(supabase, wanted(fresh), await shoppingListOf(env, fresh.settings.ha_list));
		return {
			...(r.added.length ? { added: r.added } : {}),
			...(r.removed.length ? { removed: r.removed } : {}),
			// A house without Home Assistant has nothing to keep in step.
			...(r.ha_error === NO_HOME_ASSISTANT ? {} : { home_assistant: r.ha_ok ? "in step" : `NOT updated — ${r.ha_error}` }),
		};
	} catch (e) {
		return { home_assistant: `NOT updated — ${(e as Error).message}` };
	}
}

function planLines(k: Kitchen, monday: string) {
	const grid = weekGrid(k, monday);
	return grid.days.map((d) => {
		const cell = (c: (typeof d)["lunch"]) =>
			c.eaten.length
				? `eaten: ${c.eaten.map((e) => (e.note ? `${e.name} (${e.note})` : e.name)).join(", ")}`
				: c.plan
					? `${c.plan.name}${c.plan.extras.length ? ` + ${c.plan.extras.map((x) => x.words).join(" + ")}` : ""} [plan_id ${c.plan.id}]`
					: "open";
		return { date: d.date, day: d.day, lunch: cell(d.lunch), dinner: cell(d.dinner) };
	});
}

const pickSlot = (v: unknown, allowed: readonly string[]): string => {
	const s = text(v).toLowerCase();
	if (!allowed.includes(s)) throw new Error(`slot is one of: ${allowed.join(", ")}.`);
	return s;
};

const TOOLS: KitchenTool[] = [
	// ── Reading ──────────────────────────────────────────────────────────────
	{
		name: "kitchen_today",
		blurb: "{user}'s Kitchen today — the next meal (planned, or three ideas), this week's plan, still to eat, the shopping list count.",
		keywords: [...KITCHEN_KEYWORDS, "today", "tonight", "next", "plan", "week", "what's for"],
		description:
			"The Kitchen right now: the next meal (lunch until about half two, then dinner) — the planned one with whether everything's in, or three ideas from what's actually available — today's and this week's plan (with plan_ids, and each meal's extras), meals still to eat this week (deferred, still holding their ingredients), lapsed ones waiting on 'carry over?', what's been eaten today (with log_ids, for undo), and how many things are on the shopping list. Start here for 'what's for dinner?'." +
			HOUSE,
		input_schema: { type: "object", properties: {} },
		run: async (_env, supabase) => {
			const k = await kitchenOnce(supabase);
			const next = nextMeal(k);
			const list = await readList(supabase);
			return JSON.stringify({
				today: k.clock.today,
				next_meal: {
					when: next.when,
					date: next.date,
					slot: next.slot,
					...(next.planned
						? { planned: next.planned }
						: { planned: null, ideas: next.suggestions.map(ideaLine) }),
				},
				this_week: planLines(k, mondayOf(k.clock.today)).filter((d) => d.date >= k.clock.today),
				still_to_eat: stillToEat(k).map(({ extras, ...m }) => ({ ...m, ...(extras.length ? { extras: extras.map((x) => x.words) } : {}) })),
				carry_over: carryOvers(k).map(({ extras, ...m }) => ({ ...m, ...(extras.length ? { extras: extras.map((x) => x.words) } : {}) })),
				eaten_today: dayLog(k),
				shopping_list: list.filter((l) => !l.done).length,
			});
		},
	},
	{
		name: "kitchen_suggest",
		blurb: "Three meal ideas for {user} from what's in — only stock that isn't set aside for a planned meal.",
		keywords: [...KITCHEN_KEYWORDS, "suggest", "idea", "ideas", "fancy", "what can", "make"],
		description:
			"Three ideas for a slot from AVAILABLE stock (never eating into a planned meal): recipes for that slot that can be made now, leaning toward favourites, skipping what {they}'s had in the last couple of days, and now and then one {they} hasn't had in ages. Each comes with its spoons (the energy it takes, 1 = barely any, 5 = a lot), its rough time start to finish, when {they} last had it, and why it's here. max_spoons keeps to recipes needing at most that many spoons (a low-spoons evening: 1 or 2); max_minutes keeps to ones that take at most about that long. Use either, both or neither; exclude takes recipe ids already offered ('show me different ones'). Breakfast is a weekend scrounge more than a recipe — kitchen_today says what's up for grabs." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				slot: { type: "string", enum: RECIPE_SLOTS },
				max_spoons: { type: "integer", minimum: SPOONS_MIN, maximum: SPOONS_MAX, description: "At most this many spoons of energy." },
				max_minutes: { type: "number", description: "At most about this long, start to finish, in minutes." },
				exclude: { type: "array", items: { type: "string" }, description: "Recipe ids to leave out." },
			},
			required: ["slot"],
		},
		run: async (_env, supabase, input) => {
			const slot = pickSlot(input.slot, RECIPE_SLOTS) as RecipeSlot;
			const spoons = Number(input.max_spoons);
			const minutes = Number(input.max_minutes);
			const filter = {
				max_spoons: Number.isFinite(spoons) && spoons >= SPOONS_MIN ? Math.floor(spoons) : null,
				max_minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : null,
			};
			const exclude = Array.isArray(input.exclude) ? input.exclude.map(String) : [];
			const k = await kitchenOnce(supabase);
			const ideas = suggestFor(k, slot, filter, exclude);
			return JSON.stringify({
				slot,
				...(filter.max_spoons || filter.max_minutes ? { filter } : {}),
				ideas: ideas.map(ideaLine),
				...(ideas.length
					? {}
					: { note: filter.max_spoons || filter.max_minutes ? "Nothing that fits those spoons / that time can be made from what's available for that slot." : "Nothing in the library can be made from what's available for that slot." }),
			});
		},
	},
	{
		name: "kitchen_pantry",
		blurb: "{user}'s pantry — what's in, what's running low, what's set aside for planned meals, packs per item.",
		keywords: [...KITCHEN_KEYWORDS, "inventory", "low", "running", "left", "have", "set aside", "earmarked", "cupboard", "fridge"],
		description:
			"The pantry. view: low (running low or out — staples, basics, and anything a planned meal is short of), all (everything), or item (one item in full: its products and pack sizes, quantity, what's set aside and for which meal, what's available). Stock is pooled per item (two little tins and a big tin of sweetcorn = 6 servings). Numbers are servings or counts and they drift — that's fine. not_counted_yet means nobody has said how much is in since it was made (it never lists as running low until someone does, but a planned meal that needs it lists it For the plan). view all also names the items taken out of the pantry (removed).",
		input_schema: {
			type: "object",
			properties: {
				view: { type: "string", enum: ["low", "all", "item"], description: "Default low." },
				item: { type: "string", description: "For view item: the item's name or id." },
			},
		},
		run: async (_env, supabase, input) => {
			const k = await kitchenOnce(supabase);
			const views = itemViews(k);
			const line = (v: (typeof views)[number]) => ({
				item: v.name,
				tracking: v.tracking,
				...(v.tracking === "state"
					? { state: v.state }
					: { quantity: v.quantity, available: v.available, ...(v.earmarked ? { set_aside: v.earmark_uses } : {}), unit: v.unit_label ?? v.tracking }),
				level: v.level,
				...(v.is_staple ? { staple: true } : {}),
				...(v.is_basic ? { basic: true } : {}),
				...(v.reorder_at !== null ? { reorder_at: v.reorder_at } : {}),
				...(v.auto_list ? {} : { never_auto_listed: true }),
				...(v.stock_set ? {} : { not_counted_yet: true }),
			});
			const view = text(input.view).toLowerCase() || (input.item ? "item" : "low");
			if (view === "item") {
				const item = findItem(k, text(input.item));
				const v = views.find((x) => x.id === item.id)!;
				return JSON.stringify({
					...line(v),
					id: v.id,
					products: v.products.map((p) => ({ id: p.id, name: p.name, servings_per_pack: p.servings_per_pack, receipt_aliases: p.receipt_aliases })),
				});
			}
			const removed = k.archived.map((i) => i.name);
			const short = new Set(wanted(k).map((w) => w.item_id));
			const rows = view === "all" ? views : views.filter((v) => short.has(v.id) || (v.stock_set && (v.is_staple || v.is_basic) && v.level !== "in"));
			return JSON.stringify({ view, count: rows.length, items: rows.map(line), ...(view === "all" && removed.length ? { removed } : {}) });
		},
	},
	{
		name: "kitchen_recipes",
		blurb: "{user}'s recipe library — search or filter it, or read one recipe in full.",
		keywords: [...KITCHEN_KEYWORDS, "library", "steps", "how", "work lunch", "ages", "favourite"],
		description:
			"The recipe library ('recipe' is loose: an ingredient set to check against the pantry). Pass recipe (name or id) for one in full — ingredients with what's left of each, steps, notes, last eaten, times this month, recent history. Otherwise list, optionally with query (name search) and filter: all, can_make (everything's available now), work_lunch (packs the night before), ages (not had in ages). Each shows spoons, rough time, slots, last eaten, times this month, and can make now or what's missing." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				recipe: { type: "string", description: "One recipe's name or id, for the full thing." },
				query: { type: "string" },
				filter: { type: "string", enum: ["all", "can_make", "work_lunch", "ages"] },
				include_archived: { type: "boolean" },
			},
		},
		run: async (_env, supabase, input) => {
			const k = await kitchenOnce(supabase);
			if (text(input.recipe)) {
				const r = findRecipe(k, text(input.recipe), true);
				return JSON.stringify(recipeDetail(k, r));
			}
			const q = text(input.query).toLowerCase();
			const filter = text(input.filter).toLowerCase() || "all";
			const rows = recipeViews(k, input.include_archived === true)
				.filter((r) => !q || r.name.toLowerCase().includes(q))
				.filter((r) =>
					filter === "can_make" ? r.can_make
					: filter === "work_lunch" ? r.work_lunch
					: filter === "ages" ? !r.last_eaten || daysBetween(r.last_eaten, k.clock.today) >= k.settings.ages_days
					: true,
				);
			return JSON.stringify({
				filter,
				count: rows.length,
				recipes: rows.map((r) => ({
					id: r.id,
					name: r.name,
					spoons: r.spoons,
					time: r.time_words,
					slots: r.slots,
					...(r.work_lunch ? { work_lunch: true } : {}),
					last_eaten: r.last_eaten ? `${r.last_eaten} (${r.last_words})` : "never",
					times_this_month: r.times_this_month,
					can_make_now: r.can_make,
					...(r.missing.length ? { missing: r.missing } : {}),
					...(r.planned ? { planned: r.planned } : {}),
					...(r.archived ? { archived: true } : {}),
				})),
			});
		},
	},

	// ── Doing ────────────────────────────────────────────────────────────────
	{
		name: "kitchen_log",
		blurb: "Log what {user} ate — a recipe, pantry items (servings or packs) and/or a note, in one entry; or undo an entry.",
		keywords: [...KITCHEN_KEYWORDS, "log", "had", "had it", "just ate", "record", "undo", "i ate", "bag", "packet"],
		description:
			"Log something {user} ate, as ONE entry: slot (breakfast, lunch, dinner, snack — ask {them} if {they} hasn't said; never guess it from the time), date (default today, {place}), and any mix of: recipe (name or id; its ingredients come out of stock, sprinkles like the cheese on chilli never do), items (pantry items eaten straight from the pantry: [{item, qty?} or {item, packs?}] — qty is servings or a count, default 1; packs uses the item's pack size, so 'two bags of Smith's' is packs: 2; product names the pack only if there's more than one size), and other_note (eating out, or anything off-library — touches no stock). At least one. In / low / out items (milk, butter) can be logged but are never counted down: the result lists them under state_items so you can ask {them} whether it's low or out now (then kitchen_stock state). If the recipe was planned for that day or waiting in still-to-eat, that plan entry is marked eaten automatically (or pass plan_id) — and if you leave items out, that meal's planned extras are logged as eaten with it; pass items (even []) to say what {they} actually had instead.{+kitchen_quick} action undo + log_id reverses one entry completely — stock back, the plan entry back to how it was, the list re-worked (kitchen_today lists today's log_ids). The result is the log row, each touched item as now held, and what the shopping list did — tell {them} THAT.",
		input_schema: {
			type: "object",
			properties: {
				action: { type: "string", enum: ["log", "undo"], description: "Default log." },
				slot: { type: "string", enum: LOG_SLOTS },
				date: { type: "string", description: "YYYY-MM-DD, {place}. Default today." },
				recipe: { type: "string", description: "The recipe's name or id." },
				items: { type: "array", items: PORTION_SCHEMA, description: "Pantry items eaten, with amounts." },
				other_note: { type: "string", description: "For anything not in the library or the pantry." },
				plan_id: { type: "string" },
				log_id: { type: "string", description: "For undo: the entry to reverse." },
			},
		},
		run: async (env, supabase, input, door) => {
			const k = await loadKitchen(supabase);
			const action = text(input.action).toLowerCase() || "log";
			if (action === "undo") {
				const r = await undoLog(supabase, k, text(input.log_id), door as Source);
				return JSON.stringify({ action: "undone", ...r, shopping_list: await settleList(env, supabase, k) });
			}
			if (action !== "log") throw new Error("action is log or undo.");
			const recipe = text(input.recipe) ? findRecipe(k, text(input.recipe), true) : null;
			const r = await logMeal(
				supabase,
				k,
				{
					slot: pickSlot(input.slot, LOG_SLOTS) as never,
					date: text(input.date) || null,
					recipe_id: recipe?.id ?? null,
					other_note: text(input.other_note) || null,
					plan_id: text(input.plan_id) || null,
					items: portionsIn(k, input.items, "items") ?? undefined,
				},
				door as Source,
			);
			return JSON.stringify({ action: "logged", ...r, shopping_list: await settleList(env, supabase, k) });
		},
	},
	{
		name: "kitchen_plan",
		blurb: "Change {user}'s meal plan — add a meal to a lunch/dinner slot, swap, skip, defer, clear, or carry one over.",
		keywords: [...KITCHEN_KEYWORDS, "plan", "planned", "swap", "skip", "defer", "later", "carry", "week", "tomorrow", "friday"],
		description:
			"The loose weekly plan (lunch and dinner only — breakfast is never planned). action: add (date + slot + recipe, and optional extras; its ingredients are set aside at once), swap (plan_id with with_plan_id to exchange two planned meals — each meal's extras go with it — or plan_id + recipe to replace the recipe: the old one's ingredients release, the new one's reserve, and the extras stay on the slot), skip (releases its ingredients and extras at once), defer (the DEFAULT when {they} isn't up to it: off the grid into still-to-eat, still holding its ingredients and extras until the end of the next Friday, then they go back to the pool and it waits as 'carry over?'), clear (a mistake, removed entirely), carry_over (plan_id + date + slot: a deferred or lapsed meal gets a day again, extras and all), let_go (a lapsed meal's carry-over answered no), extras (plan_id + extras: the meal's whole extras list, [] clears it). Extras are pantry items on the side of THAT meal on THAT day (garlic bread with the pasta) — [{item, qty?} or {item, packs?}] — never a new recipe variant; they're set aside exactly like ingredients. kitchen_today shows plan_ids. The result is the plan entry as held and what the shopping list did about it.",
		input_schema: {
			type: "object",
			properties: {
				action: { type: "string", enum: PLAN_ACTIONS },
				plan_id: { type: "string" },
				with_plan_id: { type: "string" },
				date: { type: "string", description: "YYYY-MM-DD, {place}." },
				slot: { type: "string", enum: PLAN_SLOTS },
				recipe: { type: "string", description: "The recipe's name or id." },
				extras: { type: "array", items: PORTION_SCHEMA, description: "add / extras: pantry items on the side of this meal." },
			},
			required: ["action"],
		},
		run: async (env, supabase, input) => {
			const k = await loadKitchen(supabase);
			const recipe = text(input.recipe) ? findRecipe(k, text(input.recipe)) : null;
			const r = await planAction(supabase, k, {
				action: text(input.action).toLowerCase() as never,
				plan_id: text(input.plan_id) || null,
				with_plan_id: text(input.with_plan_id) || null,
				date: text(input.date) || null,
				slot: text(input.slot) || null,
				recipe_id: recipe?.id ?? null,
				extras: portionsIn(k, input.extras, "extras"),
			});
			return JSON.stringify({ ...r, shopping_list: await settleList(env, supabase, k) });
		},
	},
	{
		name: "kitchen_stock",
		blurb: "Update {user}'s pantry stock — read in a receipt, set or adjust a count, or set in/low/out.",
		keywords: [...KITCHEN_KEYWORDS, "receipt", "woolies", "bought", "shop", "photo", "count", "correct", "update", "ran out", "finished"],
		description:
			"Change what's in. mode: receipt (lines: [{text, packs?, qty?}] read off a receipt photo — a line matched to a product adds packs × its servings per pack, a big tin of sweetcorn adds 4; matched to an item adds qty; a state item goes back to in; lines it can't match come back as unmatched for you to resolve with kitchen_product_save, adding the receipt spelling as an alias, then run the receipt again with the same lines, receipt_no and receipt_date: only what's missing is added), set (item + quantity — what's actually there, e.g. from a pantry photo), adjust (item + delta, + or −), state (item + in/low/out). reason: manual, photo or correction (receipt mode is always receipt). Halves (and other fractions) are fine anywhere: set 1.5, adjust −0.5 for half a bag. Quantities clamp at 0 and never block anything. The result is each item as now held, and what the shopping list did.",
		input_schema: {
			type: "object",
			properties: {
				mode: { type: "string", enum: STOCK_MODES },
				lines: {
					type: "array",
					items: {
						type: "object",
						properties: { text: { type: "string" }, packs: { type: "number" }, qty: { type: "number" } },
						required: ["text"],
					},
				},
				item: { type: "string", description: "The item's name or id (set / adjust / state)." },
				quantity: { type: "number" },
				delta: { type: "number" },
				state: { type: "string", enum: STATES },
				reason: { type: "string", enum: ["manual", "photo", "correction"] },
				ref: { type: "string", description: "Optional: which receipt or photo this came from." },
				receipt_no: { type: "string", description: "receipt mode: the receipt or transaction number printed on it (Woolworths: TRANS; Coles: Receipt). Pass it with receipt_date whenever the receipt shows them: they are how the Kitchen knows a receipt it has already added, even if you read a line differently this time." },
				receipt_date: { type: "string", description: "receipt mode: the date printed on the receipt, YYYY-MM-DD." },
				again: { type: "boolean", description: "receipt mode only. A receipt is added once: lines already added are skipped. Set true ONLY when {user} confirms it is a second, separate shop with the same things on it, or to add a line from looks_already_added that you have checked is its own line on the receipt (send only that line)." },
			},
			required: ["mode"],
		},
		run: async (env, supabase, input, door) => {
			const k = await loadKitchen(supabase);
			const mode = text(input.mode).toLowerCase();
			const source = door as Source;
			if (mode === "receipt") {
				if (!Array.isArray(input.lines) || !input.lines.length) throw new Error("receipt mode needs lines: [{ text, packs? }].");
				const key = receiptKey(input.receipt_date, input.receipt_no);
				const r = await applyReceipt(supabase, k, input.lines as ReceiptLine[], source, text(input.ref) || null, input.again === true, key);
				const notes: string[] = [];
				if ("already_added" in r) {
					notes.push(
						named("The lines in already_added went into stock when this receipt was first added, so they were NOT added again. If {user} says this is a second, separate shop with the same things on it, run it again with again: true."),
					);
				}
				if ("looks_already_added" in r) {
					notes.push(
						"This receipt has been added before. The lines in looks_already_added are worded differently from last time, but each is for an item it already added, so they were NOT added again. If one really is its own line on the receipt, send only that line with again: true.",
					);
				}
				// Not after again: true. Running that twice really would add it twice.
				if (!key && input.again !== true) {
					notes.push(
						"No receipt_no and receipt_date, so this receipt can't be recognised if it's ever read differently. If they're printed on it, run the same lines again with both: nothing is added twice.",
					);
				}
				const note = notes.join(" ");
				return JSON.stringify({ action: "receipt_applied", ...r, ...(note ? { note } : {}), shopping_list: await settleList(env, supabase, k) });
			}
			const reasonIn = text(input.reason).toLowerCase() || "manual";
			if (!["manual", "photo", "correction"].includes(reasonIn)) throw new Error("reason is manual, photo or correction.");
			const reason = reasonIn as StockReason;
			const item = findItem(k, text(input.item));
			let held;
			if (mode === "set") {
				const q = Number(input.quantity);
				if (input.quantity === undefined || !Number.isFinite(q)) throw new Error("set needs quantity.");
				held = await applyStock(supabase, item.id, { set: q }, reason, source, text(input.ref) || null);
			} else if (mode === "adjust") {
				const d = Number(input.delta);
				if (input.delta === undefined || !Number.isFinite(d)) throw new Error("adjust needs delta (+ or −).");
				held = await applyStock(supabase, item.id, { delta: d }, reason, source, text(input.ref) || null);
			} else if (mode === "state") {
				const s = text(input.state).toLowerCase();
				if (!(STATES as readonly string[]).includes(s)) throw new Error("state is in, low or out.");
				held = await applyStock(supabase, item.id, { state: s as StockState }, reason, source, text(input.ref) || null);
			} else throw new Error(`mode is one of: ${STOCK_MODES.join(", ")}.`);
			return JSON.stringify({ action: `stock_${mode}`, was: stockOut(item), now: stockOut(held), shopping_list: await settleList(env, supabase, k) });
		},
	},

	// ── Building ─────────────────────────────────────────────────────────────
	{
		name: "kitchen_recipe_save",
		blurb: "Add or edit a recipe in {user}'s Kitchen — spoons, rough time, slots, work lunch, ingredients with amounts, steps.",
		keywords: [...KITCHEN_KEYWORDS, "add", "new", "edit", "save", "ingredient", "archive"],
		description:
			"Create a recipe, or edit one (pass id — its name or id). Fields: name; spoons (1–5, the energy it takes: 1 = barely any, e.g. something to grab or heat; 5 = a lot); minutes (rough time start to finish — it's rounded to ~5, 10, 15, 20, 30, 45 min, 1, 1½, 2, 3 or 4 hr, never to the minute); both are required for a new recipe and are separate things (a slow cooker meal is low spoons but hours); slots (breakfast, lunch, dinner); work_lunch (packs the night before and survives till 12:30 — its own thing, enough on its own; it never implies the lunch slot); steps (markdown, optional — some recipes have none); notes; archived. ingredients REPLACES the whole list: [{item, amount, is_sprinkle}] with amount in the item's own units (servings or a count; leave it out for in/low/out items like butter). is_sprinkle = a garnish (the handful of cheese on chilli): shown, but it never takes stock and never blocks. An item the pantry doesn't know needs tracking (servings, count or state) to be created with it, and starts not counted yet. The result is the recipe as now held, plus not_counted_yet: the ingredients nobody has said how much is in for (new ones always). Ask {them} what's in and set it with kitchen_stock — or, once the recipe is planned, expect them on the shopping list as 'not counted yet'." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				id: { type: "string", description: "To edit: the recipe's name or id." },
				name: { type: "string" },
				spoons: { type: "integer", minimum: SPOONS_MIN, maximum: SPOONS_MAX },
				minutes: { type: "number", description: `Rough time start to finish; rounded to one of ${TIME_STEPS.join(", ")}.` },
				slots: { type: "array", items: { type: "string", enum: RECIPE_SLOTS } },
				work_lunch: { type: "boolean" },
				steps: { type: "string" },
				notes: { type: "string" },
				archived: { type: "boolean" },
				ingredients: {
					type: "array",
					items: {
						type: "object",
						properties: {
							item: { type: "string" },
							amount: { type: "number" },
							is_sprinkle: { type: "boolean" },
							tracking: { type: "string", enum: ["servings", "count", "state"], description: "Only to create a new item." },
						},
						required: ["item"],
					},
				},
			},
		},
		run: async (env, supabase, input) => {
			const k = await loadKitchen(supabase);
			const id = await saveRecipe(supabase, k, input);
			const fresh = await loadKitchen(supabase);
			const r = fresh.recipeById.get(id)!;
			const uncounted = r.ingredients.map((i) => fresh.itemById.get(i.item_id)).filter((i) => i && !i.stock_set).map((i) => i!.name);
			return JSON.stringify({
				action: input.id ? "recipe_updated" : "recipe_created",
				recipe: recipeDetail(fresh, r),
				...(uncounted.length ? { not_counted_yet: uncounted } : {}),
				shopping_list: await settleList(env, supabase, fresh),
			});
		},
	},
	{
		name: "kitchen_product_save",
		blurb: "Add or edit a product (a specific pack — Little tin, Big tin, Carton of 30) and its receipt spellings; makes the pantry item too if new.",
		keywords: [...KITCHEN_KEYWORDS, "product", "pack", "tin", "receipt", "alias", "new item", "staple", "basic", "reorder"],
		description:
			"A product is a specific pack of a pantry item: name ('Big tin'), servings_per_pack (or units per pack for counted items — 'Carton of 30' eggs is 30), receipt_aliases (how it appears on a Woolies receipt; replaces the list) or add_aliases (adds to it). Stock stays pooled per item. Pass item (name or id) to say which item; if the pantry doesn't have it, pass tracking (servings, count, state) and it's created. Pass id to edit an existing product. The item's own settings ride along: is_staple (auto-lists when low), is_basic (never blocks a recipe, still listed when low/out), reorder_at, auto_list (false = never auto-listed), unit_label, item_name (rename) — leave out name to change only the item. What's in: quantity (servings / count items) or state (in / low / out items) — on a new item it's the starting stock (leave both out and it starts not counted yet: never listed as running low until set, only For the plan if a planned meal needs it; never guess 'out'); on an existing one it sets the stock like kitchen_stock. tracking on an existing item changes how it's counted: servings ↔ count keeps the number; to state takes state (or reads it off the number) and clears recipe amounts for it; from state to a number takes quantity (without one it's 0 and not counted yet). archived: true takes an item out of the pantry (made by mistake, no longer bought) — hidden from the pantry, the list and the tools, refused while a live recipe uses it; archived: false puts it back. The result is the item and product as held.",
		input_schema: {
			type: "object",
			properties: {
				id: { type: "string", description: "To edit a product: its id." },
				item: { type: "string", description: "The pantry item's name or id." },
				name: { type: "string", description: "The product, e.g. Big tin." },
				servings_per_pack: { type: "number" },
				receipt_aliases: { type: "array", items: { type: "string" } },
				add_aliases: { type: "array", items: { type: "string" } },
				tracking: { type: "string", enum: ["servings", "count", "state"] },
				is_staple: { type: "boolean" },
				is_basic: { type: "boolean" },
				auto_list: { type: "boolean" },
				reorder_at: { type: "number" },
				unit_label: { type: "string" },
				item_name: { type: "string" },
				quantity: { type: "number", description: "What's in now (servings / count items)." },
				state: { type: "string", enum: STATES, description: "What's in now (in / low / out items)." },
				archived: { type: "boolean", description: "true takes the item out of the pantry; false puts it back." },
			},
		},
		run: async (env, supabase, input, door) => {
			const k = await loadKitchen(supabase);
			const r = await saveProduct(supabase, k, input, door as Source);
			const archived = k.archived.some((i) => i.id === r.item.id);
			const usedBy = r.retracked ? k.recipes.filter((x) => !x.archived && x.ingredients.some((i) => i.item_id === r.item.id)).map((x) => x.name) : [];
			return JSON.stringify({
				action: archived ? "archived" : "saved",
				created_item: r.created_item,
				...(r.retracked ? { retracked: r.retracked } : {}),
				...(r.retracked?.from === "state" && usedBy.length
					? { note: `Recipes using it now just need some, not an amount: ${usedBy.join(", ")}. Give them amounts with kitchen_recipe_save if they take a set number.` }
					: {}),
				item: { id: r.item.id, ...stockOut(r.item), staple: r.item.is_staple, basic: r.item.is_basic, reorder_at: r.item.reorder_at, auto_list: r.item.auto_list, level: levelOf(r.item), counted: r.item.stock_set, ...(archived ? { archived: true } : {}) },
				product: r.product,
				shopping_list: await settleList(env, supabase, k),
			});
		},
	},

	// ── Shopping ─────────────────────────────────────────────────────────────
	{
		name: "kitchen_list",
		blurb: "{user}'s live shopping list (the same list as Home Assistant's) — read it with reasons, or add a thing by hand.",
		keywords: [...KITCHEN_KEYWORDS, "list", "shopping list", "buy", "need", "add", "grocery"],
		description:
			"The live shopping list, kept in step with the Home Assistant shopping list. action read (default): every open line grouped as for_the_plan (a planned meal needs it — including items not counted yet, whose why ends 'not counted yet': nobody's said what's in, so check or buy), staples_running_low, and added_by_hand (including things added straight into Home Assistant), each with its reason. action add + labels: put things on by hand, everything {they} asked for in one call — they're never auto-removed. The Kitchen adds and removes its own lines itself as plans and stock change; nobody needs to tidy it. There's no shopping day — the list is just right whenever {they} looks.",
		input_schema: {
			type: "object",
			properties: {
				action: { type: "string", enum: ["read", "add"] },
				labels: { type: "array", items: { type: "string" }, description: "One for each thing to add." },
			},
		},
		run: async (env, supabase, input) => {
			const k = await kitchenOnce(supabase);
			const ha = await shoppingListOf(env, k.settings.ha_list);
			const action = text(input.action).toLowerCase() || "read";
			if (action !== "read" && action !== "add") throw new Error("action is read or add.");
			let note: Record<string, unknown> = {};
			let s: SyncResult;
			if (action === "add") {
				// One on its own may still come as `label`, the way it was before 23 Dec 2026.
				const asked = [input.labels, input.label].flat().map(text).filter(Boolean);
				const r = await addAll(supabase, asked, wanted(k), ha, LIST_AT_ONCE);
				s = r.sync;
				const as = (reason: string) => (reason === "plan" ? " for the plan" : reason === "staple" ? " as a staple running low" : "");
				const more = r.already.length ? { for_more_than_one: `add it with the number, like "2 ${r.already[0].label.toLowerCase()}"` } : {};
				const missed = ha ? r.rows.filter((x) => !x.on_ha).map((x) => x.label) : [];
				if (asked.length === 1)
					note = r.already.length
						? { action: `nothing added: it's already on the list${as(r.already[0].reason)}`, label: r.already[0].label, ...more }
						: { action: "added", label: r.rows[0].label, ...(ha ? { home_assistant: r.ha_ok ? "added" : `NOT added — ${r.ha_error}` } : {}) };
				else
					note = {
						added: r.rows.map((x) => x.label),
						...(r.already.length ? { already_on_the_list: r.already.map((x) => `${x.label}${as(x.reason)}`), ...more } : {}),
						...(missed.length ? { not_in_home_assistant: missed } : {}),
						...(r.left.length ? { not_added_yet: r.left, why: "that's as many as go on in one message. Say which are still to go on, and add them after the next one" } : {}),
					};
			} else s = await syncList(supabase, wanted(k), ha);
			const open = s.rows.filter((r) => !r.done);
			return JSON.stringify({
				...note,
				// Said in so many words: "staples_running_low" by itself read as a warning, and he
				// told her he couldn't confirm the cheese was on the list, when it was (20 Dec 2026).
				on_the_list: {
					for_the_plan: open.filter((r) => r.reason === "plan").map((r) => ({ label: r.label, why: r.detail })),
					staples_running_low: open.filter((r) => r.reason === "staple").map((r) => ({ label: r.label, why: r.detail })),
					added_by_hand: [...open.filter((r) => r.reason === "hand").map((r) => r.label), ...s.ha_only],
				},
				...(ha ? { home_assistant: s.ha_ok ? "in step" : `NOT in step — ${s.ha_error}` } : {}),
			});
		},
	},
];

/** These only look (or, for the list, change nothing that kitchenOnce holds), so they share one reading of the Kitchen. */
const LOOKS = new Set(["kitchen_today", "kitchen_suggest", "kitchen_pantry", "kitchen_recipes", "kitchen_list"]);

/** Any other may have changed it, even one that failed partway: the next look reads it again. */
export const KITCHEN_TOOLS: KitchenTool[] = TOOLS.map((t) =>
	LOOKS.has(t.name)
		? t
		: {
				...t,
				run: async (env, supabase, input, door) => {
					try {
						return await t.run(env, supabase, input, door);
					} finally {
						kitchenChanged(supabase);
					}
				},
			},
);


/** An idea as Jay reads it: the energy and the rough time, in words. */
function ideaLine(s: ReturnType<typeof suggestFor>[number]) {
	const { minutes: _m, time_words, pace_words: _p, ...rest } = s;
	return { ...rest, time: time_words };
}
