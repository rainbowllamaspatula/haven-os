/**
 * What a door is (Wave 6). Each room answers its own addresses from its own
 * file, through one function of this shape: the answer, or null when the
 * address isn't one of its own and the next door should be asked.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** The request as the Worker gets it, Cloudflare's own notes (where it came from) included. */
export type HouseRequest = Request<unknown, IncomingRequestCfProperties<unknown>>;

/** The CORS headers the router puts on every answer. */
export type Cors = Record<string, string>;

/** Two things only a few doors need. */
export type DoorExtras = {
	/** For work that carries on after the answer has gone. */
	ctx: ExecutionContext;
	/** A fresh session cookie, when the one she came in with is past halfway. */
	renewCookie: string | null;
};

export type Door = (request: HouseRequest, url: URL, env: Env, supabase: SupabaseClient, cors: Cors, extras: DoorExtras) => Promise<Response | null>;
