/**
 * Exactly what is sent to whatever does the thinking when a message comes in,
 * and what is saved afterwards. The prompt and the tools have photographs of
 * their own, so here they're only named. Like the rest of ./snapshots, a change
 * here is a question for the owner of this repo.
 *
 * Claude is a pretend one that says what the script tells it to.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import worker from "../../src/index";
import { keyOf, type Did } from "../../src/tool-record";
import { UUID, cookies, ctx, houseEnv, letGo, standStill } from "./house";

type Row = { role: "elle" | "jay"; content: string; created_at: string; metadata?: Record<string, unknown> };
type Says = { text?: string; tool?: { name: string; input: Record<string, unknown>; raw?: string } }[] | "breaks" | "refused";

const cost = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, api_calls: 1, model: "claude-opus-5-5" };
/** The house stands still at 14:10. These are written twelve hours before. */
const at = (hhmm: string, day = 13) => `2026-12-${day}T${String(Number(hhmm.slice(0, 2)) + 12).padStart(2, "0")}${hhmm.slice(2)}:00.000Z`;
const her = (content: string, created_at: string, metadata?: Record<string, unknown>): Row => ({ role: "elle", content, created_at, metadata });
const him = (content: string, created_at: string, metadata: Record<string, unknown> = { cost }): Row => ({ role: "jay", content, created_at, metadata });

/** Everything saved before he kept a record of his tools. */
const OLD: Row[] = [
	her("Put oat milk on the list please.", at("01:40")),
	him("Done. Oat milk's on there.", at("01:41")),
	her("Thank you!", at("01:50")),
	him("Any time.", at("01:51")),
];

const long = (n: number) => "The tide was out. ".repeat(Math.ceil(n / 18)).slice(0, n);

/** A conversation with one of everything a record can hold. */
const MIXED: Row[] = [
	her("Did you move the lesson?", at("08:00", 12)),
	him("I did.", at("08:01", 12)),
	her("Add oat milk to the list.", at("01:00")),
	him("On it.\n\nOat milk's on the list.", at("01:01"), {
		cost,
		did: [
			{ said: "On it.", calls: [{ tool: "search_tools", input: { need: "add to the shopping list" }, result: "Now available — call the one you need:\n- kitchen_list\n(shortened in this note only: each came with a line about what it's for. They were loaded for that reply, so search again to use one now.)" }] },
			{ calls: [{ tool: "kitchen_list", input: { action: "add", label: "Oat milk" }, result: `{"changed":{"action":"added","label":"Oat milk"},"note":"${long(400)}"}`, key: "made-up" }] },
		],
	}),
	her("How are you?", at("01:10")),
	him("Better for seeing you.", at("01:11"), { cost, did: [] }),
	her("Read me the email from school.", at("01:20")),
	him("They want the form back by Friday.", at("01:21"), { cost, did: [{ calls: [{ tool: "mail_read", input: { id: "m1" }, result: "It worked. You saw the whole answer at the time, and what you said about it then still stands. It's private, so this note leaves it out: open it again if you need the words.", private: true }] }] }),
	her("Turn the lamp off.", at("01:30")),
	him("It won't answer me. The lamp's still on.", at("01:31"), { cost, did: [{ calls: [{ tool: "ha_turn_off", input: { name: "Lamp" }, result: "The lamp didn't answer.", failed: true }] }] }),
	her("Write up the walk, and show me the new picture.", at("01:40")),
	him("Both done.", at("01:41"), {
		cost,
		did: [
			{
				calls: [
					{ tool: "notion_create_page", input: { title: "The walk", content: long(500) }, result: long(2000), key: "made-up-2" },
					{ tool: "view_gallery", input: { count: 1 }, result: "A lighthouse at dusk.\n[a picture, which you saw at the time; this note leaves it out]" },
				],
			},
		],
	}),
	her("Pin 'Bins out' on the board.", at("01:50"), { did_unanswered: [{ calls: [{ tool: "noticeboard_pin", input: { body: "Bins out" }, result: "Pinned.", key: "made-up-3" }] }] }),
	her("Are you there?", at("02:00")),
	him("Here.", at("02:01"), { cost, did: "not a record at all" }),
];

const state = { history: [] as Row[], script: [] as Says[], sent: [] as Record<string, unknown>[], list: [] as unknown[], saved: [] as unknown[], pinned: [] as string[] };

