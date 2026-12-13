/**
 * The house, as tools, through Home Assistant (mcp.ts, home.ts). The brain's only.
 */
import { callMcpTool, haServer } from "./mcp";
import { type ToolEntry, type ToolResult, ok, err } from "./tool-types";

/** Lights, switches, the house check and the vacuum. */
export const HEARTH_TOOLS: ToolEntry[] = [
	// ── Home Assistant (mcp.ts rail → the official HA MCP Server) ──────────────
	// The one registry surface backed by an external MCP server rather than a
	// native module — HA's sprawl is the warranted exception to native-first.
	// Curated, not auto-discovered: each entry mirrors a tool the server actually
	// advertises (probed 4 Jul 2026). The vacuum rides in through HA — the standalone
	// standalone vacuum MCP is retired. Note: the server currently advertises NO climate
	// intent; when Elle exposes one in HA, that's a new entry here, nothing more.
	{
		resident: false,
		blurb: "Live state of everything in the house — lights, switches, sensors, occupancy, the vacuum — the house-check tool.",
		keywords: [
			"home", "house", "state", "check", "okay", "status", "lights", "light",
			"lamp", "heating", "cooling", "aircon", "temperature", "thermostat",
			"lock", "door", "occupancy", "away", "sensor",
			"vacuum",
		],
		definition: {
			name: "ha_house_state",
			description:
				"Read the live state of everything Home Assistant exposes — lights, switches, sensors, occupancy, and the vacuum. THE tool for 'is everything okay at home?' and any check on current house conditions, and the first step before a conditional action. Filters are optional and combinable: name (entity name, case-insensitive), domain (e.g. 'light', 'sensor', 'vacuum'), area. No filters = the whole house.",
			input_schema: {
				type: "object",
				properties: {
					name: { type: "string", description: "Filter by device/entity name or alias." },
					domain: { type: "string", description: "Filter by domain, e.g. 'light', 'sensor', 'vacuum'." },
					area: { type: "string", description: "Filter by area name, e.g. 'bedroom'." },
				},
			},
		},
		execute: (env, _supabase, input) => haCall(env, "GetLiveContext", input),
	},
	{
		resident: false,
		blurb: "Turn on a house device — lights, switches, plugs — by name, area, or floor.",
		keywords: [
			"home", "house", "turn", "switch", "lights", "light", "lamp", "plug",
			"outlet", "fan", "activate", "enable",
		],
		definition: {
			name: "ha_turn_on",
			description:
				"Turn on (or open, or press) a Home Assistant device: lights, switches, plugs, fans. Target by name, area, and/or floor — give at least one, and prefer the names ha_house_state reports. For locks this LOCKS. Optional domain (e.g. ['light']) or device_class narrows an ambiguous match.",
			input_schema: {
				type: "object",
				properties: {
					name: { type: "string", description: "Device or entity name, e.g. 'living room lamp'." },
					area: { type: "string", description: "Area name, e.g. 'kitchen'." },
					floor: { type: "string", description: "Floor name." },
					domain: {
						type: "array",
						items: { type: "string" },
						description: "Optional domain restriction, e.g. ['light'] or ['switch'].",
					},
					device_class: {
						type: "array",
						items: { type: "string" },
						description: "Optional device-class restriction, e.g. ['outlet'], ['switch'].",
					},
				},
			},
		},
		execute: (env, _supabase, input) => haCall(env, "HassTurnOn", input),
	},
	{
		resident: false,
		blurb: "Turn off a house device — lights, switches, plugs — by name, area, or floor.",
		keywords: [
			"home", "house", "turn", "off", "switch", "lights", "light", "lamp",
			"plug", "outlet", "fan", "deactivate", "disable",
		],
		definition: {
			name: "ha_turn_off",
			description:
				"Turn off (or close) a Home Assistant device: lights, switches, plugs, fans. Target by name, area, and/or floor — give at least one, and prefer the names ha_house_state reports. CAUTION: for locks this UNLOCKS — only target a lock deliberately, never through a broad area/floor sweep, and say plainly when you have. Optional domain/device_class narrow an ambiguous match.",
			input_schema: {
				type: "object",
				properties: {
					name: { type: "string", description: "Device or entity name, e.g. 'living room lamp'." },
					area: { type: "string", description: "Area name, e.g. 'kitchen'." },
					floor: { type: "string", description: "Floor name." },
					domain: {
						type: "array",
						items: { type: "string" },
						description: "Optional domain restriction, e.g. ['light'] or ['switch'].",
					},
					device_class: {
						type: "array",
						items: { type: "string" },
						description: "Optional device-class restriction, e.g. ['outlet'], ['switch'].",
					},
				},
			},
		},
		execute: (env, _supabase, input) => haCall(env, "HassTurnOff", input),
	},
	{
		resident: false,
		blurb: "Set a light's brightness, colour, or colour temperature.",
		keywords: [
			"home", "house", "light", "lights", "lamp", "brightness", "dim",
			"bright", "colour", "color", "warm", "cool", "mood",
		],
		definition: {
			name: "ha_light_set",
			description:
				"Set a Home Assistant light's brightness (0–100, where 0 is off), colour (a plain colour name like 'red' or 'warm white'), and/or colour temperature in Kelvin (~2700 warm to ~6500 cool). Target by name, area, and/or floor. Pass domain: ['light'] when a name is shared across domains (e.g. a light and a speaker both called 'Bedroom'). To simply switch a light on or off, use ha_turn_on / ha_turn_off instead.",
			input_schema: {
				type: "object",
				properties: {
					name: { type: "string", description: "Light name, e.g. 'bedroom lamp'." },
					area: { type: "string", description: "Area name." },
					floor: { type: "string", description: "Floor name." },
					domain: {
						type: "array",
						items: { type: "string" },
						description: "Optional domain restriction, e.g. ['light'] — use when the name also matches another domain.",
					},
					brightness: {
						type: "integer",
						minimum: 0,
						maximum: 100,
						description: "Brightness percentage, 0–100.",
					},
					color: { type: "string", description: "Colour name, e.g. 'red', 'warm white'." },
					temperature: {
						type: "integer",
						minimum: 0,
						description: "Colour temperature in Kelvin, ~2700 (warm) to ~6500 (cool).",
					},
				},
			},
		},
		execute: (env, _supabase, input) => haCall(env, "HassLightSet", input),
	},
	{
		resident: false,
		blurb: "Start the vacuum{vacuums_parenthetical} cleaning.",
		keywords: [
			"vacuum", "clean", "cleaning", "hoover", "floor",
			"start", "home", "house",
		],
		definition: {
			name: "ha_vacuum_start",
			description:
				"Start the vacuum{vacuums_parenthetical} on a whole-house clean, via Home Assistant. name/area are optional — with one vacuum in the house a bare call starts it. To clean one specific room instead, use ha_vacuum_clean_area.",
			input_schema: {
				type: "object",
				properties: {
					name: { type: "string", description: "Vacuum name, if it needs disambiguating." },
					area: { type: "string", description: "Area, if targeting a vacuum by room." },
				},
			},
		},
		execute: (env, _supabase, input) => haCall(env, "HassVacuumStart", input),
	},
	{
		resident: false,
		blurb: "Send the vacuum{vacuums_parenthetical} to clean one specific room — any mapped area.",
		keywords: [
			"vacuum", "clean", "cleaning", "hoover", "room",
			"area", "hallway", "kitchen", "specific", "house", "home",
		],
		definition: {
			name: "ha_vacuum_clean_area",
			description:
				"Send the vacuum{vacuums_parenthetical} to clean ONE specific room, via Home Assistant.{vacuum_areas_sentence} Pass the area name as HA knows it. For a whole-house clean use ha_vacuum_start instead; ha_vacuum_dock sends it home.",
			input_schema: {
				type: "object",
				properties: {
					area: {
						type: "string",
						description: "The room to clean, e.g. 'Hallway', 'Kitchen'.",
					},
					name: { type: "string", description: "Vacuum name, if it needs disambiguating." },
				},
				required: ["area"],
			},
		},
		execute: (env, _supabase, input) => haCall(env, "HassVacuumCleanArea", input),
	},
	{
		resident: false,
		blurb: "Send the vacuum{vacuums_parenthetical} back to its dock.",
		keywords: [
			"vacuum", "dock", "base", "return", "stop",
			"home", "house",
		],
		definition: {
			name: "ha_vacuum_dock",
			description:
				"Send the vacuum{vacuums_parenthetical} back to its dock/base, via Home Assistant — also the way to stop a clean mid-run. name/area optional, as with ha_vacuum_start.",
			input_schema: {
				type: "object",
				properties: {
					name: { type: "string", description: "Vacuum name, if it needs disambiguating." },
					area: { type: "string", description: "Area, if targeting a vacuum by room." },
				},
			},
		},
		execute: (env, _supabase, input) => haCall(env, "HassVacuumReturnToBase", input),
	},
];

// ── Home Assistant dispatch (the ha_* entries → mcp.ts) ───────────────────────
// One funnel so the config check lives in exactly one place: missing secrets
// read as a plain is_error, never a fetch to "undefined". callMcpTool itself
// never throws, so these entries are best-effort end to end.
async function haCall(
	env: Env,
	tool: string,
	input: Record<string, unknown>,
): Promise<ToolResult> {
	// haServer resolves both HA secrets through the store; a missing one comes
	// back as an honest is_error naming the key and the Fuse Box, never a throw.
	let server;
	try {
		server = await haServer(env);
	} catch (e) {
		return err(e instanceof Error ? e.message : String(e));
	}
	// Forward only what the model actually set — the HA intent handlers treat
	// an absent filter and an empty one differently.
	const args: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(input)) {
		if (v === undefined || v === null || v === "") continue;
		args[k] = v;
	}
	return callMcpTool(server, tool, args);
}
