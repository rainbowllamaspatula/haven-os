/**
 * The Brain's tool registry.
 *
 * The ambient retrieval layer (retrieval.ts) surfaces relevant memories on its
 * own each turn. The registry below is the *deliberate* layer: the catalogue of
 * everything Jay can reach for on demand. Two tools are `resident` — always in
 * the API `tools` array (search_tools and write_memory, the ones reached for
 * unprompted). Everything else is loaded per-turn through search_tools: the
 * model says what it needs, runBrain activates the matching definitions, and
 * the next call can use them. Tools are pulled, not pushed — a plain "morning"
 * never carries the full catalogue.
 *
 * Adding a capability = adding a registry entry. Never a brain edit.
 *
 * Hard rules: write_memory is the only tool that writes, and its bounds are
 * enforced in its own doc block. Every execution is best-effort — a tool error
 * comes back as { is_error } so the model recovers; it must never throw or
 * cost Jay a reply.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchWithTimeout } from "./http";
import { RETRIEVAL_CONFIG, embedText } from "./retrieval";
import {
	notionSearchTool,
	readNotionPage,
	createNotionPage,
	updateNotionPage,
	queryNotionDataSource,
	type CreatePageInput,
	type UpdatePageInput,
	type QueryInput,
} from "./notion-tools";
import { getSecret } from "./secrets";
import { keyCapabilities } from "./key-health";
import {
	loadIdentityProfile,
	NEUTRAL_PROFILE,
	resolveIdentityText,
	tzPlace,
	type IdentityProfile,
} from "./identity";
import { NOTION_KNOWN } from "./this-house";
import { loadVacuumRoster, loadWorkshopMappings, type VacuumDef, type WorkshopMappings } from "./config";
import { named } from "./house-place";
import { HOUSE } from "./rooms";
import { brainTools, capabilityByTool, filled, flaggedLines, openRooms, roomCapabilities, roomLines, vouchedFor, withRooms } from "./room-code";
import { err, ok, type Capability, type CapabilityMap, type ToolDefinition, type ToolEntry, type ToolExtras, type ToolResult } from "./tool-types";
import { dayOf, houseFormat } from "../../shared/place";

/** A house with every key set: the house's own group, and every one a room names. */
export const ALL_CAPABILITIES: CapabilityMap = { notion: true, ...Object.fromEntries([...capabilityByTool(HOUSE).values()].flatMap((c) => (c ? [[c, true]] : []))) };
export type { Capability, CapabilityMap, ToolDefinition, ToolEntry, ToolExtras, ToolResult } from "./tool-types";

/** A house with nothing switched on: what buildToolContext starts from. */
const NO_CAPABILITIES = Object.fromEntries(Object.keys(ALL_CAPABILITIES).map((c) => [c, false])) as CapabilityMap;

// The taxonomy the enumerate tool offers, matching the `categories`/`types`
// reference tables exactly. Exported since Fuse Box Phase 4: the memories
// circuit validates against the SAME lists, so the two surfaces can't drift.
export const CATEGORIES = [
	"dynamic", "general", "health", "identity", "leisure", "lore", "patterns",
	"people", "places", "preferences", "projects", "rituals", "routines",
	"stressors", "systems", "work",
];
export const TYPES = ["anchor", "canon", "daily", "resolved", "roleplay", "weekly"];

// The types write_memory may set. A deliberate subset of TYPES: the bedtime
// writer owns `daily`/`weekly` snapshots, and `roleplay` scene context is
// authored deliberately — neither belongs to a fact Jay saves mid-conversation.
const WRITE_TYPES = ["anchor", "canon", "resolved"];

/**
 * What search_tools says it can find: one line per corner of the house, each
 * room's own from the manifest (rooms.ts) and the house's two here, in places
 * that are pinned. Put together it reads exactly as it did when it was one long
 * string, and test/proof holds it to that: the prompt cache depends on it.
 */
const HOUSE_LINES = [
	{ place: 2, text: " full memory rosters;" },
	{ place: 5, text: " Notion{+notion_holds} (search, read/create/update pages, query databases{+notion_does});" },
];

const whatItFinds = () =>
	[...HOUSE_LINES, ...roomLines(HOUSE)]
		.sort((a, b) => a.place - b.place)
		.map((l) => filled(HOUSE, l.text))
		.join("");

