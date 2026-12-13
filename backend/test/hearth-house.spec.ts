import { describe, it, expect } from "vitest";
import {
	buildInventory,
	controllableIds,
	defaultVisibility,
	parseAreaAnswer,
	refuseServiceCall,
	roomOrder,
	validateHearthHouse,
	EMPTY_HOUSE,
	type HaState,
} from "../src/hearth-house";

const st = (entity_id: string, state: string, attributes: Record<string, unknown> = {}): HaState => ({
	entity_id,
	state,
	attributes,
});

// A made-up house.
const HOUSE: HaState[] = [
	st("light.lamp1", "on", { friendly_name: "Lamp" }),
	st("light.voice1_led_ring", "off", { friendly_name: "Bedroom Voice LED Ring" }),
	st("sensor.climate1_temperature", "26.2", { friendly_name: "Climate Temperature", device_class: "temperature", unit_of_measurement: "°C" }),
	st("sensor.climate1_temperature_2", "30.9", { friendly_name: "Climate Temperature", device_class: "temperature", unit_of_measurement: "°C" }),
	st("sensor.climate1_battery", "100", { friendly_name: "Climate Battery", device_class: "battery" }),
	st("sensor.door1_battery_percentage", "84", { friendly_name: "Front Door Battery percentage", device_class: "battery" }),
	st("camera.door1", "idle", { friendly_name: "Front Door" }),
	st("switch.door1_status_led", "on", { friendly_name: "Front Door Status LED" }),
	st("binary_sensor.hallway_door2", "off", { friendly_name: "Front Door", device_class: "opening" }),
	st("sensor.door1_battery", "100", { friendly_name: "Front Door Battery", device_class: "battery" }),
	st("binary_sensor.kitchen_sink", "off", { friendly_name: "Kitchen Sink", device_class: "moisture" }),
	st("binary_sensor.door1_motion_detected", "off", { friendly_name: "Front Door Motion", device_class: "motion" }),
	st("switch.heater1", "off", { friendly_name: "Heater" }),
	st("sensor.heater1_power", "0", { friendly_name: "Heater Power", device_class: "power" }),
	st("switch.heater1_child_lock", "off", { friendly_name: "Heater Child lock" }),
	st("switch.desk1", "on", { friendly_name: "Desk" }),
	st("sensor.desk1_power", "97", { friendly_name: "Desk Power", device_class: "power" }),
	st("alarm_control_panel.alarm1", "armed_away", { friendly_name: "Alarm" }),
	st("update.heater1_firmware", "off", { friendly_name: "Heater Firmware" }),
	st("select.voice1_wake_word", "Okay Nabu", { friendly_name: "Wake word" }),
	st("media_player.web1", "unavailable", { friendly_name: "Web (Chrome on Windows)" }),
	st("media_player.room2_2", "idle", { friendly_name: "Bedroom", mass_player_type: "player" }),
	st("media_player.room2_room2", "idle", { friendly_name: "Bedroom" }),
];
const AREAS = {
	areas: ["Living Room", "Kitchen", "Bedroom", "Hallway"],
	byEntity: {
		"light.lamp1": "Living Room",
		"sensor.climate1_temperature": "Living Room",
		"sensor.climate1_temperature_2": "Bedroom",
		"binary_sensor.hallway_door2": "Hallway",
		"media_player.room2_room2": "Bedroom",
		"switch.heater1": "Bedroom",
		"camera.door1": "Outside",
		"sensor.door1_battery_percentage": "Outside",
		"sensor.door1_battery": "Hallway",
	} as Record<string, string>,
};
const areaOf = (id: string) => AREAS.byEntity[id] ?? null;

