/**
 * The router's catch-all (audit 4.12, Wave 3, 6 Dec 2026).
 *
 * Most routes catch their own failures and answer in JSON. Some don't, and
 * anything they threw (a database call that could not connect, a body that
 * would not parse, a bug) escaped the Worker altogether. Cloudflare then
 * answered for it with its own HTML error page. The app, expecting JSON, read
 * that as nonsense: a save that "failed to parse" with nothing to say why.
 *
 * This is the one place every escaped failure now lands. It answers in the
 * shape the app already understands, and logs what actually happened.
 *
 * The answer never repeats the error's own words. An escaped error can come
 * from anywhere, including before the password gate, so its text is for the
 * log, not for whoever is asking.
 */
import { houseName } from "./house-place";

export const UNCAUGHT_MESSAGE = "The server hit an unexpected error.";

export function uncaughtResponse(err: unknown, request: Request, cors: Record<string, string>): Response {
	let where = request.method;
	let isApi = false;
	try {
		const url = new URL(request.url);
		where = `${request.method} ${url.pathname}`;
		isApi = url.pathname.startsWith("/api/");
	} catch {
		/* an address that won't parse is itself the news; the log line still says so */
	}
	console.error(`uncaught in the router: ${where}`, err);
	if (isApi) {
		return Response.json({ ok: false, error: UNCAUGHT_MESSAGE }, { status: 500, headers: cors });
	}
	return new Response(`${houseName() ?? "The house"} hit an unexpected error. Reload to try again.`, {
		status: 500,
		headers: { "Content-Type": "text/plain; charset=utf-8" },
	});
}