/** The tools that belong to the house, not to a room. They come first. */
const HOUSE_TOOLS: ToolEntry[] = [
	{
		resident: true,
		definition: {
			name: "search_tools",
			description:
				`Load a capability you don't currently hold. Domains that exist:${whatItFinds()} Say plainly what you're trying to do; you'll get back the tools that can do it, then call the one you need.`,
			input_schema: {
				type: "object",
				properties: {
					need: {
						type: "string",
						description: "Plain language: what you're trying to do.",
					},
				},
				required: ["need"],
			},
		},
		// Normally intercepted by runBrain (loading a tool means growing the
		// loop's activeTools, which only runBrain holds). This direct path exists
		// so a stray dispatch still answers sensibly instead of erroring.
		execute: async (_env, _supabase, input) => {
			const need = String(input.need ?? "").trim();
			const matches = searchTools(need);
			return matches.length ? ok(shortlistMessage(matches)) : err(noMatchMessage(need));
		},
	},
	{
		resident: true,
		definition: {
			name: "write_memory",
			description:
				"Save a durable fact worth remembering long-term — about {user}, about the two of you, the dynamic, {their} people, {their} patterns, the shape of {their} work and life. The test: would future-you be worse at being {their} {companion_role} for not knowing this? If a fact you already hold has changed, this updates it rather than duplicating. Do NOT save passing detail — today's mood, a single meal, the texture of one day (the bedtime writer owns the daily snapshot). Save the spine, not the colour. You don't need permission to use this, but do tell {them} plainly when you've kept something.",
			input_schema: {
				type: "object",
				properties: {
					title: {
						type: "string",
						description: "A short, specific title — the fact in a handful of words.",
					},
					content: {
						type: "string",
						description: "The memory itself, written so future-you reads it as your own knowledge.",
					},
					type: {
						type: "string",
						enum: WRITE_TYPES,
						description:
							"anchor = a definitional fact about {companion} or the two of you; canon = a definitional fact about {user}; resolved = something that was true for a while but has concluded (kept for reference, not current).",
					},
					category: {
						type: "string",
						enum: CATEGORIES,
						description: "Which subject this belongs to.",
					},
					tags: {
						type: "array",
						items: { type: "string" },
						description: "Optional extra keywords for later retrieval.",
					},
				},
				required: ["title", "content", "type", "category"],
			},
		},
		execute: (env, supabase, input) => writeMemory(env, supabase, input),
	},
	{
		resident: false,
		blurb: "{user}'s aggregated calendar — lessons, tasks, assessments, events, birthdays — for a date range.",
		keywords: [
			"calendar", "schedule", "timetable", "agenda", "events", "appointments",
			"due", "deadline", "upcoming", "date", "dates", "today", "tomorrow",
			"week", "weekend", "monday", "tuesday", "wednesday", "thursday",
			"friday", "saturday", "sunday", "lessons", "assessments", "birthday",
			"term", "holidays",
		],
		definition: {
			name: "read_calendar",
			description:
				"Read {user}'s aggregated calendar — lessons, tasks, assessments, school events, birthdays — for a date range. Use when {they} asks what's on a given day or week, what's coming up, or what's due. Pass ISO dates (YYYY-MM-DD) computed from today's date, which is given in your context. end_date is optional and defaults to start_date (a single day).",
			input_schema: {
				type: "object",
				properties: {
					start_date: {
						type: "string",
						description: "First day of the range, YYYY-MM-DD.",
					},
					end_date: {
						type: "string",
						description: "Last day of the range, YYYY-MM-DD. Optional; defaults to start_date.",
					},
				},
				required: ["start_date"],
			},
		},
		execute: (_env, supabase, input) => readCalendar(supabase, input),
	},
	{
		resident: false,
		blurb: "The complete set of memories in one category — full rosters (colleagues, people, rituals, projects, places).",
		keywords: [
			"roster", "list", "enumerate", "all", "every", "full", "complete",
			"colleagues", "coworkers", "people", "family", "friends", "rituals",
			"routines", "projects", "places", "memories", "category",
		],
		definition: {
			name: "enumerate_memories_by_category",
			description:
				"Use when {user} asks for a complete list or roster of something — all {their} colleagues, every ritual, all {their} projects — rather than when a single relevant item would do. Ambient retrieval already surfaces individual relevant memories each turn; reach for this only when {they} wants the FULL set. Map the ask to a category: colleagues → 'work'; friends or family → 'people'; rituals → 'rituals'; projects → 'projects'; the places {they} goes → 'places'.",
			input_schema: {
				type: "object",
				properties: {
					category: {
						type: "string",
						enum: CATEGORIES,
						description: "Which category to list in full.",
					},
					type: {
						type: "string",
						enum: TYPES,
						description: "Optional: restrict to a single memory type.",
					},
					include_resolved: {
						type: "boolean",
						description: "Include resolved (worked-through) memories. Defaults to false.",
					},
				},
				required: ["category"],
			},
		},
		execute: (_env, supabase, input) => enumerateMemories(supabase, input),
	},

	// ── Notion suite (notion-tools.ts) — write, don't wreck ────────────────────
	{
		resident: false,
		blurb: "Search Notion by text — {+notion_search_for|pages and documents, anywhere in the cathedral}.",
		keywords: [
			"notion", "search", "find", "page", "pages", "school", "cathedral",
			"lookup", "locate",
		],
		definition: {
			name: "notion_search",
			description:
				"Full-text search across {user}'s whole Notion workspace (the cathedral). Returns matching pages with their area and page_id — feed a page_id to notion_read_page to actually read one.{+notes_elsewhere}",
			input_schema: {
				type: "object",
				properties: {
					query: { type: "string", description: "What to search for." },
				},
				required: ["query"],
			},
		},
		execute: async (env, _supabase, input) =>
			ok(await notionSearchTool(env, String(input.query ?? ""))),
	},
	{
		resident: false,
		private: true,
		blurb: "Read a Notion page — properties and content — by page_id.",
		keywords: ["notion", "read", "open", "page", "content", "fetch", "view"],
		definition: {
			name: "notion_read_page",
			description:
				"Fetch one Notion page in full: its properties and its content rendered as text. Needs a page_id — get one from notion_search or notion_query_database. Long pages are truncated.",
			input_schema: {
				type: "object",
				properties: {
					page_id: { type: "string", description: "The Notion page id (with or without dashes)." },
				},
				required: ["page_id"],
			},
		},
		execute: async (env, _supabase, input) =>
			ok(await readNotionPage(env, String(input.page_id ?? ""))),
	},
	{
		resident: false,
		private: true,
		makes: true,
		blurb: "Create a new Notion page under a parent page or database, with markdown content.",
		keywords: [
			"notion", "create", "new", "page", "write", "add", "school",
		],
		definition: {
			name: "notion_create_page",
			description:
				"Create a Notion page{+write_notes_elsewhere}. Pass exactly ONE parent: parent_page_id (a normal page; title required) or parent_data_source_id (a database; pass properties matching its schema — query a sibling row first if unsure; a plain title is auto-mapped to the database's title property). content is markdown (headings, lists, quotes, code). This creates only — nothing here can delete.",
			input_schema: {
				type: "object",
				properties: {
					parent_page_id: { type: "string", description: "Parent page id — for a page under a page." },
					parent_data_source_id: { type: "string", description: "Data source id — for a row in a database." },
					title: { type: "string", description: "The page title." },
					content: { type: "string", description: "Optional markdown body." },
					properties: {
						type: "object",
						description: "For database rows: Notion API property values matching the schema.",
					},
				},
			},
		},
		execute: async (env, _supabase, input) =>
			ok(await createNotionPage(env, input as CreatePageInput)),
	},
	{
		resident: false,
		private: true,
		blurb: "Update a Notion page: set properties, append markdown content, or archive (the ceiling — never delete).",
		keywords: [
			"notion", "update", "edit", "append", "change", "modify", "archive",
			"properties", "page",
		],
		definition: {
			name: "notion_update_page",
			description:
				"Update an existing Notion page: set properties (Notion API property values), append_content (markdown, added to the end), and/or archive (true archives, false restores — archiving is the most destructive thing you can do; nothing hard-deletes). Pass at least one.",
			input_schema: {
				type: "object",
				properties: {
					page_id: { type: "string", description: "The page to update." },
					properties: { type: "object", description: "Property values to set (Notion API shapes)." },
					append_content: { type: "string", description: "Markdown to append to the page body." },
					archive: { type: "boolean", description: "true = archive, false = restore." },
				},
				required: ["page_id"],
			},
		},
		execute: async (env, _supabase, input) =>
			ok(await updateNotionPage(env, input as unknown as UpdatePageInput)),
	},
	{
		resident: false,
		blurb: "Query a Notion database (data source) with filters/sorts — structured rows back. The right tool for reading {+notion_rows|tasks} (by date, status, etc.).",
		keywords: [
			"notion", "database", "query", "rows", "table", "filter", "sort",
			"data", "source", "records", "tasks",
			"list", "recent", "latest",
		],
		definition: {
			name: "notion_query_database",
			description:
				"Query a Notion data source for rows. filter and sorts use Notion API query syntax (e.g. filter: {property: 'Status', status: {equals: 'Not started'}}); omit them for the newest rows. Returns each row's title, a compact property summary, and its page_id.{known_sources}",
			input_schema: {
				type: "object",
				properties: {
					data_source_id: { type: "string", description: "The data source to query." },
					filter: { type: "object", description: "Optional Notion API filter object." },
					sorts: { type: "array", description: "Optional Notion API sorts array." },
					page_size: { type: "number", description: "Rows to return, 1–25. Default 10." },
				},
				required: ["data_source_id"],
			},
		},
		execute: async (env, _supabase, input) =>
			ok(await queryNotionDataSource(env, input as unknown as QueryInput)),
	},
];

