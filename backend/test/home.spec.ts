import { describe, it, expect } from "vitest";
import {
	entitiesFromStates,
	normaliseHome,
	interpretAreaProbe,
	climateFromStates,
	pickGlanceArea,
	devicesFromStates,
	parseHistory,
} from "../src/home";
import { EMPTY_HOUSE, type AreaMap, type HaState } from "../src/hearth-house";

// A made-up house's /api/states: the shapes the rosters lean on. A speaker with its Music Assistant twin under one name,
// the Everywhere group in no room, the TV's three entities, a voice LED ring,
// a vacuum, and HA's companion shell.
const st = (entity_id: string, state: string, attributes: Record<string, unknown> = {}): HaState => ({
	entity_id,
	state,
	attributes,
});
const STATES: HaState[] = [
	st("light.lamp1", "on", { friendly_name: "Lamp", brightness: 153 }),
	st("light.lamp2", "off", { friendly_name: "Bedroom", brightness: null }),
	st("light.voice1_led_ring", "on", { friendly_name: "Living Room Voice LED Ring" }),
	st("vacuum.robo1", "docked", { friendly_name: "Robo" }),
	st("sensor.robo1_battery", "100", { friendly_name: "Robo Battery", device_class: "battery" }),
	st("sensor.robo1_current_room", "Living room", { friendly_name: "Robo Current room", device_class: "enum" }),
	st("sensor.climate1_temperature", "26.24", { friendly_name: "Climate Temperature", device_class: "temperature", unit_of_measurement: "°C" }),
	st("sensor.climate1_humidity", "54.6", { friendly_name: "Climate Humidity", device_class: "humidity", unit_of_measurement: "%" }),
	st("sensor.climate1_temperature_2", "unavailable", { friendly_name: "Climate Temperature", device_class: "temperature" }),
	st("media_player.room1", "playing", {
		friendly_name: "Living Room",
		volume_level: 0.25,
		device_class: "speaker",
		mass_player_type: "player",
		media_title: "A Song",
		media_artist: "A Band",
	}),
	st("media_player.room1_room1", "playing", { friendly_name: "Living Room", volume_level: 0.4 }),
	st("media_player.everywhere", "idle", { friendly_name: "Everywhere", mass_player_type: "group" }),
	st("media_player.tv1_4", "idle", { friendly_name: "Living Room TV", device_class: "tv" }),
	st("media_player.tv1", "unavailable", { friendly_name: "Living Room TV", device_class: "tv" }),
	st("media_player.tv1_2", "unavailable", { friendly_name: "Living Room TV" }),
	st("media_player.web1", "idle", { friendly_name: "This Device" }),
];
const AREAS: AreaMap = {
	areas: ["Living Room", "Kitchen", "Bedroom"],
	byEntity: {
		"light.lamp1": "Living Room",
		"light.lamp2": "Bedroom",
		"light.voice1_led_ring": "Living Room",
		"media_player.room1_room1": "Living Room",
		"media_player.tv1": "Living Room",
		"media_player.tv1_2": "Living Room",
		"sensor.climate1_temperature": "Living Room",
		"sensor.climate1_humidity": "Living Room",
		"sensor.climate1_temperature_2": "Bedroom",
	},
};

