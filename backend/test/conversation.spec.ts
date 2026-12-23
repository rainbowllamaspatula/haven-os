import { describe, it, expect } from "vitest";
import { toAnthropicMessages, photoVisionWindow, photoPlaceholder, previousUserMessageAt, windowTimes } from "../src/index";
import { GOES_BACK_FURTHER } from "../src/tool-record";

// toAnthropicMessages shapes the stored thread into the Anthropic messages array:
// role mapping (elle→user, jay→assistant), a most-recent-`limit` window, and the
// rule that the window must open on a user turn (the API rejects a leading
// assistant message).
//
// Canon-hygiene note (Wave 2): locally-flagged error bubbles never reach this
// mapper — they are UI-only and are never persisted, so loadRecentMessages (the
// production feed) never returns them. There is nothing to filter here; the
// exclusion is enforced upstream in persistence, so this suite tests the mapper's
// actual contract rather than an exclusion it does not perform.

const elle = (text: string) => ({ from: "elle" as const, text });
const jay = (text: string) => ({ from: "jay" as const, text });

describe("toAnthropicMessages", () => {
	it("maps elle->user and jay->assistant", () => {
		const out = toAnthropicMessages([elle("hi"), jay("hello, friend")], 10);
		expect(out).toEqual([
			{ role: "user", content: "hi" },
			{ role: "assistant", content: "hello, friend" },
		]);
	});

	it("keeps only the most recent `limit` turns", () => {
		const history = [elle("1"), jay("2"), elle("3"), jay("4"), elle("5"), jay("6")];
		const out = toAnthropicMessages(history, 4);
		// slice(-4) opens on a user turn already, so nothing is dropped.
		expect(out).toEqual([
			// Cut short, so he's told there was more.
			{ role: "user", content: `${GOES_BACK_FURTHER}\n3` },
			{ role: "assistant", content: "4" },
			{ role: "user", content: "5" },
			{ role: "assistant", content: "6" },
		]);
	});

	it("drops a single leading assistant turn so the window opens on a user", () => {
		const out = toAnthropicMessages([jay("restored greeting"), elle("hi"), jay("yes?")], 10);
		expect(out).toEqual([
			{ role: "user", content: "hi" },
			{ role: "assistant", content: "yes?" },
		]);
	});

	it("drops multiple consecutive leading assistant turns", () => {
		const out = toAnthropicMessages([jay("a"), jay("b"), elle("finally")], 10);
		expect(out).toEqual([{ role: "user", content: "finally" }]);
	});

	it("applies the cap first, then the leading-assistant drop", () => {
		// After slice(-3) the window is [jay, elle, jay]; the leading jay is dropped.
		const history = [elle("old"), elle("older"), jay("x"), elle("y"), jay("z")];
		const out = toAnthropicMessages(history, 3);
		expect(out).toEqual([
			{ role: "user", content: `${GOES_BACK_FURTHER}\ny` },
			{ role: "assistant", content: "z" },
		]);
	});

	it("returns an empty array for empty history", () => {
		expect(toAnthropicMessages([], 10)).toEqual([]);
	});

	it("returns an empty array when every turn is an assistant turn", () => {
		// The drop loop empties the window without throwing.
		expect(toAnthropicMessages([jay("a"), jay("b")], 10)).toEqual([]);
	});
});