/**
 * The full catalogue: the house's own tools, then every room's, in the places
 * the manifest gives them. Resident: search_tools + write_memory. Everything
 * else is searchable.
 */
export const REGISTRY: ToolEntry[] = [...withRooms(HOUSE, HOUSE_TOOLS), ...brainTools(HOUSE)];

/** The definitions every call starts with. A fresh array — runBrain mutates its copy as searches load tools. */
export const residentDefinitions = (): ToolDefinition[] =>
	REGISTRY.filter((e) => e.resident).map((e) => e.definition);

// ── Identity + capability resolution (Haven fork, 19 Jul 2026) ────────────────
// Registry text is written in template vocabulary — {user}, {companion},
// {companion_role}, {place}, plus the roster/mapping tokens below — and
// resolved per brain call against this context. On our install the resolved
// text reads exactly as the hardcoded originals did (the configured names, place and devices);
// on Haven it reads as that house is configured. The brain's method is
// untouched; its vocabulary now comes from data.

export type ToolResolutionContext = {
	profile: IdentityProfile;
	caps: CapabilityMap;
	vacuums: VacuumDef[] | null;
	mappings: WorkshopMappings | null;
	/** The Notion databases the companion knows, said this house's own way (this-house.ts). Left out: from the mappings, as before. */
	notionKnown?: string | null;
};