describe("normaliseHome over /api/states — the same room shape, by entity id", () => {
	const home = normaliseHome(entitiesFromStates(STATES, AREAS, EMPTY_HOUSE), ["Bedroom", "Living Room"]);

	it("lights carry id, area and brightness %; the voice LED ring stays out", () => {
		expect(home.lights).toEqual([
			{ id: "light.lamp1", name: "Lamp", nickname: null, area: "Living Room", on: true, brightness: 60 },
			{ id: "light.lamp2", name: "Bedroom", nickname: null, area: "Bedroom", on: false, brightness: 0 },
		]);
	});

	it("returns every vacuum, with battery and room from its own sensors", () => {
		expect(home.vacuums).toEqual([
			{ id: "vacuum.robo1", name: "Robo", state: "docked", battery: 100, currentRoom: "Living room" },
		]);
	});

	it("one row per media name: the Music Assistant twin wins, This Device stays out", () => {
		expect(home.media.map((m) => m.id)).toEqual([
			"media_player.room1",
			"media_player.everywhere",
			"media_player.tv1_4",
		]);
		expect(home.media[0]).toMatchObject({
			name: "Living Room",
			// borrowed from its own twin — MA players have no area in HA
			area: "Living Room",
			state: "playing",
			volume: 25,
			title: "A Song",
			artist: "A Band",
		});
		expect(home.media.find((m) => m.name === "Living Room TV")?.kind).toBe("tv");
		expect(home.media.find((m) => m.name === "Everywhere")?.kind).toBe("speaker");
		expect(home.media.find((m) => m.name === "Everywhere")?.area).toBeNull();
		expect(home.media.find((m) => m.name === "Living Room TV")?.area).toBe("Living Room");
	});

	it("carries the room order through", () => {
		expect(home.rooms).toEqual(["Bedroom", "Living Room"]);
	});

	it("Alex's Fuse Box choices win: hide a light, show the twin, nickname a player", () => {
		const h = normaliseHome(
			entitiesFromStates(STATES, AREAS, {
				rooms: [],
				entities: {
					"light.lamp1": { shown: false },
					"media_player.tv1": { shown: true },
					"media_player.everywhere": { nickname: "Whole house" },
				},
			}),
		);
		expect(h.lights.map((l) => l.id)).toEqual(["light.lamp2"]);
		expect(h.media.find((m) => m.name === "Everywhere")?.nickname).toBe("Whole house");
		// Phase 2 controls go by entity id, so two shown twins are two honest rows.
		expect(h.media.filter((m) => m.name === "Living Room TV").map((m) => m.id)).toEqual([
			"media_player.tv1_4",
			"media_player.tv1",
		]);
	});
});

describe("climate — the glance temperature and each room's reading", () => {
	const climate = climateFromStates(STATES, AREAS, EMPTY_HOUSE);

	it("pairs a room's temperature and humidity, skipping unavailable readings", () => {
		expect(climate).toEqual([
			{
				area: "Living Room",
				label: "Living Room",
				temperatureId: "sensor.climate1_temperature",
				humidityId: "sensor.climate1_humidity",
				temperature: 26.2,
				humidity: 55,
				unit: "°C",
			},
		]);
	});

	it("the glance is the Living Room, else the first room in order with a reading", () => {
		expect(pickGlanceArea(climate, ["Bedroom", "Living Room"])).toBe("Living Room");
		const other = [
			{ area: "Bedroom", label: "Bedroom", temperatureId: "sensor.b", humidityId: null, temperature: 22, humidity: null, unit: "°C" },
			{ area: "Laundry Room", label: "Laundry Room", temperatureId: "sensor.l", humidityId: null, temperature: 19, humidity: null, unit: "°C" },
		];
		expect(pickGlanceArea(other, ["Laundry Room", "Bedroom"])).toBe("Laundry Room");
		expect(pickGlanceArea([], ["Bedroom"])).toBeNull();
	});

	it("rides the normalised home", () => {
		const h = normaliseHome(entitiesFromStates(STATES, AREAS, EMPTY_HOUSE), ["Living Room"], climate);
		expect(h.glanceArea).toBe("Living Room");
		expect(h.climate).toHaveLength(1);
	});
});

