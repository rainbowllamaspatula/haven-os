/**
 * Remembering what he did (20 Dec 2026).
 *
 * While he answers, he sees every tool he uses and what came back. Only his
 * words used to be saved, so on the next message he had no sign that anything
 * had been done, and said so. Now each reply is saved with a record of its
 * tools (messages.metadata.did), and the record goes back to Claude on the
 * next message in the shape Claude knows: tools used, and what they answered.
 * Never as words of his own. If "(added oat milk)" sat in his sentences, he
 * could learn to write that instead of doing it.
 *
 *   did: [...]             on his reply: what he did, round by round
 *   did: []                he used no tools, and knows it
 *   (nothing)              saved before he kept a record: not known
 *   did_unanswered: [...]  on HER message: the reply broke off after a tool had run
 *
 * Pure: no database, no clock. persistence.ts stores it, index.ts sends it.
 */
import type { ToolResult } from "./tool-types";

/** One tool, used once. `key` says exactly which making or sending it was, if it worked; `held` that it waited instead. */
export type Did = { tool: string; input: Record<string, unknown>; result: string; failed?: true; private?: true; key?: string; held?: true };
/** One go: what he said first, if anything, and the tools he used together. */
export type Round = { said?: string; calls: Did[] };

export const RECORD = {
	/** This many of the newest replies that used tools are shown with their whole results. */
	fullReplies: 3,
	/** The most one result is kept at, and one thing he passed to a tool. */
	result: 2000,
	input: 500,
	/** The most a whole reply's record is shown at before the rest goes to short lines. */
	reply: 6000,
	/** A short line: the start of what he passed, and of what came back. */
	lineInput: 120,
	lineResult: 160,
} as const;

// What's left out of a record says so, and says it's only the RECORD that's
// short. The first words for these ("the rest isn't kept here", "a picture was
// here") had good models in the exam take back true things: a whole journal
// entry was "a stub", and a picture they'd read was "made up" (20 Dec 2026).
const NOT_KEPT = "It worked. You saw the whole answer at the time, and what you said about it then still stands. It's private, so this note leaves it out: open it again if you need the words.";
const PICTURE = "[a picture, which you saw at the time; this note leaves it out]";
const BROKE_OFF = "— Your reply broke off here, after those tools had run. What you were saying wasn't saved. —";

const SHORTENED = /… \(shortened in this note only: you (?:sent all of it, [\d,]+ words|read all of it at the time)\)$/;

/** Cut to `most`, with what it really was. Cutting it again keeps the first count. */
function cut(s: string, most: number, what: "sent" | "answer" = "answer"): string {
	const before = SHORTENED.exec(s);
	const text = before ? s.slice(0, before.index) : s;
	if (text.length <= most) return s;
	// Words, not letters: given the letters, he worked the words out from them, and took back a count that was right.
	const words = (text.match(/\S+/g) ?? []).length.toLocaleString("en-GB");
	return `${text.slice(0, most)}${before?.[0] ?? `… (shortened in this note only: you ${what === "sent" ? `sent all of it, ${words} words` : "read all of it at the time"})`}`;
}

/** What he passed to a tool, in the same shape, with every long text in it cut short. */
function cutAll(v: unknown, most: number): unknown {
	if (typeof v === "string") return cut(v, most, "sent");
	if (Array.isArray(v)) return v.map((x) => cutAll(x, most));
	if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cutAll(x, most)]));
	return v;
}

const wordsOf = (content: ToolResult["content"]): string => (typeof content === "string" ? content : content.map((b) => (b.type === "text" ? b.text : PICTURE)).join("\n"));

/** What's written down about one tool, once it has answered. */
export function recordOf(tool: string, input: Record<string, unknown>, r: ToolResult, isPrivate = false, key?: string): Did {
	const most = isPrivate ? RECORD.lineInput : RECORD.input;
	return {
		tool,
		input: cutAll(input, most) as Record<string, unknown>,
		// Why something private failed is worth knowing, and says nothing of what's in it.
		result: isPrivate ? (r.is_error ? cut(wordsOf(r.content), RECORD.lineResult) : NOT_KEPT) : cut(wordsOf(r.content), RECORD.result),
		...(r.is_error ? { failed: true as const } : {}),
		...(isPrivate ? { private: true as const } : {}),
		...(key && !r.is_error ? { key } : {}),
	};
}