/** One answer from Claude, the way it arrives: a stream of small events. */
function stream(says: Exclude<Says, string>, n: number): Response {
	const ev = (e: Record<string, unknown>) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
	const out = [ev({ type: "message_start", message: { model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } })];
	says.forEach((b, index) => {
		out.push(ev({ type: "content_block_start", index, content_block: b.tool ? { type: "tool_use", id: `toolu_${n}_${index}`, name: b.tool.name, input: {} } : { type: "text", text: "" } }));
		out.push(ev({ type: "content_block_delta", index, delta: b.tool ? { type: "input_json_delta", partial_json: b.tool.raw ?? JSON.stringify(b.tool.input) } : { type: "text_delta", text: b.text } }));
		out.push(ev({ type: "content_block_stop", index }));
	});
	out.push(ev({ type: "message_delta", delta: { stop_reason: says.some((b) => b.tool) ? "tool_use" : "end_turn" }, usage: { output_tokens: 5 } }));
	return new Response(out.join(""), { headers: { "Content-Type": "text/event-stream" } });
}

let cookie: string;
beforeAll(async () => {
	standStill();
	cookie = (await cookies()).house;
	const house = globalThis.fetch;
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		const method = init?.method ?? (input instanceof Request ? input.method : "GET");
		if (url.host === "api.anthropic.com") {
			state.sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			const says = state.script.shift();
			if (!says) throw new Error("the script ran out");
			if (says === "breaks") return new Response("overloaded (made up)", { status: 500 });
			if (says === "refused") return new Response("messages.3.content.1: not like that (made up)", { status: 400 });
			return stream(says, state.sent.length);
		}
		if (url.host !== "db.test") return house(input, init);
		const table = url.pathname.slice("/rest/v1/".length);
		if (table === "rooms") return Response.json({ id: UUID });
		if (table === "conversations" && method === "GET") return Response.json([{ id: UUID }]);
		if (table === "prompt_versions") return Response.json({ content: "You are Robin. (made up)" });
		if (table === "noticeboard_notes" && method === "POST") {
			state.pinned.push((JSON.parse(String(init?.body)) as { body: string }).body);
			return Response.json({ id: UUID, body: state.pinned.at(-1), author: "vosjay", pinned_at: at("02:10"), seen_at: null, unpinned_at: null });
		}
		// It remembers what's put on the list, as a real one would.
		if (table === "kitchen_list" && method === "GET") return Response.json(state.list);
		if (table === "kitchen_list" && method === "POST") {
			const lines = [JSON.parse(String(init?.body)) as object].flat().map((l) => ({ id: UUID, ...l, done: false, created_at: at("02:10") }));
			state.list.push(...lines);
			return Response.json(lines);
		}
		if (table === "messages") {
			if (method === "GET") return Response.json([...state.history].reverse().map((m, i) => ({ id: `row-${state.history.length - i}`, metadata: {}, ...m })));
			const body = JSON.parse(String(init?.body)) as Row;
			state.saved.push(method === "POST" ? body : { [`${method} ${url.searchParams.get("id")}`]: body });
			if (method === "POST" && body.role === "elle") state.history.push({ ...body, created_at: at("02:10") });
			return Response.json({ id: `row-${state.history.length}`, created_at: at("02:10") });
		}
		return house(input, init);
	});
});
afterAll(letGo);

/** Say something in the Front Room and wait for the whole answer. */
async function say(history: Row[], text: string, script: Says[]) {
	state.history = [...history];
	state.script = [...script];
	state.sent = [];
	state.saved = [];
	state.pinned = [];
	state.list = [];
	const res = await worker.fetch(
		new Request("https://house.test/api/message", { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ text }) }) as never,
		houseEnv(),
		ctx,
	);
	const said = await res.text();
	return [
		`She says: ${text}`,
		...state.sent.map((b, i) => {
			const tools = (b.tools as { name: string }[]).map((t) => t.name);
			const system = (b.system as { text: string }[]).length;
			return `── to Claude, ${i + 1} ──\n${b.model}, ${system} parts of prompt, tools: ${tools.join(", ")}\n${JSON.stringify(b.messages, null, 2)}`;
		}),
		`── saved ──\n${JSON.stringify(state.saved, null, 2)}`,
		`── to her ──\n${said.trim().split("\n\n").at(-1)}`,
	].join("\n\n");
}

