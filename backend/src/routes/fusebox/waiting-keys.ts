/** The Keys page's first part: the keys this house could use and hasn't got, and adding one (../../house-asks.ts). */
import type { Circuit } from "../../room-code";
import { Refused, keepIfItWorks, waitingKeys } from "../../house-asks";

export const handleWaitingKeys: Circuit = async (request, url, env, db, cors) => {
	if (url.pathname !== "/api/fusebox/waiting") return null;
	const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
	try {
		if (request.method === "GET") return answer({ ok: true, waiting: await waitingKeys(db) });
		if (request.method === "POST") {
			const body = (await request.json().catch(() => null)) as { id?: unknown; values?: unknown } | null;
			const ask = (await waitingKeys(db)).find((a) => a.id === body?.id);
			if (!ask) return answer({ ok: false, error: "That key isn't waiting any more. Reload the page." }, 404);
			await keepIfItWorks(env, db, ask, body?.values);
			return answer({ ok: true, waiting: await waitingKeys(db) });
		}
	} catch (err) {
		return answer({ ok: false, error: err instanceof Error ? err.message : String(err) }, err instanceof Refused ? 400 : 502);
	}
	return null;
};
