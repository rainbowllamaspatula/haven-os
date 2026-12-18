import { describe, it, expect } from "vitest";
import {
	resolveRegistryText,
	resolveDefinitions,
	requiredCapability,
	searchTools,
	shortlistMessage,
	REGISTRY,
	ALL_CAPABILITIES,
	type ToolResolutionContext,
} from "../src/tools";

// The identity/capability resolution layer: registry text is
// template vocabulary, resolved per call. These tests pin the golden property:
// a house that's been set up hears its own names (Alex, Robin, Singapore, Robo), and
// an unconfigured one neither advertises nor offers a capability it lacks.

const OUR_CTX: ToolResolutionContext = {
	profile: {
		house_name: "Lantern House",
		companion_name: "Robin",
		user_name: "Alex",
		companion_role: "companion",
		timezone: "Asia/Singapore",
		locale: "en-SG",
		currency: "SGD",
	},
	caps: { ...ALL_CAPABILITIES },
	vacuums: [
		{
			name: "Robo",
			areas: [
				"Living Room",
				"Kitchen",
				"Bedroom",
				"Guest Bedroom",
				"Study",
				"Hallway",
				"Laundry Room",
			],
		},
	],
	mappings: {
		journal_ds: "aaaaaaaa-1111-4111-8111-111111111111",
		projects_db: "x",
		projects_ds: "x",
		jayhq_page: "x",
		snugglezone_page: "x",
		tasks_ds: "ffffffff-6666-4666-8666-666666666666",
	},
};

const BARE_CTX: ToolResolutionContext = {
	profile: {
		house_name: "Haven OS",
		companion_name: "Kit",
		user_name: "Sam",
		companion_role: "companion",
		timezone: "UTC",
	},
	caps: { elevenlabs: false, getimg: false, ha: false, notion: false },
	vacuums: null,
	mappings: null,
};

const defOf = (name: string) => {
	const entry = REGISTRY.find((e) => e.definition.name === name);
	if (!entry) throw new Error(`no registry entry ${name}`);
	return entry.definition;
};

describe("resolveRegistryText — a house that's been set up", () => {
	it("write_memory says who it's about", () => {
		const resolved = resolveRegistryText(defOf("write_memory").description, OUR_CTX);
		expect(resolved).toContain("about Alex, about the two of you");
		expect(resolved).toContain("being Alex's companion for not knowing this");
		expect(resolved).not.toContain("{");
	});

	it("the vacuum tools carry Robo and his real rooms from the roster", () => {
		const start = resolveRegistryText(defOf("ha_vacuum_start").description, OUR_CTX);
		expect(start).toContain("the vacuum (Robo)");
		const area = resolveRegistryText(defOf("ha_vacuum_clean_area").description, OUR_CTX);
		expect(area).toContain(
			"The mapped areas: Living Room, Kitchen, Bedroom, Guest Bedroom, Study, Hallway, Laundry Room.",
		);
	});

	it("the query tool names the databases the owner picked on the Notion page (this-house.ts)", () => {
		const said = ' Known data sources — Tasks, "Work": ffffffff-6666-4666-8666-666666666666; {companion}\'s Journal, "Diary": aaaaaaaa-1111-4111-8111-111111111111.';
		const resolved = resolveRegistryText(defOf("notion_query_database").description, { ...OUR_CTX, notionKnown: said });
		expect(resolved).toContain("Robin's Journal, \"Diary\": aaaaaaaa-1111-4111-8111-111111111111");
		expect(resolved).toContain('Tasks, "Work": ffffffff-6666-4666-8666-666666666666');
		// None picked: nothing said, whatever the old mappings row holds.
		expect(resolveRegistryText(defOf("notion_query_database").description, { ...OUR_CTX, notionKnown: "" })).not.toContain("Known data sources");
	});

	it("an unconfigured house gets honest generic text — no names, no ids, no leftovers", () => {
		const area = resolveRegistryText(defOf("ha_vacuum_clean_area").description, BARE_CTX);
		expect(area).not.toContain("Robo");
		expect(area).not.toContain("mapped areas");
		const query = resolveRegistryText(defOf("notion_query_database").description, BARE_CTX);
		expect(query).not.toContain("Journal:");
		expect(query).not.toContain("{known_sources}");
	});
});

describe("resolveDefinitions", () => {
	it("resolves tokens inside input_schema descriptions too ({place} on date fields)", () => {
		const [entry] = resolveDefinitions([defOf("write_journal_entry")], OUR_CTX);
		expect(JSON.stringify(entry.input_schema)).toContain("Defaults to today in Singapore");
		expect(JSON.stringify(entry.input_schema)).not.toContain("{place}");
	});
});

describe("capability gating", () => {
	it("maps tool names to their capability groups", () => {
		expect(requiredCapability("no_such_tool")).toBeNull();
		expect(requiredCapability("ha_vacuum_start")).toBe("ha");
		expect(requiredCapability("notion_search")).toBe("notion");
		expect(requiredCapability("write_journal_entry")).toBe("notion");
		expect(requiredCapability("send_voice_note")).toBe("elevenlabs");
		expect(requiredCapability("generate_image")).toBe("getimg");
		expect(requiredCapability("view_gallery")).toBe("getimg");
		expect(requiredCapability("read_calendar")).toBeNull();
		expect(requiredCapability("write_memory")).toBeNull();
	});

	it("searchTools never offers a capability the house doesn't hold", () => {
		for (const [need, tool] of [["turn off the kitchen lights", "ha_turn_off"], ["write in the journal", "write_journal_entry"], ["make a picture", "generate_image"]]) {
			expect(searchTools(need, BARE_CTX).map((e) => e.definition.name), need).not.toContain(tool);
			expect(searchTools(need, OUR_CTX).map((e) => e.definition.name), need).toContain(tool);
		}
	});

	it("a roster name in the need still finds the vacuum tools (resolved match surface)", () => {
		const matches = searchTools("send Robo to clean the hallway", OUR_CTX);
		expect(matches.some((e) => e.definition.name === "ha_vacuum_clean_area")).toBe(true);
	});

	it("the user's own name is a stopword — it must not skew scores toward every blurb", () => {
		// "Alex" appears in many resolved blurbs; a need that is ONLY her name
		// must match nothing rather than everything.
		expect(searchTools("Alex", OUR_CTX)).toHaveLength(0);
	});

	it("shortlistMessage hands the model resolved names, never template tokens", () => {
		const matches = searchTools("send a voice note", OUR_CTX);
		const msg = shortlistMessage(matches, OUR_CTX);
		expect(msg).not.toContain("{user}");
		expect(msg).not.toContain("{companion}");
	});
});