describe("defaultVisibility — the house, minus HA's noise", () => {
	const d = defaultVisibility(HOUSE, areaOf);
	const shown = HOUSE.map((s) => s.entity_id).filter((id) => d.get(id)?.shown);

	it("shows what the brief sized the tiles to", () => {
		expect(shown).toEqual([
			"light.lamp1",
			"sensor.climate1_temperature",
			"sensor.climate1_temperature_2",
			"sensor.door1_battery_percentage",
			"binary_sensor.hallway_door2",
			"binary_sensor.kitchen_sink",
			"switch.heater1",
			"switch.desk1",
			"alarm_control_panel.alarm1",
			"media_player.room2_2",
		]);
	});

	it("says why something is hidden", () => {
		expect(d.get("light.voice1_led_ring")?.why).toMatch(/LED ring/);
		expect(d.get("media_player.room2_room2")?.why).toBe("a twin of media_player.room2_2");
		expect(d.get("media_player.web1")?.why).toMatch(/unavailable/);
		expect(d.get("switch.heater1_child_lock")?.why).toBe("a device setting");
		// The Hallway's Front Door contact shares the camera's prefix, not its room.
		expect(d.get("sensor.door1_battery")?.shown).toBe(false);
		expect(d.get("switch.heater1")?.why).toBe("a plug (read only)");
		expect(d.get("switch.desk1")?.why).toBe("a plug (read only)");
	});
});

describe("buildInventory — overrides and nicknames", () => {
	it("the two 'Climate' sensors default to their rooms' names", () => {
		const rows = buildInventory(HOUSE, AREAS, EMPTY_HOUSE);
		const t = rows.filter((r) => r.id.startsWith("sensor.climate1_temperature"));
		expect(t.map((r) => r.defaultNickname)).toEqual(["Living Room", "Bedroom"]);
		expect(rows.find((r) => r.id === "light.lamp1")?.defaultNickname).toBeNull();
		expect(t[0].state).toBe("26.2 °C");
	});

	it("Alex's choices override the defaults", () => {
		const rows = buildInventory(HOUSE, AREAS, {
			rooms: [],
			entities: {
				"light.lamp1": { shown: false },
				"sensor.climate1_temperature": { nickname: "Lounge" },
				"update.heater1_firmware": { shown: true },
			},
		});
		const by = Object.fromEntries(rows.map((r) => [r.id, r]));
		expect(by["light.lamp1"]).toMatchObject({ shown: false, defaultShown: true });
		expect(by["sensor.climate1_temperature"].nickname).toBe("Lounge");
		expect(by["update.heater1_firmware"].shown).toBe(true);
	});
});

