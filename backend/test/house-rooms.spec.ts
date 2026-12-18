import { beforeEach, describe, expect, it, vi } from "vitest";
import { pretendDb, type Pretend } from "./pretend-db";
import { FILES, roomFile } from "../src/house-files";
import { NeedsPaste, TAKEN_OUT, addRoom, behind, catchUp, isIn, keepLevel, removeRoom, roomsIn, withNeeds } from "../src/house-rooms";
import { HOUSE, hiddenRows } from "../src/rooms";
import { openRooms, roomCapabilities } from "../src/room-code";
import { moveIn } from "../src/this-house";
import { HOUSE_ROOMS } from "../../shared/house-rooms";
import { ROOM_IDS, factsOf } from "../../shared/rooms";

let house: Pretend;
/** The one paste, and nothing more. */
const pasted = () => pretendDb({ rooms: [{ name: "front_room" }], preferences: [], room_files: [] });
/** A house from before any of this: every room, and no way to take an update. */
const older = () => pretendDb({ rooms: ["front_room", "workshop", "hearth", "gallery"].map((name) => ({ name })), preferences: [] });
const version = (room: string) => FILES.find((f) => f.room === room)!.version;
beforeEach(() => void (house = pasted()));

describe("the list an owner picks from", () => {
	it("is every room but the Front Room, and each has a file", () => {
		const rows = ROOM_IDS.flatMap((id) => [...factsOf(id).rows]).filter((r) => r !== "front_room");
		expect(HOUSE_ROOMS.map((r) => r.id).sort()).toEqual(rows.sort());
		for (const { id } of HOUSE_ROOMS) expect(FILES.map((f) => f.room)).toContain(id);
	});
	it("a file has to say which room it is, and its version", () => {
		expect(roomFile("-- room: shed\n-- version: 3\n-- needs: core, hearth\nselect 1;")).toMatchObject({ room: "shed", version: 3, needs: ["core", "hearth"] });
		for (const bad of ["select 1;", "-- room: shed\n", "-- room: shed\n-- version: soon\n", "-- room: The Shed\n-- version: 1\n"]) expect(() => roomFile(bad)).toThrow();
	});
});

describe("adding a room", () => {
	it("puts in what it stands on first, then the room", async () => {
		await addRoom(house.db(), "gallery");
		expect(house.applied).toEqual([`core ${version("core")}`, `gallery ${version("gallery")}`]);
		expect([...(await roomsIn(house.db()))].sort()).toEqual(["front_room", "gallery"]);
		expect(withNeeds("gallery").map((f) => f.room)).toEqual(["core", "gallery"]);
	});
	it("brings the tools inside it: the Workshop comes with Birthdays' file", async () => {
		await addRoom(house.db(), "workshop");
		expect(house.applied).toEqual([`core ${version("core")}`, `workshop ${version("workshop")}`, `birthdays ${version("birthdays")}`]);
	});
	it("refuses one there isn't, and the Front Room", async () => {
		for (const id of ["cellar", "front_room", "core"]) await expect(addRoom(house.db(), id)).rejects.toThrow(/no room called/);
		expect(house.applied).toEqual([]);
	});
	it("says so when the database won't take it, and the room isn't in", async () => {
		house.refuses = "gallery";
		await expect(addRoom(house.db(), "gallery")).rejects.toThrow(/nothing in it changed: syntax error/);
		expect((await roomsIn(house.db())).has("gallery")).toBe(false);
	});
});