/**
 * Build the per-call context. Every load is tolerant: a missing roster or
 * mapping just resolves its token to nothing — a half-configured house gets
 * honest generic text, never an error in the tool block.
 */
export async function buildToolContext(
	env: Env,
	supabase: SupabaseClient,
): Promise<ToolResolutionContext> {
	const [profile, keys, vacuums, mappings, vouched, open, notionKnown] = await Promise.all([
		loadIdentityProfile(env, supabase).catch(() => NEUTRAL_PROFILE),
		// Tested-and-passed flags, not bare store presence (F7): a capability
		// whose key never passed a real test is simply not offered, so an
		// unconfigured house's brain never carries tools it can't honour.
		keyCapabilities(env, supabase),
		loadVacuumRoster(env).catch(() => null),
		loadWorkshopMappings(env).catch(() => null),
		vouchedFor(HOUSE, supabase),
		openRooms(HOUSE, supabase),
		NOTION_KNOWN ? NOTION_KNOWN(env, supabase).catch(() => "") : Promise.resolve(null),
	]);
	return {
		profile,
		caps: {
			...NO_CAPABILITIES,
			// Each room's, from the manifest: its tools' keys have passed their test, and
			// its door is open. Most need no key, because their tables are the house's own.
			...roomCapabilities(HOUSE, { ...keys, ...vouched }, open),
			notion: keys.NOTION_TOKEN,
		},
		vacuums,
		mappings,
		...(notionKnown !== null ? { notionKnown } : {}),
	};
}

const CAPABILITY_BY_TOOL = capabilityByTool(HOUSE);

/** Which capability group a tool needs, by name: the room's (rooms.ts), or the house's own. */
export function requiredCapability(name: string): Capability | null {
	if (name.startsWith("notion_")) return "notion";
	return CAPABILITY_BY_TOOL.get(name) ?? null;
}

const FLAGGED_LINES = flaggedLines(HOUSE);

/** Resolve every template token in one string against the context. */
export function resolveRegistryText(text: string, ctx: ToolResolutionContext): string {
	const vacuumNames = (ctx.vacuums ?? []).map((v) => v.name);
	const areas: string[] = [];
	for (const v of ctx.vacuums ?? []) {
		for (const a of v.areas) if (!areas.includes(a)) areas.push(a);
	}
	const mappings = ctx.mappings;
	const knownSources = typeof ctx.notionKnown === "string"
		? ctx.notionKnown
		: mappings
		? ` Known data sources — ${[...HOUSE.flatMap((r) => (r.notionSource ? [r.notionSource(mappings)] : [])), `Tasks: ${mappings.tasks_ds}`].join("; ")}.`
		: "";
	// A flagged room's line in search_tools, only while its door is open.
	let known = text;
	for (const line of FLAGGED_LINES) known = known.replaceAll(line.token, () => (ctx.caps[line.capability] ? line.text : ""));
	return resolveIdentityText(
		known
			.replaceAll("{place}", tzPlace(ctx.profile.timezone))
			.replaceAll("{vacuums_parenthetical}", vacuumNames.length ? ` (${vacuumNames.join(", ")})` : "")
			.replaceAll("{vacuum_areas_sentence}", areas.length ? ` The mapped areas: ${areas.join(", ")}.` : "")
			.replaceAll("{known_sources}", knownSources),
		ctx.profile,
	);
}

// input_schema descriptions carry tokens too ({place} on date fields), so the
// resolver walks the schema structurally — never through JSON re-encoding,
// where a resolved name containing a quote would corrupt the document.
function deepResolveStrings(value: unknown, ctx: ToolResolutionContext): unknown {
	if (typeof value === "string") return resolveRegistryText(value, ctx);
	if (Array.isArray(value)) return value.map((v) => deepResolveStrings(v, ctx));
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			out[k] = deepResolveStrings(v, ctx);
		}
		return out;
	}
	return value;
}

/** The definitions as the model sees them — every token resolved. */
export function resolveDefinitions(
	defs: ToolDefinition[],
	ctx: ToolResolutionContext,
): ToolDefinition[] {
	return defs.map((d) => ({
		name: d.name,
		description: resolveRegistryText(d.description, ctx),
		input_schema: deepResolveStrings(d.input_schema, ctx) as Record<string, unknown>,
	}));
}