describe("interpretAreaProbe — the typed-area oracle (answers probed live 18 Jul)", () => {
	it("'does not exist' is the one true invalid", () => {
		const r = interpretAreaProbe(
			JSON.stringify({ success: false, error: "Area 'Narnia' does not exist" }),
		);
		expect(r.valid).toBe(false);
		expect(r.reason).toContain("Narnia");
	});

	it("a real-but-empty area is valid — exists, just nothing exposed in it", () => {
		const r = interpretAreaProbe(
			JSON.stringify({ success: false, error: "No exposed entities found in area 'Study'" }),
		);
		expect(r.valid).toBe(true);
	});

	it("a populated area (entity blob back) is valid", () => {
		expect(interpretAreaProbe(JSON.stringify({ success: true, result: "Live Context: …" })).valid).toBe(
			true,
		);
		expect(interpretAreaProbe("Live Context: plain text blob").valid).toBe(true);
	});

	it("an unrecognised failure THROWS — 'couldn't check' must never read as 'invalid'", () => {
		expect(() =>
			interpretAreaProbe(JSON.stringify({ success: false, error: "everything is on fire" })),
		).toThrow(/doesn't recognise/);
	});
});

describe("phase 3's tiles — doors, leaks, plugs, camera batteries, Alarm", () => {
	const at = "2026-11-07T08:25:22.905306+00:00";
	const S: HaState[] = [
		{ ...st("binary_sensor.back_door", "on", { friendly_name: "Back Door", device_class: "opening" }), last_changed: at },
		st("binary_sensor.kitchen_sink", "off", { friendly_name: "Kitchen Sink", device_class: "moisture" }),
		st("binary_sensor.door1_motion_detected", "on", { friendly_name: "Front Door Motion detected", device_class: "motion" }),
		{ ...st("switch.heater1", "on", { friendly_name: "Heater" }), last_changed: at },
		st("sensor.heater1_power", "1480.0", { friendly_name: "Heater Power", device_class: "power" }),
		st("switch.desk1", "on", { friendly_name: "Desk" }),
		st("sensor.desk1_power", "unavailable", { friendly_name: "Desk Power", device_class: "power" }),
		st("switch.gate1_status_led", "off", { friendly_name: "Side Gate Status LED" }),
		st("camera.gate1", "idle", { friendly_name: "Side Gate" }),
		st("sensor.gate1_battery_percentage", "67", { friendly_name: "Side Gate Battery percentage", device_class: "battery" }),
		st("alarm_control_panel.alarm1", "armed_away", { friendly_name: "Alarm" }),
	];
	const A: AreaMap = {
		areas: ["Living Room", "Kitchen", "Bedroom", "Study", "Outside"],
		byEntity: {
			"binary_sensor.back_door": "Living Room",
			"binary_sensor.kitchen_sink": "Kitchen",
			"switch.heater1": "Bedroom",
			"switch.desk1": "Study",
			"camera.gate1": "Outside",
			"sensor.gate1_battery_percentage": "Outside",
			"alarm_control_panel.alarm1": "Living Room",
		},
	};
	const d = devicesFromStates(S, A, EMPTY_HOUSE);

	it("doors and leaks, never motion", () => {
		expect(d.contacts).toEqual([
			{ id: "binary_sensor.back_door", label: "Back Door", area: "Living Room", kind: "door", alert: true, state: "on", since: at },
			{ id: "binary_sensor.kitchen_sink", label: "Kitchen Sink", area: "Kitchen", kind: "leak", alert: false, state: "off", since: null },
		]);
	});

	it("plugs carry watts and when they switched; none taps until this-house.ts names one", () => {
		expect(d.plugs).toEqual([
			{ id: "switch.heater1", label: "Heater", area: "Bedroom", on: true, state: "on", watts: 1480, since: at, tap: false },
			{ id: "switch.desk1", label: "Desk", area: "Study", on: true, state: "on", watts: null, since: null, tap: false },
		]);
	});

	it("camera batteries by camera name, and Alarm read only", () => {
		expect(d.batteries).toEqual([{ id: "sensor.gate1_battery_percentage", label: "Side Gate", area: "Outside", level: 67 }]);
		expect(d.alarms).toEqual([{ id: "alarm_control_panel.alarm1", label: "Alarm", area: "Living Room", state: "armed_away", since: null }]);
	});

	it("rides the /api/home shape", () => {
		const home = normaliseHome([], [], [], d);
		expect(home.plugs).toHaveLength(2);
		expect(normaliseHome([]).contacts).toEqual([]);
	});
});

describe("parseHistory — a climate1's day for the sparkline", () => {
	it("reads minimal_response rows, dropping unavailable", () => {
		const rows = [
			{ entity_id: "sensor.t", state: "26.24", last_changed: "2026-11-07T00:00:00Z" },
			{ state: "unavailable", last_changed: "2026-11-07T01:00:00Z" },
			{ state: "27.06", last_changed: "2026-11-07T02:00:00Z" },
		];
		expect(parseHistory(rows)).toEqual([
			[Date.parse("2026-11-07T00:00:00Z"), 26.2],
			[Date.parse("2026-11-07T02:00:00Z"), 27.1],
		]);
		expect(parseHistory("nope")).toEqual([]);
	});

	it("thins a busy day to the cap", () => {
		const rows = Array.from({ length: 1000 }, (_, i) => ({ state: String(20 + (i % 10)), last_changed: new Date(i * 60_000).toISOString() }));
		const out = parseHistory(rows, 96);
		expect(out.length).toBeLessThanOrEqual(96);
		expect(out.length).toBeGreaterThan(90);
	});
});