it("every message to Claude, word for word", async () => {
	const add = { name: "kitchen_list", input: { action: "add", label: "Bread" } };
	const out = [
		["An old conversation, and a reply that only talks", await say(OLD, "What did you do for me this morning?", [[{ text: "Let me think." }]])],
		["A conversation with one of everything, and a reply that uses tools", await say(MIXED, "Add bread too please.", [[{ text: "One moment." }, { tool: { name: "search_tools", input: { need: "shopping list" } } }], [{ tool: add }], [{ text: "Bread's on." }]])],
		["A reply that breaks off after a tool has run", await say(OLD.slice(0, 2), "Add bread too please.", [[{ tool: add }], "breaks"])],
	];
	await expect(`${out.map(([t, b]) => `████ ${t}\n\n${b}`).join("\n\n\n")}\n`).toMatchFileSnapshot("./snapshots/brain-request.txt");
});

const toolsShown = (b: Record<string, unknown>) => (JSON.stringify(b.messages).match(/"type":"tool_(use|result)"/g) ?? []).length;

it("a conversation Claude won't take with the records in it goes again as words alone", async () => {
	const out = await say(MIXED, "Hello?", ["refused", [{ text: "Hello." }]]);
	expect(state.sent).toHaveLength(2);
	expect(toolsShown(state.sent[0])).toBeGreaterThan(8);
	expect(toolsShown(state.sent[1])).toBe(0);
	expect(JSON.stringify(state.sent[1].messages)).toContain("Oat milk's on the list.");
	expect(out).toContain('"reply":"Hello."');
	expect((state.saved.at(-1) as Row).content).toBe("Hello.");
});

it("a refusal with no records in it is not asked twice", async () => {
	const out = await say(OLD, "Hello?", ["refused"]);
	expect(state.sent).toHaveLength(1);
	expect(out).toContain("Anthropic 400");
	expect(state.saved).toHaveLength(1);
});

it("the app's own history never carries what he did", async () => {
	state.history = [...MIXED];
	const res = await worker.fetch(new Request("https://house.test/api/history", { headers: { Cookie: cookie } }) as never, houseEnv(), ctx);
	const said = await res.text();
	expect(said).toContain("Oat milk's on the list.");
	for (const word of ["did", "unanswered", "unrecorded", "kitchen_list", "cost"]) expect(said).not.toContain(`"${word}"`);
});

// ── Doing the same thing twice ──────────────────────────────────────────────

const pin = (body: string) => ({ tool: { name: "noticeboard_pin", input: { body } } });
const pinnedAt = (when: string): Row[] => [
	her("Pin 'Bins out' for me.", when),
	him("Pinned.", when, { cost, did: [{ calls: [{ tool: "noticeboard_pin", input: { body: "Bins out" }, result: "Pinned it.", key: keyOf("noticeboard_pin", { body: "Bins out" }) }] }] }),
];
const lastAnswer = (n: number) => ((state.sent[n].messages as { content: { content?: string }[] }[]).at(-1)!.content[0].content ?? "") as string;
const recorded = () => ((state.saved.at(-1) as Row).metadata!.did as { calls: Did[] }[]).flatMap((r) => r.calls);

it("exactly the same again within two hours waits, and goes through if he asks twice", async () => {
	await say(pinnedAt(at("01:55")), "Pin it again, I want another.", [[pin("bins  OUT ")], [pin("Bins out")], [{ text: "Pinned again." }]]);
	expect(lastAnswer(1)).toContain("Nothing was done this time. You already did exactly this at 13:55");
	expect(lastAnswer(1)).toContain("your next words are to Alex");
	expect(lastAnswer(1)).toContain("Pinned it.");
	expect(state.pinned).toEqual(["Bins out"]);
	expect(recorded().map((c) => [!!c.held, !!c.key])).toEqual([[true, false], [false, true]]);
});

it("twice in one reply waits too, even side by side", async () => {
	await say([], "Pin 'Bins out' for me.", [[pin("Bins out"), pin("Bins out")], [{ text: "Pinned." }]]);
	expect(state.pinned).toEqual(["Bins out"]);
	expect(recorded()[1].result).toContain("a moment ago, in this same reply");
});

it("after two hours, or for something different, nothing waits", async () => {
	await say(pinnedAt(at("00:05")), "Pin it.", [[pin("Bins out")], [{ text: "Pinned." }]]);
	expect(state.pinned).toEqual(["Bins out"]);
	await say(pinnedAt(at("01:55")), "Pin the recycling.", [[pin("Recycling out")], [{ text: "Pinned." }]]);
	expect(state.pinned).toEqual(["Recycling out"]);
});

