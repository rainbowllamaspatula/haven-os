/**
 * The local sandbox's front door (audit 3.15, 10 Nov 2026).
 *
 * `wrangler dev` runs with no password (auth is production-only, on purpose)
 * while talking to the real database with the real Fastmail and Secrets Store
 * credentials. With CORS open to every origin, that made the sandbox an open
 * door: any web page in the same browser could read mail and memories from
 * http://localhost:8787, or send an email, while the dev server was up.
 *
 * So in the sandbox the API only answers:
 *
 *   - the app itself — the Vite dev server's address, or the Worker's own
 *     address when it serves the built frontend;
 *   - a caller that is not a web page at all (curl, the test runner, an MCP
 *     client): those send no Origin, and can't be driven by a hostile site.
 *
 * Any other web page is refused before the request does anything. It has to
 * be a refusal and not merely a missing CORS header: CORS only stops a page
 * READING the answer — a "simple" cross-site POST is still sent and still
 * runs. Production is untouched: the password gate is the door there.
 */

/** Where the Vite dev server lives (frontend/vite.config.ts's default port). */
export const DEV_APP_ORIGINS: readonly string[] = ["http://localhost:5173", "http://127.0.0.1:5173"];

/** The paths that reach data or act on it. Static assets carry nothing private. */
const guarded = (pathname: string): boolean => pathname.startsWith("/api/") || pathname === "/mcp";

/**
 * Why the sandbox won't answer this request, or null when it will.
 * `extra` is DEV_ALLOWED_ORIGINS from .dev.vars — a comma-separated list for
 * when Vite has had to take a different port.
 */
export function sandboxRefusal(request: Request, extra?: string | null): string | null {
	const url = new URL(request.url);
	if (!guarded(url.pathname)) return null;

	const origin = request.headers.get("Origin");
	if (origin !== null) {
		const allowed = new Set([url.origin, ...DEV_APP_ORIGINS, ...parseOrigins(extra)]);
		if (allowed.has(origin)) return null;
		return (
			`The local sandbox only answers the app at ${DEV_APP_ORIGINS[0]}; this request came from ${origin}. ` +
			"If Vite is running on another port, add that address to DEV_ALLOWED_ORIGINS in backend/.dev.vars."
		);
	}

	// No Origin: a tool, or a plain same-origin GET. The one web-page case
	// left is a foreign site's <img>, <script> or link pointed here, which
	// browsers label cross-site.
	if (request.headers.get("Sec-Fetch-Site") === "cross-site") {
		return "The local sandbox doesn't answer requests from other websites.";
	}
	return null;
}

function parseOrigins(list?: string | null): string[] {
	return (list ?? "")
		.split(",")
		.map((s) => s.trim().replace(/\/+$/, ""))
		.filter(Boolean);
}