// ── Doing the same thing twice ──────────────────────────────────────────────
// He mostly won't, now that he can see what he's done. This is for when he
// does anyway: making exactly the same thing again within two hours waits, and
// he's told it's been done. If she wants another, asking again goes through.

export const REPEAT_WITHIN_MS = 2 * 60 * 60 * 1000;

/** A short name for exactly this call. Spaces, capitals and the order things were passed in don't make it a different one. */
export function keyOf(tool: string, input: Record<string, unknown>): string {
	const plain = (v: unknown): unknown =>
		typeof v === "string"
			? v.trim().replace(/\s+/g, " ").toLowerCase()
			: Array.isArray(v)
				? v.map(plain)
				: v && typeof v === "object"
					? Object.fromEntries(
							Object.entries(v)
								.filter(([, x]) => x !== null && x !== undefined && x !== "")
								.sort(([a], [b]) => (a < b ? -1 : 1))
								.map(([k, x]) => [k, plain(x)]),
						)
					: v;
	// FNV-1a, twice over with different starts: it only has to tell apart the few things he's done today.
	const s = `${tool} ${JSON.stringify(plain(input))}`;
	const hash = (start: number) => {
		let h = start;
		for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
		return (h >>> 0).toString(36);
	};
	return `${hash(0x811c9dc5)}-${hash(0x9747b28c)}`;
}

/** Something he made or sent lately. `at` is null for this very reply. */
export type Made = { at: Date | null; result: string };

/** What he's made or sent in the last two hours, from the conversation's records. */
export function madeLately(history: { did?: Round[]; unanswered?: Round[]; at: Date | null }[], now: Date): Map<string, Made> {
	const made = new Map<string, Made>();
	for (const m of history) {
		if (!m.at || now.getTime() - m.at.getTime() > REPEAT_WITHIN_MS) continue;
		for (const r of [...(m.did ?? []), ...(m.unanswered ?? [])]) for (const c of r.calls) if (c.key) made.set(c.key, { at: m.at, result: c.result });
	}
	return made;
}

/**
 * What he's told instead. `when` is "at 14:14", or null for this reply. `who` is
 * whoever lives here. He once answered this note out loud, about her instead of
 * to her ("She asked for two explicitly, so I'll make the call again as the
 * guard says"), so it asks him not to.
 */
export const heldMessage = (made: Made, when: string | null, who: string): string =>
	`Nothing was done this time. You already did exactly this ${when ?? "a moment ago, in this same reply"}, and it worked. If another one is wanted, make the same call again now and it will go through. If not, leave it: it's done. This note is only for you. Don't answer it or think it through out loud: your next words are to ${who}, about what's done. What came back then: ${cut(made.result, 500)}`;

/** The tools a search found, as the house said it (shortlistMessage in tools.ts), without the line about each. */
export const foundRecord = (said: string, names: string[]): string =>
	`${said.split("\n")[0]}\n${names.map((n) => `- ${n}`).join("\n")}\n(shortened in this note only: each came with a line about what it's for. They were loaded for that reply, so search again to use one now.)`;

/** A record as it was saved, or undefined if it isn't one. Never throws: a bad record is the same as none. */
export function readRecord(v: unknown): Round[] | undefined {
	if (!Array.isArray(v)) return undefined;
	const good = v.every(
		(r) =>
			r !== null &&
			typeof r === "object" &&
			["undefined", "string"].includes(typeof (r as Round).said) &&
			Array.isArray((r as Round).calls) &&
			(r as Round).calls.every((c) => c !== null && typeof c === "object" && typeof c.tool === "string" && /^[\w-]{1,64}$/.test(c.tool) && c.input !== null && typeof c.input === "object" && !Array.isArray(c.input) && typeof c.result === "string"),
	);
	return good ? (v as Round[]) : undefined;
}

/** Did he do anything, besides look for a tool? */
export const usedTools = (rounds: Round[]): boolean => rounds.some((r) => r.calls.some((c) => c.tool !== "search_tools"));

/**
 * The same call, as a line: did X, result Y. It's the start of what came back,
 * word for word, with nothing put in front of it: when his notes didn't match
 * what he'd told her, he took back the thing he'd got right (20 Dec 2026).
 */