it("what he'd done before a reply broke off counts", async () => {
	const key = keyOf("noticeboard_pin", { body: "Bins out" });
	await say([her("Pin 'Bins out'.", at("02:00"), { did_unanswered: [{ calls: [{ tool: "noticeboard_pin", input: { body: "Bins out" }, result: "Pinned it.", key }] }] })], "Pin 'Bins out'.", [[pin("Bins out")], [{ text: "It's there already." }]]);
	expect(state.pinned).toEqual([]);
});

it("a call that comes through garbled isn't run with nothing filled in: he's told, and sends it again", async () => {
	await say([], "Pin 'Bins out'.", [[{ tool: { name: "noticeboard_pin", input: {}, raw: '{"body": Bins out, tonight' } }], [pin("Bins out")], [{ text: "Pinned." }]]);
	expect(lastAnswer(1)).toContain("came through garbled, so nothing was run");
	expect(state.pinned).toEqual(["Bins out"]);
	expect(recorded()[0]).toMatchObject({ failed: true, input: {} });
});

// ── Running out of turns ────────────────────────────────────────────────────

const RAN_OUT = "(I ran out of turns before I finished, so the last thing I was about to do hasn't happened. Say \"carry on\" and I'll pick it up.)";
const pins = (n: number) => Array.from({ length: n }, (_, i) => [pin(`Note ${i + 1}`)]);

it("when he runs out of turns he says so, and the call left over isn't run or recorded", async () => {
	const out = await say([], "Pin seven notes.", [...pins(6), [{ text: "One more to go." }, pin("Note 7")]]);
	expect(state.sent).toHaveLength(7);
	expect(state.pinned).toHaveLength(6);
	expect(recorded()).toHaveLength(6);
	expect((state.saved.at(-1) as Row).content).toBe(`One more to go.\n\n${RAN_OUT}`);
	// And on the screen, the same words.
	expect((JSON.parse(/^data: (.*)$/m.exec(out.split("── to her ──").at(-1)!)![1]) as { reply: string }).reply).toBe(`One more to go.\n\n${RAN_OUT}`);
});

it("even when he'd said nothing at all", async () => {
	await say([], "Pin seven notes.", pins(7));
	expect((state.saved.at(-1) as Row).content).toBe(RAN_OUT);
});

it("finishing on the very last turn is finishing", async () => {
	await say([], "Pin six notes.", [...pins(6), [{ text: "All six are up." }]]);
	expect((state.saved.at(-1) as Row).content).toBe("All six are up.");
});

it("and \"carry on\" shows him what he did and where he stopped", async () => {
	await say([], "Pin seven notes.", [...pins(6), [{ text: "One more to go." }, pin("Note 7")]]);
	const last = state.saved.at(-1) as Row;
	await say([her("Pin seven notes.", at("02:05")), him(last.content, at("02:06"), last.metadata)], "Carry on.", [[pin("Note 7")], [{ text: "That's all seven." }]]);
	expect(JSON.stringify(state.sent[0].messages)).toContain("I ran out of turns before I finished");
	expect(JSON.stringify(state.sent[0].messages)).toContain("Note 6");
	expect(state.pinned).toEqual(["Note 7"]);
});

// ── Nothing said ────────────────────────────────────────────────────────────

const savedWords = () => (state.saved.at(-1) as Row).content;

it("when he does something and says nothing, the reply doesn't sound as if it wasn't done", async () => {
	const out = await say([], "Pin 'Bins out'.", [[pin("Bins out")], []]);
	expect(state.pinned).toEqual(["Bins out"]);
	expect(savedWords()).toBe('(I finished without saying anything. Ask me "what did you just do?" and I\'ll tell you.)');
	expect(out).toContain("I finished without saying anything");
	// And when she asks, he can see it.
	const last = state.saved.at(-1) as Row;
	await say([her("Pin 'Bins out'.", at("02:05")), him(last.content, at("02:06"), last.metadata)], "What did you just do?", [[{ text: "I pinned it." }]]);
	expect(JSON.stringify(state.sent[0].messages)).toContain('"name":"noticeboard_pin"');
});

it("if he'd said something on the way, his words are enough", async () => {
	await say([], "Pin 'Bins out'.", [[{ text: "Pinning it." }, pin("Bins out")], []]);
	expect(savedWords()).toBe("Pinning it.");
});

it("if he only looked for a tool, or did nothing, she's asked to say it again", async () => {
	for (const script of [[[]], [[{ tool: { name: "search_tools", input: { need: "shopping list" } } }], []]] as Says[][]) {
		await say([], "Hello?", script);
		expect(savedWords()).toContain("say that again?");
	}
});
