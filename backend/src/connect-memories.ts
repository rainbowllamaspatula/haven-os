/**
 * Memories at the door an AI app comes in by (connect-door.ts). They're shared one
 * topic at a time, every topic starts unticked, and the app can only read them.
 *
 * Archived memories, finished ones and roleplay stay home whatever is ticked, and so
 * would a kind of memory that isn't written down here.
 */
import { dayOf } from "../../shared/place";
import type { RoomTool } from "./room-code";

/** What a memory can be filed under (CATEGORIES in tools.ts; a test holds the two together), and what tends to be in it. */
export const TOPICS: readonly { id: string; what: string }[] = [
	{ id: "dynamic", what: "How you and your companion are together." },
	{ id: "general", what: "Whatever doesn't fit another topic." },
	{ id: "health", what: "Your body, your mind and how you've been." },
	{ id: "identity", what: "Who you are, and who your companion is." },
	{ id: "leisure", what: "What you do for fun." },
	{ id: "lore", what: "Your shared stories and inside jokes." },
	{ id: "patterns", what: "What your companion has noticed about you." },
	{ id: "people", what: "Family, friends and others you talk about." },
	{ id: "places", what: "Where you live, and where you go." },
	{ id: "preferences", what: "What you like, and what you don't." },
	{ id: "projects", what: "What you're working on." },
	{ id: "rituals", what: "The little things you two always do." },
	{ id: "routines", what: "How your days usually go." },
	{ id: "stressors", what: "What worries you, or wears you out." },
	{ id: "systems", what: "How you keep your life organised." },
	{ id: "work", what: "Your job, and the people there." },
];

const KINDS = ["anchor", "canon", "daily", "weekly"];
const AT_ONCE = 30;

export const MEMORIES_READ = "memories_read";

/** The one tool, made for the topics that are ticked right now. It never asks the database for another. */
export function memoriesTool(ticked: readonly string[]): RoomTool {
	return {
		name: MEMORIES_READ,
		blurb: "What {companion} remembers, in the topics {user} shares.",
		keywords: [],
		description:
			"Read what {companion}, {user}'s companion at home in {house}, remembers. Only the topics {user} chose to share are here: ask with none to look through all of them, newest first. {companion} wrote these, so \"I\" in a memory is {companion}, not you. They're private notes about {user}'s life: use what helps with what {user} asked, and leave the rest unsaid. Reading only: nothing here can add, change or remove a memory.",
		input_schema: {
			type: "object",
			properties: {
				topic: { type: "string", enum: [...ticked], description: "Optional: only memories filed under this." },
				words: { type: "string", description: "Optional: only memories with all of these words in them. One or two plain words find more than a sentence." },
				page: { type: "number", description: `Optional: ${AT_ONCE} memories come at a time. 2 is the next ${AT_ONCE}, and so on.` },
			},
		},
		run: async (_env, db, input) => {
			const topic = typeof input.topic === "string" ? input.topic.trim().toLowerCase() : "";
			if (topic && !ticked.includes(topic)) return `Nothing is shared under "${topic}". Shared: ${ticked.join(", ")}.`;
			const page = Math.min(Math.max(Math.trunc(Number(input.page)) || 1, 1), 1000);

			let asked = db.from("memories").select("title, content, category, entry_date, updated_at").eq("active", true).in("type", KINDS).in("category", topic ? [topic] : [...ticked]);
			// Letters and numbers only: the rest means something to the database.
			const words = (typeof input.words === "string" ? input.words : "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean).slice(0, 6);
			for (const word of words) asked = asked.or(`title.ilike.*${word}*,content.ilike.*${word}*`);

			const from = (page - 1) * AT_ONCE;
			// One more than is shown says whether there's another page.
			const { data, error } = await asked.order("updated_at", { ascending: false }).order("id").range(from, from + AT_ONCE);
			if (error) throw new Error(`Couldn't read the memories: ${error.message}`);
			const rows = (data ?? []) as { title: string; content: string; category: string; entry_date: string | null; updated_at: string }[];
			return JSON.stringify({
				topics_shared: ticked,
				memories: rows.slice(0, AT_ONCE).map((m) => ({ title: m.title, memory: m.content, topic: m.category, date: m.entry_date ?? dayOf(m.updated_at) })),
				...(rows.length > AT_ONCE ? { more: `Ask for page ${page + 1}.` } : {}),
			});
		},
	};
}