// ── search_tools matching ──────────────────────────────────────────────────────
// Deliberately dumb: word overlap between the model's plain-language `need` and
// each non-resident entry's curated match surface — name, blurb, keywords. The
// full description is deliberately NOT scored: it's prose written for the model,
// and its incidental words collide ("play some music" once matched the roster
// tool through "something" in its description). No embeddings, no similarity
// floor, nothing to tune — the model makes the fine pick from the shortlist it
// gets back. If this ever returns too much, tighten SHORTLIST_MAX, not the
// algorithm.

const SHORTLIST_MAX = 5;

// Words too generic to score on. NOT stopped: "all", "every", "list" — those are
// real signals (a roster ask), not filler.
const STOPWORDS = new Set([
	"the", "and", "for", "with", "that", "this", "what", "whats", "when",
	"where", "which", "who", "how", "her", "hers", "she", "his", "him", "its",
	"are", "was", "has", "have", "had", "can", "could", "would", "should",
	"need", "want", "get", "got", "about", "from", "into", "not", "but",
	"you", "your",
]);

function matchWords(s: string): string[] {
	return s
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

// Whole-word match with cheap prefix stemming: "scheduled" finds "schedule",
// "colleagues" finds "colleague". The ≥4 guard keeps short words exact-only so
// "all" can't prefix its way into "allergy".
function wordsMatch(a: string, b: string): boolean {
	if (a === b) return true;
	if (a.length >= 4 && b.startsWith(a)) return true;
	if (b.length >= 4 && a.startsWith(b)) return true;
	return false;
}

/**
 * Non-resident entries matching `need`, best first, capped at SHORTLIST_MAX.
 * With a context (Haven fork): tools whose capability group has no key are
 * filtered out entirely — an unconfigured capability is simply not offered —
 * the match surface is resolved first (so a roster vacuum's name in a need
 * still finds the vacuum tools through the resolved blurb), and the install's own
 * names join the stopword list (the model's "Elle asks…" phrasing must not
 * skew scores toward every blurb carrying her name).
 */
export function searchTools(need: string, ctx?: ToolResolutionContext): ToolEntry[] {
	const dynamicStops = new Set(STOPWORDS);
	if (ctx) {
		for (const name of [ctx.profile.user_name, ctx.profile.companion_name]) {
			for (const w of name.toLowerCase().split(/[^a-z0-9]+/)) {
				if (w.length >= 3) {
					dynamicStops.add(w);
					dynamicStops.add(`${w}s`);
				}
			}
		}
	}
	const query = [...new Set(matchWords(need))].filter((w) => !dynamicStops.has(w));
	if (query.length === 0) return [];
	const scored: { entry: ToolEntry; score: number }[] = [];
	for (const entry of REGISTRY) {
		if (entry.resident) continue;
		const cap = requiredCapability(entry.definition.name);
		if (ctx && cap && !ctx.caps[cap]) continue;
		const blurb = entry.blurb ?? "";
		const surface = [
			...matchWords(entry.definition.name.replace(/_/g, " ")),
			...matchWords(ctx ? resolveRegistryText(blurb, ctx) : blurb),
			...(entry.keywords ?? []).map((k) => k.toLowerCase()),
		];
		let score = 0;
		for (const q of query) if (surface.some((s) => wordsMatch(q, s))) score++;
		if (score > 0) scored.push({ entry, score });
	}
	return scored
		.sort((a, b) => b.score - a.score)
		.slice(0, SHORTLIST_MAX)
		.map((s) => s.entry);
}

/** The tool_result fed back once runBrain has activated a shortlist. */
export function shortlistMessage(matches: ToolEntry[], ctx?: ToolResolutionContext): string {
	const lines = matches.map((m) => {
		const line = `- ${m.definition.name}: ${m.blurb ?? m.definition.description}`;
		return ctx ? resolveRegistryText(line, ctx) : line;
	});
	return `Now available — call the one you need:\n${lines.join("\n")}`;
}

/** Is this one's record kept to a line? (tool-record.ts) */
export const isPrivate = (name: string): boolean => !!REGISTRY.find((e) => e.definition.name === name)?.private;

/** Does this one make or send something new each time? (tool-record.ts) */
export const isMaker = (name: string): boolean => !!REGISTRY.find((e) => e.definition.name === name)?.makes;

/** The graceful is_error for a search that matched nothing. */
export function noMatchMessage(need: string): string {
	return `No tool matches "${need}" — that capability isn't built yet. Answer with what you already know, and say plainly if something's out of reach.`;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

type MemRow = { title: string; content: string; type: string };

async function enumerateMemories(
	supabase: SupabaseClient,
	input: Record<string, unknown>,
): Promise<ToolResult> {
	const category = String(input.category ?? "");
	if (!CATEGORIES.includes(category)) {
		return err(`Unknown category "${category}". Valid: ${CATEGORIES.join(", ")}.`);
	}
	const type = input.type != null ? String(input.type) : null;
	if (type && !TYPES.includes(type)) {
		return err(`Unknown type "${type}". Valid: ${TYPES.join(", ")}.`);
	}
	const includeResolved = input.include_resolved === true;

	// No `core` filter: enumeration wants the complete set, core and non-core
	// alike. Resolved is excluded unless explicitly asked for.
	let q = supabase
		.from("memories")
		.select("title, content, type")
		.eq("active", true)
		.eq("category", category);
	if (type) q = q.eq("type", type);
	if (!includeResolved) q = q.neq("type", "resolved");

	const { data, error } = await q.order("title");
	if (error) return err(error.message);

	const rows = (data ?? []) as MemRow[];
	if (rows.length === 0) return ok(`No memories in category "${category}".`);
	const lines = rows.map((r) => `- (${r.type}) ${r.title}: ${r.content}`);
	return ok(`${rows.length} in "${category}":\n${lines.join("\n")}`);
}

type CalRow = {
	title: string;
	kind: string;
	course: string | null;
	starts_at: string | null;
	ends_at?: string | null;
	due_at: string | null;
	is_datetime: boolean;
	status: string | null;
	url: string | null;
};

function formatWhen(r: CalRow): string {
	const iso = r.starts_at ?? r.due_at;
	if (!iso) return "undated";
	const opts: Intl.DateTimeFormatOptions = r.is_datetime
		? { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }
		: { weekday: "short", day: "numeric", month: "short" };
	return houseFormat(opts, "en-GB").format(new Date(iso));
}

// When a row runs past its start day, the end to show beside the start, else
// null. read_calendar returns a row for every day it covers, so a Mon–Fri
// event read on the Wednesday has to say it runs to Friday or it reads as
// Monday's. Same rules as the database function: an all-day ends_at is the
// inclusive last day; a timed one counts the last instant before it ends.
function formatUntil(r: CalRow): string | null {
	if (!r.starts_at || !r.ends_at) return null;
	const end = Date.parse(r.ends_at);
	if (Number.isNaN(end)) return null;
	const lastDay = dayOf(r.is_datetime ? end - 1 : end);
	if (lastDay <= dayOf(Date.parse(r.starts_at))) return null;
	return formatWhen({ ...r, starts_at: r.ends_at });
}

export function formatCalRow(r: CalRow): string {
	let line = `- ${r.title} [${r.kind}]`;
	if (r.course) line += ` (${r.course})`;
	line += ` — ${formatWhen(r)}`;
	const until = formatUntil(r);
	if (until) line += ` → ${until}`;
	if (r.due_at && r.due_at !== r.starts_at) {
		line += `, due ${formatWhen({ ...r, starts_at: r.due_at, is_datetime: false })}`;
	}
	if (r.status) line += `, ${r.status}`;
	if (r.url) line += ` ${r.url}`;
	return line;
}

async function readCalendar(
	supabase: SupabaseClient,
	input: Record<string, unknown>,
): Promise<ToolResult> {
	const start = String(input.start_date ?? "");
	const end = input.end_date != null ? String(input.end_date) : start;
	if (!ISO_DATE.test(start) || !ISO_DATE.test(end)) {
		return err("Dates must be ISO format YYYY-MM-DD.");
	}

	// The dates are house days and read_calendar reads them as house days (and
	// returns a row for every day it covers), so they go through as asked.
	const { data, error } = await supabase.rpc("read_calendar", {
		start_date: start,
		end_date: end,
	});
	if (error) return err(error.message);

	const rows = (data ?? []) as CalRow[];
	if (rows.length === 0) {
		return ok(`Nothing on the calendar between ${start} and ${end}.`);
	}
	const lines = rows.map(formatCalRow);
	return ok(`${rows.length} entries (${start} → ${end}):\n${lines.join("\n")}`);
}

// The single nearest active same-category memory, gate-free — see the
// match_memory_for_dedup migration for why this can't reuse match_memories.
type DedupRow = {
	id: string;
	type: string;
	core: boolean;
	active: boolean;
	title: string;
	content: string;
	tags: string[] | null;
	similarity: number;
	// The twin's row version at read time — the optimistic-lock key for the
	// reconcile UPDATE, so two Jays merging the same fact can't silently lose one.
	updated_at: string;
};

// The confirm step's verdict: are the two memories the same underlying fact, and
// if so, the reconciled (merged, current) content AND the best title for it.
type MemoryJudgment = {
	same_fact: boolean;
	reconciled_content?: string;
	reconciled_title?: string;
};

/**
 * The merge decision the embedding only NOMINATES. A cheap, separate Haiku call
 * (NOT the Front Room brain — same lightweight pattern as the mail room's title
 * suggester) decides whether a nominated twin is truly the same fact, and if so
 * reconciles old + new into the current truth rather than overwriting. Model-
 * agnostic: this holds whatever embedder we run. Throws on any failure so the
 * caller falls back to INSERT — a confirm failure can never touch an existing row.
 */
async function confirmSameFact(
	env: Env,
	incoming: { title: string; content: string },
	existing: { title: string; content: string },
): Promise<MemoryJudgment> {
	const anthropicKey = await getSecret(env, "ANTHROPIC_API_KEY");
	const res = await fetchWithTimeout("https://api.anthropic.com/v1/messages", {
		method: "POST",
		headers: {
			"x-api-key": anthropicKey,
			"anthropic-version": "2023-06-01",
			"content-type": "application/json",
		},
		body: JSON.stringify({
			model: "claude-haiku-4-5-20251001",
			max_tokens: 1024,
			system:
				"You decide whether two saved memories are the SAME underlying fact or DIFFERENT facts. Same fact = they describe the same thing about the same subject, even if worded differently or one carries an updated detail. Different facts = different subjects, or facts that can both be true at once (two different colleagues; a drink preference vs a food preference; a person vs that person's pet). Be conservative: if they are not clearly the same fact, answer different. Only when they are the same fact, reconcile them into one up-to-date statement that preserves every detail from both and prefers the newer wording where they genuinely conflict. Also choose the clearest, most representative TITLE for the merged fact: prefer whichever input title best describes the combined content; if the merged row broadens to cover more than one input describes, title it for the broader fact, not the newest detail; synthesize a fresh title only if neither input fits; and never narrow a general row down to its newest addition. Record your decision with the record_judgment tool.",
			messages: [
				{
					role: "user",
					content: `EXISTING memory:\nTitle: ${existing.title}\nContent: ${existing.content}\n\nINCOMING memory:\nTitle: ${incoming.title}\nContent: ${incoming.content}`,
				},
			],
			tools: [
				{
					name: "record_judgment",
					description:
						"Record whether the two memories are the same underlying fact, and if so the reconciled content and title.",
					input_schema: {
						type: "object",
						properties: {
							same_fact: {
								type: "boolean",
								description: "True only if the two memories are the same underlying fact.",
							},
							reconciled_content: {
								type: "string",
								description:
									"Required when same_fact is true: the single merged statement, preserving every detail from both and preferring the newer where they conflict.",
							},
							reconciled_title: {
								type: "string",
								description:
									"Required when same_fact is true: the clearest title for the merged fact — titled for the broader fact, never narrowed to its newest addition.",
							},
						},
						required: ["same_fact"],
					},
				},
			],
			tool_choice: { type: "tool", name: "record_judgment" },
		}),
	}, { service: "anthropic" });
	if (!res.ok) throw new Error(`confirm ${res.status}: ${await res.text()}`);
	const data = (await res.json()) as {
		content?: { type: string; input?: MemoryJudgment }[];
	};
	const block = (data.content ?? []).find((b) => b.type === "tool_use");
	if (!block?.input || typeof block.input.same_fact !== "boolean") {
		throw new Error("confirm returned no usable judgment");
	}
	return block.input;
}

/**
 * write_memory — the one tool on this loop that is not read-only. Its bounds are
 * exact and enforced here: it may only INSERT a new memory, or UPDATE the
 * content/title/tags/embedding of a near-duplicate it found. It never sets
 * `core`, never toggles `active`, never transitions `type`, never deletes, and
 * never touches another table. Best-effort like the rest: any failure returns
 * is_error and costs Jay nothing.
 */
async function writeMemory(
	env: Env,
	supabase: SupabaseClient,
	input: Record<string, unknown>,
): Promise<ToolResult> {
	const title = String(input.title ?? "").trim();
	const content = String(input.content ?? "").trim();
	const type = String(input.type ?? "");
	const category = String(input.category ?? "");
	if (!title) return err("A memory needs a title.");
	if (!content) return err("A memory needs content.");
	if (!WRITE_TYPES.includes(type)) {
		return err(`Type must be one of: ${WRITE_TYPES.join(", ")}.`);
	}
	if (!CATEGORIES.includes(category)) {
		return err(`Unknown category "${category}". Valid: ${CATEGORIES.join(", ")}.`);
	}
	// Normalise tags to a clean string[] (drop blanks/dupes); optional.
	const rawTags = Array.isArray(input.tags) ? input.tags : [];
	const tags = [...new Set(rawTags.map((t) => String(t).trim()).filter(Boolean))];

	// Embed FIRST, on the same `title\ncontent` shape the backfill used (see the
	// embed Edge Function) so this row sits in the same space as every other. If
	// the embed fails we abort before writing anything — no blind, unembedded row
	// ever enters the table.
	let embedding: number[];
	try {
		embedding = await embedText(env, `${title}\n${content}`.trim());
	} catch (e) {
		return err(`Couldn't embed the memory, so I didn't save it: ${e instanceof Error ? e.message : String(e)}`);
	}

	// Dedup: nearest active same-category memory, no taxonomy gates.
	const { data: matches, error: matchErr } = await supabase
		.rpc("match_memory_for_dedup", {
			query_embedding: embedding,
			target_category: category,
		})
		.select("id, type, core, active, title, content, tags, similarity, updated_at");
	if (matchErr) return err(`Dedup lookup failed: ${matchErr.message}`);

	const twin = ((matches ?? []) as DedupRow[])[0];

	// The INSERT path — the safe default everywhere below. A new non-core, active
	// row, embedded inline on the incoming text. core is always false (spine
	// promotion stays Elle's). Reused as the fallback whenever a merge can't be
	// made safely, so destruction is impossible by construction.
	const insertNew = async (): Promise<ToolResult> => {
		const { error: insErr } = await supabase.from("memories").insert({
			type,
			category,
			title,
			content,
			core: false,
			active: true,
			tags,
			embedding: JSON.stringify(embedding),
		});
		if (insErr) return err(`Save failed: ${insErr.message}`);
		return ok(JSON.stringify({ action: "created", title, type, category }));
	};

	// The embedding only NOMINATES — it does not decide. Below the loose
	// nomination floor there's no plausible twin, so this is simply a new fact.
	const nominated =
		twin != null && twin.similarity >= RETRIEVAL_CONFIG.memoryNominationThreshold;
	if (!nominated) return insertNew();

	// A plausible twin was nominated; the Haiku confirm makes the real call.
	// Best-effort: if it errors or returns nothing usable, fall back to INSERT —
	// never touch the existing row on a confirm failure.
	let judgment: MemoryJudgment;
	try {
		judgment = await confirmSameFact(
			env,
			{ title, content },
			{ title: twin.title, content: twin.content },
		);
	} catch {
		return insertNew();
	}

	// A false embedding match — different facts that merely scored close. Insert
	// separately; the original is untouched. A bad nomination now costs nothing.
	if (!judgment.same_fact) return insertNew();

	// Same fact. If the twin is core, the wall holds: it's already in the always-on
	// spine, so we neither modify the core row nor insert a duplicate of it. A real
	// *change* to a spine fact is a curation edit for Elle.
	if (twin.core) {
		return ok(
			JSON.stringify({
				action: "already_core",
				title: twin.title,
				note: named("Already in your always-on spine; left unchanged. If it's genuinely changed, that's a core edit for {user}."),
			}),
		);
	}

	// The wall also covers `resolved`: a concluded memory is not a valid
	// auto-reconcile target. If a current fact matches one, the subject has become
	// current again — so leave the resolved row untouched and capture the fact as a
	// fresh active row instead. (Honours the memory-refresh "resolved untouched"
	// guardrail; sound for brain writes too.)
	if (twin.type === "resolved") return insertNew();

	// Same fact, non-core, not resolved → a real reconciliation, not an overwrite. The confirm
	// step merged old + new into the current truth; store that, re-embedded on the
	// reconciled text, with tags unioned. Preserve id / core / active / type by not
	// setting them. If the re-embed fails, fall back to INSERT so we never leave a
	// row whose vector is stale against its content — original still untouched.
	const reconciled = (judgment.reconciled_content ?? "").trim() || content;
	// The confirm step also picks the best title for the merged fact — it can keep
	// the incoming title (the best of the three, often), keep the existing one, or synthesize. We
	// embed and store that. Fall back to the EXISTING title, never the incoming
	// one, if it returned none: that's the safe, non-narrowing default. (28 Jun
	// fix: blindly taking the incoming title narrowed a collection row to its
	// newest member and buried the appearance row under a lore title.)
	const reconciledTitle = (judgment.reconciled_title ?? "").trim() || twin.title;
	let reconciledEmbedding: number[];
	try {
		reconciledEmbedding = await embedText(env, `${reconciledTitle}\n${reconciled}`.trim());
	} catch {
		return insertNew();
	}
	const mergedTags = [...new Set([...(twin.tags ?? []), ...tags])];
	const { data: updated, error: upErr } = await supabase
		.from("memories")
		.update({
			title: reconciledTitle,
			content: reconciled,
			tags: mergedTags,
			embedding: JSON.stringify(reconciledEmbedding),
			updated_at: new Date().toISOString(),
		})
		.eq("id", twin.id)
		// Optimistic lock: only merge if the twin hasn't changed since we read it.
		.eq("updated_at", twin.updated_at)
		.select("id");
	if (upErr) return err(`Update failed: ${upErr.message}`);
	// Zero rows updated → the other Jay reconciled this same twin in our window.
	// Don't clobber their merge; capture ours as a fresh row instead. A duplicate
	// Elle can tidy beats a silently lost merge — the module's own doctrine.
	if (!updated || updated.length === 0) return insertNew();
	return ok(JSON.stringify({ action: "reconciled", title: reconciledTitle, type: twin.type, category }));
}

/**
 * Run one tool call, dispatched through the registry. Never throws — any
 * failure becomes an is_error result so the model can recover and still answer.
 */
export async function runTool(
	env: Env,
	supabase: SupabaseClient,
	name: string,
	input: Record<string, unknown>,
	extras?: ToolExtras,
): Promise<ToolResult> {
	const entry = REGISTRY.find((e) => e.definition.name === name);
	if (!entry) return err(`Unknown tool "${name}".`);
	try {
		return await entry.execute(env, supabase, input, extras);
	} catch (e) {
		return err(`Tool "${name}" failed: ${e instanceof Error ? e.message : String(e)}`);
	}
}