describe("taking a room out", () => {
	it("only puts it on a list, and adding it back takes it off", async () => {
		await addRoom(house.db(), "gallery");
		const before = structuredClone({ rooms: house.tables.rooms, files: house.tables.room_files });
		await removeRoom(house.db(), "gallery");
		await removeRoom(house.db(), "gallery");
		expect(house.setting(TAKEN_OUT)).toEqual(["gallery"]);
		expect({ rooms: house.tables.rooms, files: house.tables.room_files }).toEqual(before);
		expect((await roomsIn(house.db())).has("gallery")).toBe(false);
		await addRoom(house.db(), "gallery");
		expect(house.setting(TAKEN_OUT)).toEqual([]);
		expect((await roomsIn(house.db())).has("gallery")).toBe(true);
	});

	it("takes it out of the drawer and its tools away, with everything inside it", async () => {
		house = older();
		const all = { HA_MCP_URL: true, HA_TOKEN: true, GETIMG_API_KEY: true, NOTION_TOKEN: true, ELEVENLABS_API_KEY: true };
		const caps = async () => roomCapabilities(HOUSE, all, await openRooms(HOUSE, house.db()));
		expect(await caps()).toMatchObject({ ha: true, getimg: true, notion: true });
		for (const id of ["hearth", "gallery", "workshop"]) await removeRoom(house.db(), id);
		// The Kitchen, the Dressing Room and the Noticeboard came after this house was built, so they were never in it.
		expect([...(await hiddenRows(house.db()))].sort()).toEqual(["gallery", "hearth", "kitchen", "noticeboard", "wardrobe", "workshop"]);
		expect([...(await openRooms(HOUSE, house.db()))]).toEqual(["front_room"]);
		expect(await caps()).toEqual({ elevenlabs: true, ha: false, getimg: false, notion: false, kitchen: false, wardrobe: false, noticeboard: false });
	});

	it("a database that doesn't answer loses nobody a room", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const broken = pretendDb({ rooms: [{ name: "gallery" }] });
		expect(await isIn("gallery")(broken.db())).toBe(true);
		expect(await isIn("hearth")(broken.db())).toBe(true);
		vi.restoreAllMocks();
	});
});

describe("keeping the database level with the code", () => {
	it("brings the core and the rooms that are in, and no others", async () => {
		await catchUp(house.db());
		expect(house.applied).toEqual([`core ${version("core")}`]);
		house.tables.rooms.push({ name: "hearth" });
		expect((await behind(house.db())).map((f) => f.room)).toEqual(["hearth"]);
		await catchUp(house.db());
		expect(await behind(house.db())).toEqual([]);
	});
	it("every minute until it's level, and after the paste without being asked", async () => {
		const minute = () => keepLevel({} as Env, house.db());
		house = older();
		await minute();
		expect(house.applied).toEqual([]);
		house.tables.room_files = [];
		await minute();
		// Birthdays came after this house was built: it has the Workshop, so it takes Birthdays' file too.
		expect(house.applied.map((a) => a.split(" ")[0])).toEqual(["core", "workshop", "hearth", "gallery", "birthdays"]);
		// Level now, so this Worker is done asking.
		house.tables.room_files = [];
		await minute();
		expect(house.applied).toHaveLength(5);
	});
	it("an older house is told it needs its one last paste", async () => {
		house = older();
		for (const ask of [() => behind(house.db()), () => addRoom(house.db(), "gallery")]) await expect(ask()).rejects.toThrow(NeedsPaste);
		// It can still take a room out: that needs nothing new.
		await removeRoom(house.db(), "gallery");
		expect((await roomsIn(house.db())).has("gallery")).toBe(false);
	});
});

describe("moving in", () => {
	it("puts in the rooms that were picked, and passes over a name it doesn't know", async () => {
		expect(await moveIn(house.db(), ["hearth", "cellar"])).toEqual({ ok: true });
		expect([...(await roomsIn(house.db()))].sort()).toEqual(["front_room", "hearth"]);
	});
	it("none picked is a house with just the Front Room", async () => {
		expect(await moveIn(house.db(), [])).toEqual({ ok: true });
		expect([...(await roomsIn(house.db()))]).toEqual(["front_room"]);
	});
	it("stops setup when the database hasn't had its paste", async () => {
		expect(await moveIn(older().db(), [])).toMatchObject({ ok: false, error: expect.stringContaining("paste") });
	});
});
