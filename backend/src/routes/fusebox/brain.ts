/** Identity's "What they think with": how it stands, what there is to choose from, and choosing (../../brain-picker.ts). */
import type { Circuit } from "../../room-code";
import { listAnthropicModels } from "../../brain-model";
import { choose, keyRoom, openRouterModels, serviceModels, thinking } from "../../brain-picker";
import { Refused, keepIfItWorks, text } from "../../house-asks";
import { readKeyHealth } from "../../key-health";
import { getSecret } from "../../secrets";

const OPENROUTER = "OPENROUTER_API_KEY";

export const handleBrain: Circuit = async (request, url, env, db, cors) => {
	if (url.pathname !== "/api/fusebox/brain" && !url.pathname.startsWith("/api/fusebox/brain/")) return null;
	const at = url.pathname.slice("/api/fusebox/brain".length);
	const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
	try {
		if (request.method === "GET") {
			if (at === "") return answer({ ok: true, ...(await thinking(db)) });
			if (at === "/anthropic") return answer({ ok: true, models: (await listAnthropicModels(await getSecret(env, "ANTHROPIC_API_KEY"))).map((m) => ({ id: m.id, name: m.display_name })) });
			if (at === "/openrouter") {
				const [models, room] = await Promise.all([openRouterModels(), keyRoom(env)]);
				return answer({ ok: true, models, room });
			}
		}
		if (request.method === "POST") {
			const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
			if (at === "/models") return answer({ ok: true, models: await serviceModels(env, body) });
			if (at === "/choose") return answer({ ok: true, ...(await choose(env, db, body)) });
			if (at === "/key") {
				// Only while there isn't one that works: a wrong one is taken out again, and that mustn't be the memories' key.
				if ((await readKeyHealth(db)).get(OPENROUTER)?.ok) throw new Refused("Your house has an OpenRouter key already. To change it, go to Keys.");
				await keepIfItWorks(env, db, { id: OPENROUTER, keys: [OPENROUTER], rooms: [], must: false }, { [OPENROUTER]: text(body.key) });
				return answer({ ok: true });
			}
		}
	} catch (err) {
		return answer({ ok: false, error: err instanceof Error ? err.message : String(err) }, err instanceof Refused ? 400 : 502);
	}
	return null;
};
