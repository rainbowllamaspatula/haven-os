import { describe, expect, it } from "vitest";
import { toAnthropicMessages } from "../src/index";
import { HOUSE } from "../src/rooms";
import { toolSetsOf } from "../src/room-code";
import { REGISTRY, isMaker, isPrivate, shortlistMessage } from "../src/tools";
import { RECORD, foundRecord, hasRecords, keyOf, readRecord, recordOf, replay, wordsOnly, type Round } from "../src/tool-record";

// What he did, kept with his reply and shown back to him (tool-record.ts). What
// the whole message to Claude looks like is photographed in proof/request.spec.ts.

const ok = (content: string) => ({ content, is_error: false });
const add = (label: string): Round[] => [{ calls: [recordOf("kitchen_list", { action: "add", label }, ok(`Added ${label}. ${"x".repeat(900)}`))] }];
type Blocks = { type: string; text?: string; input?: Record<string, unknown>; content?: string; tool_use_id?: string; id?: string }[];
const results = (ms: { content: unknown }[]) => ms.flatMap((m) => (Array.isArray(m.content) ? (m.content as Blocks).filter((b) => b.type === "tool_result") : []));

describe("what's written down", () => {
	it("the tool, what he asked, and what came back", () => {
		expect(recordOf("create_task", { title: "Bins" }, ok("Added."))).toEqual({ tool: "create_task", input: { title: "Bins" }, result: "Added." });
	});

	it("says so when it failed", () => {
		expect(recordOf("ha_turn_off", {}, { content: "No answer.", is_error: true })).toMatchObject({ result: "No answer.", failed: true });
	});

	it("cuts long results, and long things he passed, however deep they are", () => {
		const r = recordOf("notes", { page: { body: ["why ".repeat(1200)] } }, ok("z".repeat(9000)));
		expect(r.result.length).toBeLessThan(RECORD.result + 100);
		expect(JSON.stringify(r.input).length).toBeLessThan(RECORD.input + 100);
		expect(r.result).toContain("… (shortened in this note only: you read all of it at the time)");
		expect(JSON.stringify(r.input)).toContain("… (shortened in this note only: you sent all of it, 1,200 words)");
	});

	it("cut a second time, it still says how long it really was, once", () => {
		const r = recordOf("create_page", { body: "why ".repeat(1200) }, ok("z".repeat(9000)));
		const old = JSON.stringify(replay([{ calls: [r] }], "Done.", { full: false, id: "1" }));
		expect(old.match(/shortened in this note only/g)).toHaveLength(2);
		expect(old).toContain("sent all of it, 1,200 words");
		expect(old).toContain("read all of it at the time");
		expect(old.length).toBeLessThan(900);
	});

	it("never keeps a picture", () => {
		const r = recordOf("view_gallery", {}, { is_error: false, content: [{ type: "text", text: "The boat" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }] });
		expect(r.result).toBe("The boat\n[a picture, which you saw at the time; this note leaves it out]");
	});

	it("something private: that it happened, never what was in it", () => {
		const r = recordOf("mail_read", { id: "m1" }, ok("Dear Alex, the secret is 1234."), true);
		expect(r.private).toBe(true);
		expect(r.input).toEqual({ id: "m1" });
		expect(JSON.stringify(r)).not.toContain("1234");
	});

	it("something private that he wrote: only how it starts", () => {
		const r = recordOf("write_journal_entry", { title: "Low tide", content: `We walked. ${"a".repeat(3000)}` }, ok("the whole entry again"), true);
		expect(JSON.stringify(r)).not.toContain("the whole entry again");
		expect((r.input.content as string).length).toBeLessThan(RECORD.lineInput + 100);
		expect(r.input.title).toBe("Low tide");
	});
});

describe("which tools are private", () => {
	it("the journal, and reading a Notion page", () => {
		for (const name of ["write_journal_entry", "notion_read_page"]) expect([name, isPrivate(name)]).toEqual([name, true]);
		for (const name of ["kitchen_list", "create_task", "ha_turn_off", "view_gallery", "birthday_save", "search_tools", "write_memory"]) expect([name, isPrivate(name)]).toEqual([name, false]);
	});

	it("every name a room gives is one of its own tools", () => {
		const real = new Set(REGISTRY.map((e) => e.definition.name));
		for (const set of toolSetsOf(HOUSE)) {
			const own = new Set("entries" in set ? set.entries.map((e) => e.definition.name) : set.tools.map((x) => x.name));
			for (const n of [...(Array.isArray(set.private) ? set.private : []), ...(set.makes ?? [])]) expect([n, own.has(n) && real.has(n)]).toEqual([n, true]);
		}
	});
});

