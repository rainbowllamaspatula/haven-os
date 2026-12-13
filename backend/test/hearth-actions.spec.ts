import { describe, it, expect } from "vitest";
import {
	actionOrder,
	buildInventory,
	controllableIds,
	defaultVisibility,
	refuseServiceCall,
	validateHearthHouse,
	EMPTY_HOUSE,
	type HaState,
} from "../src/hearth-house";
import { actionsFromStates, tablerIcon } from "../src/home";

// Home Assistant's own scenes and scripts are the chips.
const st = (entity_id: string, friendly_name: string, icon?: string): HaState => ({
	entity_id,
	state: "off",
	attributes: icon ? { friendly_name, icon } : { friendly_name },
});

// A made-up house's, in Home Assistant's order.
const ACTIONS: HaState[] = [
	st("scene.film", "Film", "mdi:movie-open"),
	st("scene.reading", "Reading", "mdi:book-open-page-variant"),
	st("script.bedtime", "Off To Bed", "mdi:bed-clock"),
	st("script.louder", "Louder"),
];
const NO_AREAS = { areas: [], byEntity: {} };

describe("the default chips", () => {
	it("every one shows, under Home Assistant's name, in its order", () => {
		const d = defaultVisibility(ACTIONS, () => null);
		for (const a of ACTIONS) expect(d.get(a.entity_id)?.shown, a.entity_id).toBe(true);
		const chips = actionsFromStates(ACTIONS, NO_AREAS, EMPTY_HOUSE);
		expect(chips.map((c) => c.label)).toEqual(["Film", "Reading", "Off To Bed", "Louder"]);
		expect(chips[2]).toMatchObject({ id: "script.bedtime", kind: "script", icon: "ti-bed" });
	});
});

describe("the owner's picks", () => {
	const picked = {
		rooms: [],
		entities: { "script.louder": { shown: false }, "script.bedtime": { nickname: "Bedtime" } },
		actions: ["script.bedtime", "scene.gone"],
	};

	it("their order first, their ticks and nicknames win", () => {
		expect(actionsFromStates(ACTIONS, NO_AREAS, picked).map((c) => c.label)).toEqual(["Bedtime", "Film", "Reading"]);
		const row = buildInventory(ACTIONS, NO_AREAS, picked).find((r) => r.id === "script.bedtime");
		expect(row).toMatchObject({ name: "Off To Bed", nickname: "Bedtime" });
	});

	it("a hidden one is refused", () => {
		const allowed = controllableIds(buildInventory(ACTIONS, NO_AREAS, picked));
		expect(refuseServiceCall("script", "turn_on", ["script.louder"], allowed)).toMatch(/isn't shown/);
		expect(refuseServiceCall("script", "turn_on", ["scene.film"], allowed)).toMatch(/isn't a script/);
	});

	it("actionOrder drops ids HA no longer has and appends new ones", () => {
		expect(actionOrder(["scene.a", "scene.b", "script.c"], ["script.c", "scene.x"])).toEqual([
			"script.c",
			"scene.a",
			"scene.b",
		]);
	});

	it("the saved order only takes scene and script ids, once each", () => {
		expect(validateHearthHouse({ actions: ["scene.film", "script.bedtime"] })).toEqual({
			ok: true,
			house: { rooms: [], entities: {}, actions: ["scene.film", "script.bedtime"] },
		});
		expect(validateHearthHouse({ actions: ["light.lamp"] }).ok).toBe(false);
		expect(validateHearthHouse({ actions: ["scene.film", "scene.film"] }).ok).toBe(false);
		expect(validateHearthHouse({ actions: "scene.film" }).ok).toBe(false);
		// A house saved before there were any has no actions and stays that shape.
		expect(validateHearthHouse({ rooms: [] })).toEqual({ ok: true, house: { rooms: [], entities: {} } });
	});
});

describe("the allowlist for chips", () => {
	const allowed = controllableIds(buildInventory(ACTIONS, NO_AREAS, EMPTY_HOUSE));

	it("a shown chip runs by id with turn_on and nothing else", () => {
		expect(refuseServiceCall("scene", "turn_on", ["scene.film"], allowed)).toBeNull();
		expect(refuseServiceCall("script", "turn_on", ["script.bedtime"], allowed)).toBeNull();
		expect(refuseServiceCall("script", "turn_off", ["script.bedtime"], allowed)).toMatch(/isn't a service/);
		expect(refuseServiceCall("scene", "create", ["scene.film"], allowed)).toMatch(/isn't a service/);
		expect(refuseServiceCall("scene", "apply", ["scene.film"], allowed)).toMatch(/isn't a service/);
		expect(refuseServiceCall("scene", "turn_on", ["scene.film"], allowed, { transition: 2 })).toMatch(/can't carry/);
		expect(refuseServiceCall("scene", "turn_on", [], allowed)).toMatch(/never the whole domain/);
	});
});

describe("tablerIcon", () => {
	it("maps HA's icons and falls back by kind", () => {
		expect(tablerIcon("mdi:movie-open", "scene")).toBe("ti-movie");
		expect(tablerIcon("mdi:something-new", "scene")).toBe("ti-sparkles");
		expect(tablerIcon(undefined, "script")).toBe("ti-player-play");
		expect(tablerIcon("mdi:constructor", "script")).toBe("ti-player-play");
	});
});
