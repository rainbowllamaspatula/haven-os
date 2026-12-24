import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { ROOM_IDS, factsOf, isOn, roomOfRow, type RoomId } from "../../shared/rooms";
import { met } from "../../shared/room-facts";
import { HOUSE, hiddenRows, roomsWith } from "../src/rooms";
import { brainTools, capabilityByTool, chatTools, circuitsOf, doorsOf, jobsOf, openRooms, roomCapabilities, roomLines } from "../src/room-code";
import { REGISTRY } from "../src/tools";
import { KEY_REGISTRY } from "../src/fusebox-keys";
import { handleHouse } from "../src/routes/house";
import { handleAmbient } from "../src/routes/ambient";
import { PATHS } from "./proof/routes";
import { ctx, houseEnv, letGo, standStill } from "./proof/house";

// The room manifest. What the Worker answers is test/proof's job. These are
// about the manifest itself: that it hangs together, and that a room switched
// off is gone everywhere at once.

beforeAll(() => void standStill());
afterAll(letGo);
const db = () => createClient("https://db.test", "sb_secret_made_up", { auth: { persistSession: false, autoRefreshToken: false } });
const names = (tools: { definition: { name: string } }[]) => tools.map((t) => t.definition.name);

describe("the facts", () => {
	it("a room only reads, and only sits inside, rooms that exist", () => {
		for (const id of ROOM_IDS) {
			const f = factsOf(id);
			for (const r of f.reads ?? []) expect(ROOM_IDS, `${id} reads ${r}`).toContain(r);
			if (f.inside) expect(ROOM_IDS, `${id} is inside ${f.inside}`).toContain(f.inside);
		}
	});

	it("no two rooms share a row", () => {
		const rows = ROOM_IDS.flatMap((id) => [...factsOf(id).rows]);
		expect(new Set(rows).size).toBe(rows.length);
		expect(roomOfRow("gallery")).toBe("gallery");
		expect(roomOfRow("bedroom")).toBeNull();
	});

	it("every key a room needs is one the Fuse Box knows how to test", () => {
		const known = new Set(KEY_REGISTRY.map((k) => k.name as string));
		for (const id of ROOM_IDS) for (const key of (factsOf(id).needs ?? []).flat()) expect(known, `${id} needs ${key}`).toContain(key);
	});
});

describe("what it builds", () => {
	it("gives every place in a list to one set of tools only", () => {
		const sets = HOUSE.flatMap((r) => r.tools ?? []);
		for (const places of [sets.map((s) => s.brain), sets.flatMap((s) => s.chatjay ?? []), [2, 5, ...roomLines(HOUSE).map((l) => l.place)]]) {
			expect(new Set(places).size, String(places)).toBe(places.length);
		}
	});

	it("no address is answered by two doors, so their order can't matter", async () => {
		const doors = [handleHouse, handleAmbient, ...doorsOf(HOUSE)];
		const circuits = circuitsOf(HOUSE);
		const twice: string[] = [];
		for (const path of PATHS.filter((p) => p.startsWith("/api/"))) {
			for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
				let answered = 0;
				for (const door of path.startsWith("/api/fusebox/") ? circuits : doors) {
					const url = new URL(`https://haven.test${path}`);
					const request = new Request(url, { method, ...(method === "GET" ? {} : { body: "{}" }) }) as Parameters<typeof door>[0];
					const res = await door(request, url, houseEnv(), db(), {}, { ctx, renewCookie: null }).catch(() => new Response("threw", { status: 500 }));
					// A room may say "not found" for its whole corner; that isn't an answer.
					if (res && !(res.status === 404 && (await res.clone().text()).includes('"Not found"'))) answered++;
				}
				if (answered > 1) twice.push(`${method} ${path}`);
			}
		}
		expect(twice).toEqual([]);
	}, 60_000);
});