describe("which tools wait before doing exactly the same again", () => {
	it("those that make or send something, and none that are fine to do twice", () => {
		for (const name of ["create_task", "birthday_save", "write_journal_entry", "noticeboard_pin", "generate_image", "send_voice_note", "kitchen_recipe_save", "kitchen_stock", "kitchen_log", "notion_create_page"]) expect([name, isMaker(name)]).toEqual([name, true]);
		for (const name of ["ha_turn_off", "ha_turn_on", "kitchen_list", "birthday_list", "search_tools", "write_memory", "view_gallery"]) expect([name, isMaker(name)]).toEqual([name, false]);
	});

	it("the same thing written a little differently is the same; anything else isn't", () => {
		const a = keyOf("create_task", { title: "Ring the dentist", due: "2026-12-21", tags: ["a"] });
		expect(keyOf("create_task", { tags: ["A"], due: "2026-12-21", title: " ring the  Dentist", notes: "" })).toBe(a);
		expect(keyOf("create_task", { title: "Ring the dentist", due: "2026-12-22", tags: ["a"] })).not.toBe(a);
		expect(keyOf("create_project", { title: "Ring the dentist", due: "2026-12-21", tags: ["a"] })).not.toBe(a);
	});
});

describe("a saved record, read back", () => {
	it("anything that isn't one is no record at all", () => {
		for (const bad of [undefined, null, "x", {}, [1], [{}], [{ calls: [{}] }], [{ calls: [{ tool: "a b", input: {}, result: "" }] }], [{ calls: [{ tool: "x", input: [], result: "" }] }], [{ said: 3, calls: [] }]]) expect(readRecord(bad)).toBeUndefined();
		expect(readRecord([])).toEqual([]);
		expect(readRecord(add("Bread"))).toEqual(add("Bread"));
	});
});

