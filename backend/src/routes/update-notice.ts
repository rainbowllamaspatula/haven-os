/**
 * The drawer's line when a newer Haven is out (frontend/src/UpdateNotice.tsx).
 * It's outside the Fuse Box's lock, so it says only which version is ready;
 * what's in it and the button are on the Updates page (fusebox/updates.ts).
 */
import type { Door } from "./door";
import { newer, newestRelease } from "../house-updates";

/** GitHub is asked at most this often by one copy of the Worker, however many screens ask it. */
const EVERY_MS = 10 * 60_000;
let known: { at: number; newest: string | null } | null = null;

/** For the tests: start again, as a new copy of the Worker would. */
export const forgetNewest = () => {
	known = null;
};

export const handleUpdateNotice: Door = async (request, url, env, _db, cors) => {
	if (request.method !== "GET" || url.pathname !== "/api/house/update") return null;
	if (!known || Date.now() - known.at > EVERY_MS) {
		// GitHub not answering isn't news for the drawer: it says what it knew, and asks again later.
		const newest = await newestRelease().catch((err) => {
			console.error("looking for a newer Haven:", err);
			return known?.newest ?? null;
		});
		known = { at: Date.now(), newest };
	}
	const running = env.HAVEN_VERSION || null;
	const ready = running && known.newest && newer(known.newest, running) ? known.newest : null;
	return Response.json({ ok: true, ready }, { headers: cors });
};
