/**
 * The shapes the house thinks in, whichever service does the thinking (Any
 * Brain, step 2). They're the ones Anthropic's Messages API uses, because
 * that's what the house has always spoken: the tool loop, the saved records and
 * the cut-off note all read them. A service that speaks differently is
 * translated behind the door (door.ts), never out here.
 */

// A content block in an Anthropic message (text, tool_use, or tool_result).
export type Block = { type: string; [k: string]: unknown };
// A message in the running conversation — content is a plain string (the
// front-end turns) or an array of blocks (tool_use / tool_result turns).
export type BrainMessage = { role: "user" | "assistant"; content: string | Block[] };

// The token usage Anthropic reports per call. All optional — defend against a
// field being absent rather than assuming the shape.
export type Usage = {
	input_tokens?: number;
	output_tokens?: number;
	cache_creation_input_tokens?: number;
	cache_read_input_tokens?: number;
	/** What it cost, in US dollars, from a service that says. */
	usd?: number;
};

// One answer, put together from its stream. `garbled` holds the ids
// of any tool calls whose details couldn't be read.
export type BrainAnswer = { content: Block[]; stop_reason: string; usage?: Usage; model?: string; garbled?: Set<string> };

/** A form as it came back: what was put in it, if anything, and whether the model would be told to fill it in. */
export type Filled = { input: Record<string, unknown> | undefined; forced: boolean };