describe("the control allowlist", () => {
	const rows = buildInventory(HOUSE, AREAS, EMPTY_HOUSE);
	const allowed = controllableIds(rows);

	it("shown lights, media and vacuums, and no plug: none is named in this-house.ts", () => {
		expect([...allowed].sort()).toEqual(["light.lamp1", "media_player.room2_2"]);
		expect(allowed.has("switch.desk1")).toBe(false);
		expect(allowed.has("switch.heater1_child_lock")).toBe(false);
		expect(allowed.has("alarm_control_panel.alarm1")).toBe(false);
	});

	it("a plug that may be tapped goes on and off, and only by name", () => {
		const named = new Set(["switch.heater1"]);
		expect(refuseServiceCall("switch", "turn_on", ["switch.heater1"], named)).toBeNull();
		expect(refuseServiceCall("switch", "turn_off", ["switch.heater1"], named)).toBeNull();
		expect(refuseServiceCall("switch", "turn_off", ["switch.heater1"], allowed)).toMatch(/isn't shown/);
		expect(refuseServiceCall("switch", "toggle", ["switch.heater1"], named)).toMatch(/isn't a service/);
		expect(refuseServiceCall("switch", "turn_off", [], named)).toMatch(/never the whole domain/);
	});

	it("refuses domain-wide calls, unknown services and hidden entities", () => {
		expect(refuseServiceCall("light", "turn_off", ["light.lamp1"], allowed)).toBeNull();
		expect(refuseServiceCall("light", "turn_off", [], allowed)).toMatch(/never the whole domain/);
		expect(refuseServiceCall("switch", "turn_off", ["switch.desk1"], allowed)).toMatch(
			/isn't shown/,
		);
		expect(refuseServiceCall("homeassistant", "restart", ["light.lamp1"], allowed)).toMatch(/isn't a service/);
		expect(
			refuseServiceCall("light", "turn_off", ["light.voice1_led_ring"], allowed),
		).toMatch(/isn't shown/);
		expect(refuseServiceCall("light", "turn_off", ["media_player.room2_2"], allowed)).toMatch(/isn't a light/);
	});

	it("phase 2's tile services are allowed, carrying only their own data", () => {
		expect(refuseServiceCall("light", "turn_on", ["light.lamp1"], allowed, { brightness_pct: 40 })).toBeNull();
		expect(refuseServiceCall("media_player", "volume_set", ["media_player.room2_2"], allowed, { volume_level: 0.3 })).toBeNull();
		expect(refuseServiceCall("media_player", "media_next_track", ["media_player.room2_2"], allowed)).toBeNull();
		expect(refuseServiceCall("light", "turn_on", ["light.lamp1"], allowed, { rgb_color: [255, 0, 0] })).toMatch(
			/can't carry "rgb_color"/,
		);
		expect(refuseServiceCall("light", "toString", ["light.lamp1"], allowed)).toMatch(/isn't a service/);
		expect(refuseServiceCall("constructor", "name", ["light.lamp1"], allowed)).toMatch(/isn't a service/);
		expect(refuseServiceCall("media_player", "play_media", ["media_player.room2_2"], allowed)).toMatch(/isn't a service/);
		expect(refuseServiceCall("vacuum", "send_command", ["vacuum.robo1"], new Set(["vacuum.robo1"]))).toMatch(/isn't a service/);
		expect(
			refuseServiceCall("vacuum", "clean_area", ["vacuum.robo1"], new Set(["vacuum.robo1"]), { cleaning_area_id: ["living_room"] }),
		).toBeNull();
	});

	it("an MA player in no room borrows its twin's room", () => {
		const r = rows.find((x) => x.id === "media_player.room2_2");
		expect(r?.area).toBe("Bedroom");
	});
});

describe("roomOrder", () => {
	it("Alex's order first, gone rooms dropped, new rooms appended in HA's order", () => {
		expect(roomOrder(["Living Room", "Kitchen", "Bedroom", "Study"], ["Bedroom", "Narnia", "Living Room"])).toEqual([
			"Bedroom",
			"Living Room",
			"Kitchen",
			"Study",
		]);
	});
});

describe("validateHearthHouse", () => {
	it("keeps real overrides and drops empty ones", () => {
		const v = validateHearthHouse({
			rooms: ["Bedroom", " Kitchen "],
			entities: { "light.lamp1": { shown: false }, "sensor.x": { nickname: "  " } },
		});
		expect(v).toEqual({ ok: true, house: { rooms: ["Bedroom", "Kitchen"], entities: { "light.lamp1": { shown: false } } } });
	});

	it("refuses junk", () => {
		expect(validateHearthHouse(null).ok).toBe(false);
		expect(validateHearthHouse({ rooms: ["A", "A"] }).ok).toBe(false);
		expect(validateHearthHouse({ entities: { "not an id": {} } }).ok).toBe(false);
		expect(validateHearthHouse({ entities: { "light.a": { shown: "yes" } } }).ok).toBe(false);
		expect(validateHearthHouse({ entities: { "light.a": { nickname: "x".repeat(41) } } }).ok).toBe(false);
	});
});

describe("parseAreaAnswer — the area template's JSON", () => {
	it("reads areas in HA's order and the entity → area pairs", () => {
		const a = parseAreaAnswer(
			JSON.stringify({
				areas: ["Living Room", "Kitchen"],
				ids: ["living_room", "kitchen"],
				entities: [["light.lamp1", "Living Room"], ["bad"]],
			}),
		);
		expect(a).toEqual({
			areas: ["Living Room", "Kitchen"],
			byEntity: { "light.lamp1": "Living Room" },
			ids: { "Living Room": "living_room", Kitchen: "kitchen" },
		});
	});
});
