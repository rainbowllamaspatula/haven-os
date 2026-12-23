/**
 * What a tool is: the shape every entry in Jay's list has, and the capability it needs.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** An Anthropic tool definition. The model reads `description` to decide when to call. */
export type ToolDefinition = {
	name: string;
	description: string;
	input_schema: Record<string, unknown>;
};

/**
 * Request-scoped extras a tool may need beyond (env, supabase, input). Only
 * generate_image uses them today: its pipeline finishes in the background, and
 * only the fetch handler holds ctx.waitUntil. Optional end-to-end — every
 * existing executor ignores it, and a path that can't supply it (tests, stray
 * dispatch) still runs everything else.
 */
export type ToolExtras = {
	waitUntil?: (p: Promise<unknown>) => void;
};

/**
 * The capability groups the graceful-degradation pass gates on (Haven fork):
 * a tool whose group's key isn't set is neither searchable nor advertised —
 * the honest degradation is that a capability the house doesn't have simply
 * isn't offered, instead of being offered and failing. Each room names its own in
 * rooms.ts (`capability` on its tools); the house itself has one, `notion`.
 */
export type Capability = string;
export type CapabilityMap = Record<Capability, boolean>;

/**
 * One registry entry: the definition the model sees, the function that runs it,
 * and whether it rides every API call (`resident`) or loads on demand through
 * search_tools. `blurb` is the one-liner a search shortlist shows; `keywords`
 * are extra match words beyond name + description. `requires` names the
 * capability group whose key must be set for this tool to be offered at all.
 */
export type ToolEntry = {
	definition: ToolDefinition;
	execute: (
		env: Env,
		supabase: SupabaseClient,
		input: Record<string, unknown>,
		extras?: ToolExtras,
	) => Promise<ToolResult>;
	resident: boolean;
	blurb?: string;
	keywords?: string[];
	requires?: Capability;
	/** What it reads or writes is private: his record of it is a line, and never says what was in it (tool-record.ts). */
	private?: boolean;
	/** It makes or sends something new each time, so doing exactly the same again soon waits to be asked twice (tool-record.ts). */
	makes?: boolean;
};

/**
 * A tool result's content is a plain string for every text tool, or an array
 * of Anthropic content blocks when a tool returns something the model must
 * SEE — view_gallery hands back the actual image as a base64 block (the
 * models are multimodal; a tool_result's content may be blocks). runBrain
 * forwards content verbatim either way.
 */
export type ToolResultBlock =
	| { type: "text"; text: string }
	| {
			type: "image";
			source: { type: "base64"; media_type: string; data: string };
	  };
export type ToolResult = { content: string | ToolResultBlock[]; is_error: boolean };

export const ok = (content: string): ToolResult => ({ content, is_error: false });
export const err = (content: string): ToolResult => ({ content, is_error: true });
export const okBlocks = (blocks: ToolResultBlock[]): ToolResult => ({ content: blocks, is_error: false });