// The Inbound Images photo mapping: a message with photos becomes a content-
// block array (pending image markers + the caption as a text block), and only
// the CHAT_PHOTO_VISION_WINDOW most recent photos across the windowed history
// ride as image blocks — older ones collapse to a placeholder appended to that
// message's text, so per-turn token cost is bounded forever.
describe("toAnthropicMessages — inbound photos", () => {
	const key = (n: number) =>
		`chat/00000000-0000-0000-0000-${String(n).padStart(12, "0")}.webp`;
	const photoMsg = (text: string, ...keys: string[]) => ({
		from: "elle" as const,
		text,
		photos: keys.map((k) => ({ key: k, width: 2048, height: 1152 })),
	});

	it("maps a photo message to image markers + a caption text block", () => {
		const out = toAnthropicMessages([photoMsg("look at this", key(1))], 10, "Alex");
		expect(out).toEqual([
			{
				role: "user",
				content: [
					{ type: "image_pending", key: key(1) },
					{ type: "text", text: "look at this" },
				],
			},
		]);
	});

	it("ships image blocks alone when the caption is empty (no empty text block)", () => {
		const out = toAnthropicMessages([photoMsg("", key(1), key(2))], 10, "Alex");
		expect(out).toEqual([
			{
				role: "user",
				content: [
					{ type: "image_pending", key: key(1) },
					{ type: "image_pending", key: key(2) },
				],
			},
		]);
	});

	it("leaves photo-less turns as plain string content", () => {
		const out = toAnthropicMessages([elle("hi"), jay("hello")], 10, "Alex");
		expect(out).toEqual([
			{ role: "user", content: "hi" },
			{ role: "assistant", content: "hello" },
		]);
	});

	it("collapses photos beyond the vision window to placeholders, oldest first", () => {
		// One more photo than the window across two messages: the oldest message's
		// first photo collapses; everything newer stays an image block.
		const older = photoMsg("first batch", key(1), key(2));
		const newer = photoMsg("second batch", key(3), key(4), key(5));
		const out = toAnthropicMessages([older, jay("nice"), newer], 10, "Alex");

		expect(out[0]).toEqual({
			role: "user",
			content: [
				{ type: "image_pending", key: key(2) },
				{ type: "text", text: `first batch\n${photoPlaceholder("Alex")}` },
			],
		});
		expect(out[2]).toEqual({
			role: "user",
			content: [
				{ type: "image_pending", key: key(3) },
				{ type: "image_pending", key: key(4) },
				{ type: "image_pending", key: key(5) },
				{ type: "text", text: "second batch" },
			],
		});
	});

	it("collapses a fully out-of-window photo message back to plain text", () => {
		const ancient = photoMsg("", key(1));
		const recent = photoMsg("newer", key(2), key(3), key(4), key(5));
		const out = toAnthropicMessages([ancient, jay("ok"), recent], 10, "Alex");
		// All four window slots go to the newer message; the ancient photo is now
		// only its placeholder — string content, no blocks.
		expect(out[0]).toEqual({ role: "user", content: photoPlaceholder("Alex") });
		expect(
			(out[2].content as Array<{ type: string }>).filter((b) => b.type === "image_pending"),
		).toHaveLength(photoVisionWindow());
	});

	it("resolves the placeholder through the given user name", () => {
		expect(photoPlaceholder("Alex")).toBe("[photo Alex sent]");
		expect(photoPlaceholder("Wren")).toBe("[photo Wren sent]");
	});

	it("applies the history window before counting photo slots", () => {
		// A photo message that falls outside the `limit` window vanishes entirely
		// (it was never loaded for the brain), freeing its slots for what remains.
		const dropped = photoMsg("gone", key(1));
		const kept = photoMsg("here", key(2));
		const out = toAnthropicMessages([dropped, jay("a"), elle("b"), jay("c"), kept], 4, "Alex");
		expect(out[0]).toEqual({ role: "user", content: `${GOES_BACK_FURTHER}\nb` });
		expect(out[2]).toEqual({
			role: "user",
			content: [
				{ type: "image_pending", key: key(2) },
				{ type: "text", text: "here" },
			],
		});
	});
});

