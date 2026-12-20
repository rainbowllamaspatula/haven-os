/**
 * One fetch discipline for every upstream call.
 *
 * Before this, only mcp.ts set a timeout; a hung Gmail/Notion/Anthropic
 * socket could hang the whole reply, and a 429 was an unhandled failure. This
 * wraps `fetch` with:
 *   - a per-service timeout via AbortSignal.timeout (a slow upstream fails plainly
 *     instead of hanging — the abort surfaces as a throw the caller already nets),
 *   - a single bounded retry on 429 honouring Retry-After, for idempotent verbs
 *     only (a POST is never blind-retried — it might double-send).
 *
 * Deliberately NOT a client: no auth, no JSON, no caching. Callers keep their own
 * headers and error contracts; this only governs *how long* and *what on 429*.
 */

import { OWN_TIMEOUTS } from "./this-house";

// Per-service timeout. Anthropic answers the whole tool loop, so it gets room;
// everything else should feel snappy or fail. Unlisted services take the default.
const TIMEOUTS: Record<string, number> = {
	...OWN_TIMEOUTS,
	anthropic: 60_000,
	google: 15_000,
	notion: 15_000,
	ha: 15_000,
	openmeteo: 15_000,
	openrouter: 15_000,
	// A model that isn't Anthropic's own doing the thinking (brain/openrouter.ts,
	// brain/chat.ts): some take a minute before the first word.
	other_brain: 120_000,
	embed: 15_000,
	// v3 renders a whole tagged performance per call — slow is fine, voice
	// notes aren't latency-bound. (Its POST never blind-retries on 429.)
	elevenlabs: 60_000,
	// A generation takes 25–35s of provider-side work before the response
	// lands; the same label covers the result-URL download. Runs in
	// ctx.waitUntil, so nobody's reply is waiting on it.
	getimg: 120_000,
};
const DEFAULT_TIMEOUT_MS = 15_000;

// A Retry-After longer than this isn't worth holding a request open for — return
// the 429 and let the caller's error path handle it.
const MAX_RETRY_WAIT_MS = 10_000;

export type FetchOptions = {
	/** Explicit timeout; overrides the per-service default. */
	timeoutMs?: number;
	/** Picks the timeout default and labels the call. */
	service?: string;
	/** Force (or forbid) the 429 retry regardless of method. Default: idempotent verbs only. */
	retryOn429?: boolean;
};

/** True for verbs safe to replay after a 429 (the request was rejected, not run). */
export function isIdempotent(method: string): boolean {
	const m = method.toUpperCase();
	return m === "GET" || m === "HEAD" || m === "PUT" || m === "DELETE";
}

export async function fetchWithTimeout(
	url: string,
	init: RequestInit = {},
	opts: FetchOptions = {},
): Promise<Response> {
	const timeoutMs =
		opts.timeoutMs ?? (opts.service ? (TIMEOUTS[opts.service] ?? DEFAULT_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS);
	const allowRetry = opts.retryOn429 ?? isIdempotent(init.method ?? "GET");

	const once = () => fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });

	let res = await once();
	if (res.status === 429 && allowRetry) {
		const header = Number(res.headers.get("Retry-After"));
		const waitMs = Number.isFinite(header) && header > 0 ? header * 1000 : 1_000;
		if (waitMs <= MAX_RETRY_WAIT_MS) {
			await new Promise((r) => setTimeout(r, waitMs));
			res = await once();
		}
	}
	return res;
}

/**
 * fetch for a response that talks for as long as it has something to say —
 * the brain's streamed reply. The service timeout here is the longest SILENCE
 * allowed (the wait for the response to start, then each gap between chunks),
 * never the length of the whole stream.
 *
 * fetchWithTimeout's single wall-clock timer is right for a request that
 * should answer and be done; on a stream it is a second, hidden cap on how
 * much can be said — a long journal entry simply takes longer than a minute
 * to write (audit 3.5 / 4.2, 10 Nov 2026). A stream that keeps arriving is
 * healthy however long it runs; one that goes quiet is stalled, and fails
 * plainly with a TimeoutError.
 *
 * The silence is timed here, in the read loop, rather than left to how the
 * runtime treats an abort signal once a response has begun. No 429 retry:
 * the brain's POST is never blind-retried.
 */
export async function fetchStreaming(
	url: string,
	init: RequestInit = {},
	opts: FetchOptions = {},
): Promise<Response> {
	const idleMs =
		opts.timeoutMs ?? (opts.service ? (TIMEOUTS[opts.service] ?? DEFAULT_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS);
	const stalled = () =>
		new DOMException(
			`No data from ${opts.service ?? "the upstream"} for ${Math.round(idleMs / 1000)}s`,
			"TimeoutError",
		);

	const ctrl = new AbortController();
	const connect = setTimeout(() => ctrl.abort(stalled()), idleMs);
	let res: Response;
	try {
		res = await fetch(url, { ...init, signal: ctrl.signal });
	} finally {
		clearTimeout(connect);
	}
	if (!res.body) return res;

	const reader = res.body.getReader();
	const body = new ReadableStream<Uint8Array>({
		// The clock runs only while a read is waiting, so time the consumer
		// spends on a chunk never counts as upstream silence.
		async pull(controller) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				const chunk = await Promise.race([
					reader.read(),
					new Promise<never>((_, reject) => {
						timer = setTimeout(() => reject(stalled()), idleMs);
					}),
				]);
				if (chunk.done) controller.close();
				else controller.enqueue(chunk.value);
			} catch (e) {
				ctrl.abort(e);
				void reader.cancel(e).catch(() => {});
				controller.error(e);
			} finally {
				clearTimeout(timer);
			}
		},
		cancel(reason) {
			ctrl.abort(reason);
			return reader.cancel(reason);
		},
	});
	return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/**
 * A request for a built asset (/assets/*: hashed JS, CSS, fonts, SVGs) that
 * the SPA fallback answered with index.html. That must be a real 404, never
 * a 200 of HTML: the service worker precaches assets by URL, and hashed
 * files are trusted forever (revision null) — one HTML-for-CSS answer
 * during a deploy poisoned the stylesheet and left the app unstyled on
 * every normal load (30 Sept 2026). A 404 fails the install instead, and
 * the next load retries cleanly.
 */
export function isSpaFallbackForAsset(pathname: string, contentType: string | null): boolean {
	return pathname.startsWith("/assets/") && (contentType ?? "").includes("text/html");
}