describe("shown back to him", () => {
	it("what he said first isn't said twice", () => {
		const out = replay([{ said: "On it.", calls: add("Bread")[0].calls }], "On it.\n\nDone.", { full: true, id: "1" });
		expect(out.map((m) => m.role)).toEqual(["assistant", "user", "assistant"]);
		expect((out[0].content as Blocks)[0]).toEqual({ type: "text", text: "On it." });
		expect(out[2].content).toBe("Done.");
	});

	it("if the words don't match the record, the whole reply stands", () => {
		expect(replay([{ said: "Something else.", calls: add("Bread")[0].calls }], "On it. Done.", { full: true, id: "1" }).at(-1)!.content).toBe("On it. Done.");
	});

	it("every use has its answer straight after it, under the same id", () => {
		const out = replay([{ calls: [...add("Bread")[0].calls, ...add("Milk")[0].calls] }, ...add("Eggs")], "Done.", { full: true, id: "7" });
		for (let i = 0; i < out.length - 1; i += 2) {
			const uses = (out[i].content as Blocks).filter((b) => b.type === "tool_use").map((b) => b.id);
			expect((out[i + 1].content as Blocks).map((b) => b.tool_use_id)).toEqual(uses);
		}
		expect(new Set(results(out).map((b) => b.tool_use_id)).size).toBe(3);
	});

	it("whole results up to a reply's share, then lines", () => {
		const big: Round[] = [{ calls: ["a", "b", "c", "d"].map((l) => recordOf("kitchen_list", { label: l }, ok(l.repeat(2000)))) }];
		const sizes = results(replay(big, "Done.", { full: true, id: "1" })).map((b) => b.content!.length);
		expect(sizes.slice(0, 2).every((n) => n >= 2000)).toBe(true);
		expect(sizes[3]).toBeLessThan(300);
	});

	it("the newest three replies that used tools are whole, the older ones are lines", () => {
		const history = ["1", "2", "3", "4", "5"].flatMap((n) => [
			{ from: "elle" as const, text: `add ${n}` },
			{ from: "jay" as const, text: `${n} is on.`, did: add(n) },
			{ from: "elle" as const, text: "ta" },
			{ from: "jay" as const, text: "any time", did: [] },
		]);
		const sizes = results(toAnthropicMessages([...history, { from: "elle", text: "what did you do?" }], 30)).map((b) => b.content!.length);
		expect(sizes.map((n) => n > 800)).toEqual([false, false, true, true, true]);
	});

	it("only looking for a tool doesn't use up one of the three", () => {
		const looked = { from: "jay" as const, text: "No such thing.", did: [{ calls: [recordOf("search_tools", { need: "a taxi" }, { content: "No tool matches.", is_error: true })] }] };
		const history = [{ from: "elle" as const, text: "add" }, { from: "jay" as const, text: "On.", did: add("1") }, ...[1, 2, 3].flatMap(() => [{ from: "elle" as const, text: "taxi" }, looked])];
		expect(results(toAnthropicMessages(history, 30))[0].content!.length).toBeGreaterThan(800);
	});

	it("a reply that used nothing is only its words, and nothing is said about records", () => {
		const out = toAnthropicMessages([{ from: "elle", text: "hi" }, { from: "jay", text: "hello", did: [] }], 10);
		expect(out).toEqual([{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }]);
	});

	it("says replies from before have no record, until the last of them is out of sight", () => {
		const old = { from: "jay" as const, text: "Done.", unrecorded: true as const };
		const history = [{ from: "elle" as const, text: "a" }, old, { from: "elle" as const, text: "b" }, { from: "jay" as const, text: "c", did: [] }];
		expect(toAnthropicMessages(history, 10)[0].content).toContain("without a record of the tools you used");
		expect(JSON.stringify(toAnthropicMessages(history, 2))).not.toContain("without a record");
	});

	it("says when the conversation goes back further than he can see, and not when it doesn't", () => {
		const history = [1, 2, 3].flatMap((n) => [{ from: "elle" as const, text: `${n}` }, { from: "jay" as const, text: "ok", did: [] }]);
		const all = JSON.stringify(toAnthropicMessages(history, 30));
		expect(all).not.toContain("goes back further");
		const cutShort = toAnthropicMessages(history, 4);
		expect(cutShort[0].content).toContain("goes back further than you can see");
		expect(cutShort[0].content).toMatch(/\n2$/);
		expect(JSON.stringify(cutShort).match(/goes back further/g)).toHaveLength(1);
	});

	it("a short line is the start of what he saw, word for word, with nothing put in front", () => {
		const short = replay([{ calls: [recordOf("create_task", { title: "Bins" }, ok("Added Bins for Monday."))] }], "Done.", { full: false, id: "1" });
		expect(results(short)[0].content).toBe("Added Bins for Monday.");
	});

	it("the tools he found are kept in the house's own words", () => {
		const said = foundRecord(shortlistMessage(REGISTRY.slice(0, 3)), ["a", "b"]);
		expect(said.split("\n")[0]).toBe(shortlistMessage(REGISTRY.slice(0, 3)).split("\n")[0]);
		expect(said).toContain("- a\n- b");
		expect(said).toContain("shortened in this note only");
	});

	it("says what the notes are for, only when there are some", () => {
		const talk = [{ from: "elle" as const, text: "hi" }, { from: "jay" as const, text: "hello", did: [] }];
		expect(JSON.stringify(toAnthropicMessages(talk, 10))).not.toContain("your own notes");
		const did = toAnthropicMessages([{ from: "elle", text: "add bread" }, { from: "jay", text: "Done.", did: add("Bread") }], 10);
		expect(did[0].content).toContain("your own notes of what you did");
	});

	it("a reply that broke off: what he'd done, beside her message", () => {
		const out = toAnthropicMessages([{ from: "elle", text: "add bread", unanswered: add("Bread") }, { from: "elle", text: "hello?" }], 10);
		expect(out.map((m) => m.role)).toEqual(["user", "assistant", "user", "user"]);
		expect((out[2].content as Blocks).at(-1)!.text).toContain("broke off here");
	});
});

describe("words alone", () => {
	it("takes out every tool and keeps every word", () => {
		const full = [{ role: "user" as const, content: "add bread" }, ...replay([{ said: "On it.", calls: add("Bread")[0].calls }], "On it.\n\nDone.", { full: true, id: "1" })];
		expect(hasRecords(full)).toBe(true);
		const bare = wordsOnly(full);
		expect(hasRecords(bare)).toBe(false);
		expect(bare).toEqual([{ role: "user", content: "add bread" }, { role: "assistant", content: [{ type: "text", text: "On it." }] }, { role: "assistant", content: "Done." }]);
	});
});
