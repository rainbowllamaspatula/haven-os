import { describe, it, expect } from "vitest";
import { resolveToolName } from "../src/mcp";

// HA core 2026.9 namespaced its MCP tools (probed 26 Sep 2026): the curated
// bare names must still land on the right advertised tool.
const HA_2026_9 = [
	"homeassistant__GetLiveContext",
	"intent__HassTurnOn",
	"intent__HassTurnOff",
	"light__HassLightSet",
	"media_player__HassMediaSearchAndPlay",
	"vacuum__HassVacuumCleanArea",
	"llm__GetDateTime",
];

describe("resolveToolName", () => {
	it("maps a bare name onto HA 2026.9's namespaced tool", () => {
		expect(resolveToolName("GetLiveContext", HA_2026_9)).toBe("homeassistant__GetLiveContext");
		expect(resolveToolName("HassTurnOn", HA_2026_9)).toBe("intent__HassTurnOn");
		expect(resolveToolName("HassLightSet", HA_2026_9)).toBe("light__HassLightSet");
	});

	it("keeps the bare name when the server still advertises it (pre-2026.9 HA)", () => {
		expect(resolveToolName("GetLiveContext", ["GetLiveContext", "HassTurnOn"])).toBe("GetLiveContext");
	});

	it("passes through when the list is unknown, missing the tool, or ambiguous", () => {
		expect(resolveToolName("GetLiveContext", null)).toBe("GetLiveContext");
		expect(resolveToolName("Nope", HA_2026_9)).toBe("Nope");
		expect(resolveToolName("X", ["a__X", "b__X"])).toBe("X");
	});

	it("never matches a mere suffix without the separator", () => {
		expect(resolveToolName("TurnOn", HA_2026_9)).toBe("TurnOn");
	});
});