// Time Awareness brief: the first message of each Singapore day carries a day
// marker inside its own content — never a message of its own — so the brain can
// tell 29 September from 3 October. Singapore is UTC+8, so Singapore-midnight is 16:00
// UTC; cases sit on both sides of it, where a UTC boundary would split wrongly.
describe("toAnthropicMessages — day dividers", () => {
	const PERTH = "Asia/Singapore";
	const at = (from: "elle" | "jay", text: string, created_at: string) => ({ from, text, created_at });

	it("marks the window's first message and each Singapore date change, none mid-day", () => {
		const out = toAnthropicMessages(
			[
				at("elle", "morning", "2026-09-29T01:00:00Z"), // Tue 29 Sep 09:00 Singapore
				at("jay", "morning, friend", "2026-09-29T01:01:00Z"),
				at("elle", "night", "2026-09-29T15:30:00Z"), // Tue 23:30 Singapore — same day
				at("jay", "goodnight", "2026-09-29T15:59:00Z"), // Tue 23:59 Singapore
				at("elle", "still up", "2026-09-29T16:01:00Z"), // Wed 30 Sep 00:01 Singapore
				at("jay", "go to bed", "2026-09-29T16:02:00Z"),
			],
			10,
			"Alex",
			PERTH,
		);
		expect(out.map((m) => m.content)).toEqual([
			"— Tuesday 29 September 2026 —\nmorning",
			"morning, friend",
			"night",
			"goodnight",
			"— Wednesday 30 September 2026 —\nstill up",
			"go to bed",
		]);
		// Alternation untouched: one message in, one message out.
		expect(out.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user", "assistant"]);
	});

	it("doesn't split at UTC midnight (08:00 Singapore)", () => {
		const out = toAnthropicMessages(
			[at("elle", "a", "2026-10-03T23:30:00Z"), at("jay", "b", "2026-10-04T00:30:00Z")],
			10,
			"Alex",
			PERTH,
		);
		expect(out[0].content).toBe("— Sunday 4 October 2026 —\na");
		expect(out[1].content).toBe("b");
	});

	it("can put the marker on Robin's turn when his reply starts the new day", () => {
		const out = toAnthropicMessages(
			[at("elle", "late", "2026-10-03T15:58:00Z"), at("jay", "later", "2026-10-03T16:00:30Z")],
			10,
			"Alex",
			PERTH,
		);
		expect(out[1]).toEqual({ role: "assistant", content: "— Sunday 4 October 2026 —\nlater" });
	});

	it("dates the first message that survives the leading-assistant drop", () => {
		const out = toAnthropicMessages(
			[at("jay", "greeting", "2026-10-02T02:00:00Z"), at("elle", "hi", "2026-10-02T03:00:00Z")],
			10,
			"Alex",
			PERTH,
		);
		expect(out).toEqual([{ role: "user", content: "— Friday 2 October 2026 —\nhi" }]);
	});

	it("leads a photo message's blocks with the marker", () => {
		const key = "chat/00000000-0000-4000-8000-000000000001.webp";
		const out = toAnthropicMessages(
			[{ from: "elle", text: "look", photos: [{ key, width: 1, height: 1 }], created_at: "2026-10-04T05:00:00Z" }],
			10,
			"Alex",
			PERTH,
		);
		expect(out[0].content).toEqual([
			{ type: "text", text: "— Sunday 4 October 2026 —" },
			{ type: "image_pending", key },
			{ type: "text", text: "look" },
		]);
	});

	it("adds nothing without a timezone or without timestamps", () => {
		const history = [at("elle", "a", "2026-10-04T05:00:00Z"), jay("b")];
		expect(toAnthropicMessages(history, 10).map((m) => m.content)).toEqual(["a", "b"]);
		expect(toAnthropicMessages([elle("a"), jay("b")], 10, "Alex", PERTH).map((m) => m.content)).toEqual([
			"a",
			"b",
		]);
	});

	it("never modifies the stored history it was handed", () => {
		const history = [at("jay", "greeting", "2026-10-02T02:00:00Z"), at("elle", "hi", "2026-10-02T03:00:00Z")];
		const before = JSON.stringify(history);
		toAnthropicMessages(history, 10, "Alex", PERTH);
		expect(JSON.stringify(history)).toBe(before);
	});
});

describe("previousUserMessageAt", () => {
	it("is Alex's message before the one being answered", () => {
		const t = previousUserMessageAt([
			{ from: "elle", text: "a", created_at: "2026-10-03T15:58:00Z" },
			{ from: "jay", text: "b", created_at: "2026-10-03T15:59:00Z" },
			{ from: "elle", text: "c", created_at: "2026-10-04T07:00:00Z" },
		]);
		expect(t?.toISOString()).toBe("2026-10-03T15:58:00.000Z");
	});

	it("is null when there's no earlier message from her", () => {
		expect(previousUserMessageAt([jay("hi"), elle("hello")])).toBeNull();
	});
});

describe("windowTimes", () => {
	it("covers exactly the window the brain sees", () => {
		const out = windowTimes(
			[
				{ from: "elle", text: "old", created_at: "2026-10-01T00:00:00Z" },
				{ from: "jay", text: "dropped lead", created_at: "2026-10-02T00:00:00Z" },
				{ from: "elle", text: "a", created_at: "2026-10-03T00:00:00Z" },
				{ from: "jay", text: "b" },
			],
			3,
		);
		expect(out.map((d) => d.toISOString())).toEqual(["2026-10-03T00:00:00.000Z"]);
	});
});
