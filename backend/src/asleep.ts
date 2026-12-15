/**
 * What a house says when it can't reach its database before the gate (index.ts):
 * most likely, Supabase has put a free project to sleep after a quiet week. The
 * owner gets told how to wake it, in place of a bare error. Every page comes
 * through the Worker first (run_worker_first), so this is what they see. A house
 * with its password in its settings never asks the database there, so it never says this.
 */

/** Where the owner wakes the database: the project's own page, if the address says which. */
export function wakeLink(supabaseUrl: string | undefined): string {
	const ref = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(supabaseUrl ?? "")?.[1];
	return ref ? `https://supabase.com/dashboard/project/${ref}` : "https://supabase.com/dashboard/projects";
}

const SAID = "Your house can't reach its database. Supabase may have put it to sleep after a quiet week.";

/** The answer to anything asked while the database can't be reached: words for the app, a page for a browser. */
export function databaseAway(supabaseUrl: string | undefined, err: unknown, isApi: boolean, cors: Record<string, string>): Response {
	const wake = wakeLink(supabaseUrl);
	const why = err instanceof Error ? err.message : String(err);
	const headers = { "Cache-Control": "no-store" };
	if (isApi) return Response.json({ ok: false, error: SAID, asleep: true, wake, why }, { status: 503, headers: { ...cors, ...headers } });
	const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Your database is asleep</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #121212; color: #ece8e1; font: 16px/1.55 system-ui, sans-serif; padding: 24px; }
  main { max-width: 30rem; }
  h1 { font-size: 1.4rem; margin: 0 0 12px; }
  ol { padding-left: 1.3rem; }
  li { margin-bottom: 6px; }
  a.wake { display: inline-block; margin: 8px 0 18px; padding: 10px 16px; border: 1px solid #c8894a; border-radius: 8px; color: #e7a25f; text-decoration: none; font-weight: 600; }
  .why { color: #8d877e; font-size: 13px; }
</style>
</head>
<body>
<main>
  <h1>Your house's database is asleep</h1>
  <p>Your house can't reach its database. The likely reason: Supabase puts a free project to sleep after a quiet week. Nothing in it is lost.</p>
  <ol>
    <li>Open your project in Supabase (sign in if it asks).</li>
    <li>Press <strong>Restore project</strong>, and wait for it to say it's running. That takes a few minutes.</li>
    <li>Come back here and reload.</li>
  </ol>
  <a class="wake" href="${esc(wake)}" target="_blank" rel="noopener">Open your project in Supabase</a>
  <p class="why">If it isn't asleep, this is what went wrong: ${esc(why)}</p>
</main>
</body>
</html>`;
	return new Response(html, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", ...headers } });
}
