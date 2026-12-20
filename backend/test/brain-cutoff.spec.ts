import { describe, it, expect } from "vitest";
import { readAnthropicStream } from "../src/brain/messages";
import { cutOffNote } from "../src/index";
import { BRAIN_MAX_OUTPUT_TOKENS } from "../src/brain-limits";

// The reply ceiling (audit 3.5, 10 Nov 2026). The cap covers the CONTENT of a
// tool call, so a long journal entry could be cut off mid-way:
// the call never ran, nothing was written, and the reply was whatever Robin had
// said before it ("writing tonight's entry now") with no error anywhere.
// Here: the stream as the API sends it when the ceiling lands mid-call, and
// the line the reply must then carry.

const sse = (events: Array<Record<string, unknown>>): Response =>
	new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});

// "Writing tonight's entry now." then a journal call whose content stops mid-string.
const cutOffMidToolCall = () =>
	sse([
		{ type: "message_start", message: { model: "claude-sonnet-4-6", usage: { input_tokens: 900, output_tokens: 1 } } },
		{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
		{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Writing tonight's entry now." } },
		{ type: "content_block_stop", index: 0 },
		{ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "write_journal", input: {} } },
		{ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"title":"Tuesday","body":"It was a long' } },
		{ type: "content_block_stop", index: 1 },
		{ type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: BRAIN_MAX_OUTPUT_TOKENS } },
		{ type: "message_stop" },
	]);

describe("the reply ceiling", () => {
	it("is far above the old 2,048 and inside every model's output limit", () => {
		expect(BRAIN_MAX_OUTPUT_TOKENS).toBeGreaterThanOrEqual(16_000);
		expect(BRAIN_MAX_OUTPUT_TOKENS).toBeLessThanOrEqual(32_000);
	});
});

describe("a tool call the ceiling cut short", () => {
	it("arrives as stop_reason max_tokens with the half-written call — never as a tool round", async () => {
		const out = await readAnthropicStream(cutOffMidToolCall());
		expect(out.stop_reason).toBe("max_tokens"); // the tool loop only runs on "tool_use"
		expect(out.content.map((b) => b.type)).toEqual(["text", "tool_use"]);
		expect(out.content[1].input).toEqual({}); // unparseable content never reaches a tool
	});

	it("puts a plain failure line in the reply, naming the step that never ran", async () => {
		const out = await readAnthropicStream(cutOffMidToolCall());
		const note = cutOffNote(out.stop_reason, out.content);
		expect(note).toContain("didn't go through");
		expect(note).toContain("write journal");
		expect(note).toContain("nothing was saved");
	});
});

describe("cutOffNote", () => {
	it("says nothing about a reply that finished", () => {
		expect(cutOffNote("end_turn", [{ type: "text", text: "Done." }])).toBeNull();
		expect(cutOffNote("tool_use", [{ type: "tool_use", name: "write_journal", input: {} }])).toBeNull();
	});

	it("owns up when plain words were cut short too", () => {
		const note = cutOffNote("max_tokens", [{ type: "text", text: "And then the" }]);
		expect(note).toContain("cut short");
		expect(note).not.toContain("saved");
	});

	it("still speaks when the cut call has no name yet", () => {
		expect(cutOffNote("max_tokens", [{ type: "tool_use" }])).toContain("a step");
	});
});
