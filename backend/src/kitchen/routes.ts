/**
 * /api/kitchen/* — the Kitchen room's door (session-gated like every room;
 * network-only in the service worker like every /api/* route).
 *
 *   GET  /api/kitchen/state?week=YYYY-MM-DD   everything the room renders
 *   GET  /api/kitchen/recipe?id=              one recipe in full
 *   GET  /api/kitchen/suggest?slot=&exclude=  three more ideas
 *   GET  /api/kitchen/list                    the list, synced with HA
 *   POST /api/kitchen/{log,log/undo,plan,stock,pepsi,recipe,product,list/add,list/tick}
 *
 * Every write runs the same store.ts functions the Jay tools do, then brings
 * the shopping list into line (never failing the write if HA is down — the
 * response says so), and answers with the fresh state.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { RECIPE_SLOTS, SPOONS_MAX, type RecipeSlot, type StockState } from "./rules";
import {
	applyStock,
	findItem,
	isKitchenId,
	loadKitchen,
	pepsiItem,
	logMeal,
	planAction,
	recipeDetail,
	saveProduct,
	saveRecipe,
	snapshot,
	suggestFor,
	undoLog,
	updateItem,
	wanted,
	type Kitchen,
} from "./store";
import { addOnce, shoppingListOf, syncList, tick } from "./shopping";
import { Moved, movedResponse } from "../changed";

type Headers = Record<string, string>;

async function settle(env: Env, supabase: SupabaseClient) {
	try {
		const k = await loadKitchen(supabase);
		const s = await syncList(supabase, wanted(k), await shoppingListOf(env, k.settings.ha_list));
		return { ha_ok: s.ha_ok, ha_error: s.ha_error };
	} catch (e) {
		return { ha_ok: false, ha_error: (e as Error).message };
	}
}

export async function handleKitchen(
	request: Request,
	url: URL,
	env: Env,
	supabase: SupabaseClient,
	cors: Headers,
): Promise<Response | null> {
	if (!url.pathname.startsWith("/api/kitchen/")) return null;
	const path = url.pathname.slice("/api/kitchen/".length);
	const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
	const bad = (error: string, status = 400) => json({ ok: false, error }, status);

	try {
		if (request.method === "GET") {
			const k = await loadKitchen(supabase);
			if (path === "state") {
				return json({ ok: true, ...(await snapshot(supabase, k, url.searchParams.get("week") ?? undefined)) });
			}
			if (path === "recipe") {
				const id = url.searchParams.get("id");
				const r = id && isKitchenId(id) ? k.recipeById.get(id) : undefined;
				if (!r) return bad("no such recipe", 404);
				return json({ ok: true, recipe: recipeDetail(k, r) });
			}
			if (path === "suggest") {
				const slot = url.searchParams.get("slot") ?? "";
				if (!(RECIPE_SLOTS as readonly string[]).includes(slot)) return bad("slot is breakfast, lunch or dinner.");
				const spoons = Number(url.searchParams.get("max_spoons") ?? "");
				const minutes = Number(url.searchParams.get("max_minutes") ?? "");
				const filter = {
					max_spoons: Number.isInteger(spoons) && spoons >= 1 && spoons <= SPOONS_MAX ? spoons : null,
					max_minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : null,
				};
				const exclude = (url.searchParams.get("exclude") ?? "").split(",").filter(isKitchenId);
				return json({
					ok: true,
					suggestions: suggestFor(k, slot as RecipeSlot, filter, exclude),
				});
			}
			if (path === "list") {
				const s = await syncList(supabase, wanted(k), await shoppingListOf(env, k.settings.ha_list));
				return json({ ok: true, rows: s.rows.filter((r) => !r.done), ha_only: s.ha_only, ha_ok: s.ha_ok, ha_error: s.ha_error });
			}
			return null;
		}

		if (request.method !== "POST") return null;
		let body: Record<string, unknown>;
		try {
			body = ((await request.json()) ?? {}) as Record<string, unknown>;
		} catch {
			return bad("Body must be JSON.");
		}
		const k: Kitchen = await loadKitchen(supabase);
		let result: unknown;

		switch (path) {
			case "log":
				result = await logMeal(
					supabase,
					k,
					{
						slot: String(body.slot ?? "") as never,
						date: (body.date as string) || null,
						recipe_id: (body.recipe_id as string) || null,
						other_note: (body.other_note as string) || null,
						plan_id: (body.plan_id as string) || null,
						items: Array.isArray(body.items) ? (body.items as never) : undefined,
					},
					"app",
				);
				break;
			case "log/undo":
				result = await undoLog(supabase, k, String(body.log_id ?? ""), "app");
				break;
			case "plan":
				result = await planAction(supabase, k, body as never);
				break;
			case "stock": {
				const item = findItem(k, String(body.item_id ?? ""), body.archived === false);
				const reason = body.reason === "photo" || body.reason === "correction" ? body.reason : "manual";
				// A tracking change or a removal carries its own stock (quantity / state).
				if (body.tracking !== undefined || body.archived !== undefined) result = await updateItem(supabase, k, item, body);
				else if (body.state !== undefined) result = await applyStock(supabase, item.id, { state: body.state as StockState }, reason, "app");
				else if (body.set !== undefined) result = await applyStock(supabase, item.id, { set: Number(body.set) }, reason, "app");
				else if (body.delta !== undefined) result = await applyStock(supabase, item.id, { delta: Number(body.delta) }, reason, "app");
				else result = await updateItem(supabase, k, item, body);
				break;
			}
			case "pepsi": {
				const item = pepsiItem(k);
				if (!item) return bad(`No pantry item called ${k.settings.pepsi_item} — check the Kitchen settings in the Fuse Box.`, 404);
				result = await applyStock(supabase, item.id, { delta: -1 }, "pepsi_button", "app");
				break;
			}
			case "recipe":
				try {
					result = { id: await saveRecipe(supabase, k, body) };
				} catch (e) {
					// Refused because it changed while she had the form open
					// (changed.ts). Nothing was written, so the kitchen read a
					// moment ago is still the recipe as it stands.
					if (!(e instanceof Moved)) throw e;
					const held = k.recipeById.get(String(body.id ?? ""));
					if (!held) return bad("no such recipe", 404);
					return movedResponse("recipe", recipeDetail(k, held), e.fields, cors);
				}
				break;
			case "product":
				result = await saveProduct(supabase, k, body, "app");
				break;
			case "list/add":
				{
					const r = await addOnce(supabase, String(body.label ?? ""), wanted(k), await shoppingListOf(env, k.settings.ha_list));
					result = { row: r.row, already: r.already, ha_ok: r.ha_ok, ha_error: r.ha_error };
				}
				break;
			case "list/tick":
				result = await tick(
					supabase,
					{ id: isKitchenId(body.id) ? body.id : undefined, label: typeof body.label === "string" ? body.label : undefined },
					await shoppingListOf(env, k.settings.ha_list),
				);
				break;
			default:
				return null;
		}

		const list = path.startsWith("list/") ? null : await settle(env, supabase);
		return json({ ok: true, result, ...(list ? { list } : {}) });
	} catch (e) {
		const msg = (e as Error).message;
		// A rule refusal is the caller's to fix; a database failure is ours.
		return bad(msg, /couldn't/.test(msg) ? 500 : 400);
	}
}