describe("which capabilities the house has", () => {
	const caps = (has: Record<string, boolean>, open: RoomId[] = ROOM_IDS) => {
		const c = roomCapabilities(HOUSE, has, new Set(open));
		return Object.keys(c).filter((k) => c[k as keyof typeof c]).sort();
	};

	// The Kitchen needs no key: it's all the house's own database.
	const KEYLESS = ["kitchen", "noticeboard", "wardrobe"];

	it("with no keys at all: only what needs none", () => {
		expect(caps({})).toEqual(KEYLESS);
	});

	it("each key, or pair of keys, turns on its own and nothing else", () => {
		const turnsOn: [string[], string[]][] = [
			[["ELEVENLABS_API_KEY"], ["elevenlabs"]],
			[["GETIMG_API_KEY"], ["getimg"]],
			[["HA_MCP_URL", "HA_TOKEN"], ["ha"]],
			[["NOTION_TOKEN"], ["notion"]],
		];
		for (const [keys, on] of turnsOn) {
			expect(caps(Object.fromEntries(keys.map((k) => [k, true]))), keys.join(" + ")).toEqual([...on, ...KEYLESS].sort());
			// All but one of a set does nothing.
			if (keys.length > 1) expect(caps(Object.fromEntries(keys.slice(1).map((k) => [k, true]))), `without ${keys[0]}`).toEqual(KEYLESS);
		}
	});

	it("no room here is behind a flag, so none is hidden", async () => {
		expect(ROOM_IDS.filter((id) => factsOf(id).flag)).toEqual([]);
		expect([...(await openRooms(HOUSE, db()))]).toEqual(ROOM_IDS);
		expect([...(await hiddenRows(db()))]).toEqual([]);
	});

	it("needs: none is yes, any whole set is yes, part of one is no", () => {
		expect(met(undefined, {})).toBe(true);
		expect(met([["A", "B"], ["C"]], { A: true })).toBe(false);
		expect(met([["A", "B"], ["C"]], { A: true, B: true })).toBe(true);
		expect(met([["A", "B"], ["C"]], { C: true })).toBe(true);
	});
});

describe("a room switched off", () => {
	it("none of them are", () => {
		expect(HOUSE.map((r) => r.id)).toEqual(ROOM_IDS);
	});

	it("takes its doors, circuits and tools with it, and leaves every other room's", () => {
		const without = roomsWith(["gallery"]);
		expect(without.map((r) => r.id)).toEqual(ROOM_IDS.filter((id) => id !== "gallery"));
		const room = HOUSE.find((r) => r.id === "gallery")!;
		expect(doorsOf(without)).toEqual(doorsOf(HOUSE).filter((d) => !room.doors!.includes(d)));
		expect(circuitsOf(without)).toEqual(circuitsOf(HOUSE).filter((c) => !(room.circuits ?? []).includes(c)));
		expect(jobsOf(without)).toEqual(jobsOf(HOUSE).filter((j) => !(room.jobs ?? []).includes(j)));
		expect(names(brainTools(HOUSE))).toContain("generate_image");
		expect(names(brainTools(without))).not.toContain("generate_image");
		expect(names(brainTools(without))).toContain("ha_turn_on");
		// What a connected app could be offered goes with its room, and only its room's.
		const door = (rooms: typeof HOUSE) => chatTools(rooms).map(({ tool }) => tool.name);
		expect(door(without)).toEqual(door(HOUSE));
		expect(door(HOUSE)).toContain("kitchen_today");
		expect(door(roomsWith(["kitchen"]))).toEqual(door(HOUSE).filter((name) => !name.startsWith("kitchen_")));
		expect(capabilityByTool(without).has("generate_image")).toBe(false);
	});

	it("the Workshop takes its tools along: they live inside it", () => {
		const gone = ROOM_IDS.filter((id) => !isOn(id, ["workshop"]));
		expect(gone).toEqual(["workshop", "calendar", "notion_finder", "birthdays", "projects", "notion_journal"]);
		expect(isOn("hearth", ["workshop"])).toBe(true);
	});

	it("the house's own tools stay whatever is off", () => {
		expect(brainTools(roomsWith(ROOM_IDS))).toEqual([]);
		expect(names(REGISTRY).slice(0, 2)).toEqual(["search_tools", "write_memory"]);
	});
});