const line = (c: Did): Did => ({
	...c,
	input: cutAll(c.input, RECORD.lineInput) as Record<string, unknown>,
	result: c.private || c.held || c.tool === "search_tools" ? c.result : cut(c.result, RECORD.lineResult),
});

type Block = { type: string; [k: string]: unknown };
type Message = { role: "user" | "assistant"; content: string | Block[] };

/**
 * One reply with its record, as the messages Claude would have seen at the
 * time: what he said and the tools he used, what came back, and so on to his
 * last words. `full` shows whole results until the reply's share runs out.
 * `id` keeps the calls apart from every other reply's.
 */
export function replay(rounds: Round[], reply: string | null, opts: { full: boolean; id: string; opening?: string }): Message[] {
	const out: Message[] = [];
	let room: number = opts.full ? RECORD.reply : 0;
	let n = 0;
	const used = rounds.filter((r) => r.calls.length);
	used.forEach((r, i) => {
		const calls = r.calls.map((c) => {
			const size = JSON.stringify(c.input).length + c.result.length;
			const shown = size <= room ? c : line(c);
			if (shown === c) room -= size;
			return { ...shown, id: `did_${opts.id}_${n++}` };
		});
		const said = [i === 0 ? opts.opening : undefined, r.said].filter(Boolean).join("\n");
		out.push({ role: "assistant", content: [...(said ? [{ type: "text", text: said }] : []), ...calls.map((c) => ({ type: "tool_use", id: c.id, name: c.tool, input: c.input }))] });
		out.push({ role: "user", content: calls.map((c) => ({ type: "tool_result", tool_use_id: c.id, content: c.result, ...(c.failed ? { is_error: true } : {}) })) });
	});
	if (reply === null) {
		(out.at(-1)?.content as Block[] | undefined)?.push({ type: "text", text: BROKE_OFF });
		return out;
	}
	// The saved reply is everything he said, joined. What he said on the way is
	// already there, so only what's left is his last word. If the two don't
	// match, the whole reply stands: twice is better than lost.
	const before = used.flatMap((r) => (r.said ? [r.said] : [])).join("\n\n");
	const last = before && reply.startsWith(before) ? reply.slice(before.length).trim() : reply;
	if (last) out.push({ role: "assistant", content: last });
	return out;
}

/** The whole conversation as words alone, the way it went before there were records. For when Claude won't take it. */
export function wordsOnly<T extends Message>(messages: T[]): T[] {
	return messages.flatMap((m): T[] => {
		if (typeof m.content === "string") return [m];
		const content = m.content.filter((b) => b.type !== "tool_use" && b.type !== "tool_result");
		return content.length ? [{ ...m, content }] : [];
	});
}

export const hasRecords = (messages: Message[]): boolean => messages.some((m) => typeof m.content !== "string" && m.content.some((b) => b.type === "tool_use"));

/** What he's told about replies saved before he kept a record. `until` is the last of them, as a day and time. */
export const noRecordLine = (until: string | null): string =>
	`— ${until ? `Your replies up to ${until}` : "Some of your replies below"} were saved without a record of the tools you used, so a missing record there doesn't mean nothing was done. Check, or say there's no record. —`;

/**
 * What he's told when the conversation is longer than the part he's handed. In
 * the exam, what he'd done slid out of sight, and the next message he told the
 * owner he'd never done it (20 Dec 2026). Ours is always longer.
 */
export const GOES_BACK_FURTHER =
	"— This conversation goes back further than you can see here. What you did and said before this point happened, and still stands: not seeing it here is no reason to take any of it back. Check if it matters, or say it's further back than you can see. —";

/**
 * What the records are for. Once he could see what he'd done, he began going
 * over it out loud, message after message, and some of what he took back had
 * been right (20 Dec 2026). He still owns up to a real mistake.
 */
export const WHAT_THE_NOTES_ARE_FOR =
	"— The tools shown in your earlier replies are your own notes of what you did, there so you can answer about it and carry on from it. They aren't for checking your past words out loud. What you've said stands, unless you're sure it was wrong and it matters to the person you're talking to. Then say so, in a sentence. —";
