/**
 * Identity's "What they think with": how it stands, what there is to choose from, and choosing (../../brain-picker.ts).
 * The setup wizard asks here too, through moving-in.ts.
 */
import type { Circuit } from "../../room-code";
import { listAnthropicModels } from "../../brain-model";
import { addKey, choose, keyRoom, openRouterModels, serviceModels, thinking } from "../../brain-picker";
import { Refused } from "../../house-asks";
import { getSecret } from "../../secrets";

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
				await addKey(env, db, body.service, body.key);
				return answer({ ok: true });
			}
		}
	} catch (err) {
		return answer({ ok: false, error: err instanceof Error ? err.message : String(err) }, err instanceof Refused ? 400 : 502);
	}
	return null;
};
