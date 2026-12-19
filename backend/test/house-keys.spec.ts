import { afterEach, describe, expect, it, vi } from "vitest";
import { houseKeys, seal, unseal } from "../src/house-keys";
import { SecretReadError, getSecret, hasSecret, secretPresence, withSecretScope } from "../src/secrets";
import { pretendDb } from "./pretend-db";

const SECRET = "the-owners-made-up-secret-of-thirty-chars";
const KEY = "sk-ant-made-up-key";

/** A house whose database answers with these rows, over the wire as it does in life. */
function house(rows: Record<string, unknown>, more: Record<string, unknown> = {}) {
	const asked: string[] = [];
	vi.stubGlobal("fetch", async (to: Request | string | URL) => {
		const url = new URL(to instanceof Request ? to.url : String(to));
		const key = url.searchParams.get("key")?.replace(/^eq\./, "") ?? "";
		asked.push(key);
		return Response.json(key in rows ? [{ value: rows[key] }] : []);
	});
	return { asked, env: { SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "made-up", SESSION_SECRET: SECRET, ...more } as unknown as Env };
}
const inStore = (value: string) => ({ get: async () => value });
afterEach(() => vi.unstubAllGlobals());

describe("scrambling a key", () => {
	it("opens again with the same secret, and only under its own name", async () => {
		const kept = await seal(SECRET, "NOTION_TOKEN", KEY);
		expect(await unseal(SECRET, "NOTION_TOKEN", kept)).toBe(KEY);
		expect(await unseal(SECRET, "ANTHROPIC_API_KEY", kept)).toBeNull();
		expect(await unseal("another-secret", "NOTION_TOKEN", kept)).toBeNull();
	});

	it("says nothing of the key to somebody reading the database", async () => {
		const [a, b] = await Promise.all([seal(SECRET, "NOTION_TOKEN", KEY), seal(SECRET, "NOTION_TOKEN", KEY)]);
		expect(JSON.stringify(a)).not.toContain("made-up");
		expect(atob(a.sealed)).not.toContain("made-up");
		// The same key twice doesn't look like the same key.
		expect(a.sealed).not.toBe(b.sealed);
	});

	it("won't open one that's been tampered with, or isn't one at all", async () => {
		const kept = await seal(SECRET, "NOTION_TOKEN", KEY);
		const bent = atob(kept.sealed).split("");
		bent[0] = String.fromCharCode(bent[0].charCodeAt(0) ^ 1);
		for (const wrong of [{ ...kept, sealed: btoa(bent.join("")) }, { ...kept, v: 2 }, { ...kept, iv: "!" }, null, "x", {}]) {
			expect(await unseal(SECRET, "NOTION_TOKEN", wrong)).toBeNull();
		}
	});

	it("won't scramble anything in a house with no secret", async () => {
		await expect(seal("", "NOTION_TOKEN", KEY)).rejects.toThrow(/SESSION_SECRET/);
	});
});

describe("the one door to the keys", () => {
	it("opens the house's own first, over one in Cloudflare's store", async () => {
		const { env } = house({ "keys.kept.NOTION_TOKEN": await seal(SECRET, "NOTION_TOKEN", KEY) }, { NOTION_TOKEN: inStore("the-old-one") });
		expect(await getSecret(env, "NOTION_TOKEN")).toBe(KEY);
	});

	it("goes on using what an older house has only in Cloudflare's store", async () => {
		const { env } = house({}, { NOTION_TOKEN: inStore("the-old-one") });
		expect(await getSecret(env, "NOTION_TOKEN")).toBe("the-old-one");
	});

	it("says a key isn't set, and where to set it, when it's in neither", async () => {
		const { env } = house({});
		await expect(getSecret(env, "NOTION_TOKEN")).rejects.toThrow("NOTION_TOKEN isn't set. Add it in the Fuse Box, under Keys.");
		expect(await secretPresence(env, "NOTION_TOKEN")).toBe("absent");
		expect(await hasSecret(env, "NOTION_TOKEN")).toBe(false);
	});

	it("says so when the secret has changed, and never falls back on an older key", async () => {
		const { env } = house({ "keys.kept.NOTION_TOKEN": await seal("the-secret-before", "NOTION_TOKEN", KEY) }, { NOTION_TOKEN: inStore("the-old-one") });
		await expect(getSecret(env, "NOTION_TOKEN")).rejects.toThrow(/Paste the key again/);
	});

	it("doesn't call a key missing because the database didn't answer", async () => {
		const { env } = house({});
		vi.stubGlobal("fetch", async () => Response.json({ message: "asleep" }, { status: 400 }));
		await expect(getSecret(env, "NOTION_TOKEN")).rejects.toBeInstanceOf(SecretReadError);
		expect(await secretPresence(env, "NOTION_TOKEN")).toBe("unreadable");
	});

	it("asks once for each key in one run", async () => {
		const { env, asked } = house({ "keys.kept.NOTION_TOKEN": await seal(SECRET, "NOTION_TOKEN", KEY) });
		await withSecretScope(async () => {
			await getSecret(env, "NOTION_TOKEN");
			await getSecret(env, "NOTION_TOKEN");
		});
		expect(asked).toEqual(["keys.kept.NOTION_TOKEN"]);
	});
});

describe("saving one", () => {
	it("says whether it's new or changed, and the new one is what opens", async () => {
		const db = pretendDb({ preferences: [] });
		const env = { SESSION_SECRET: SECRET } as unknown as Env;
		expect(await houseKeys.save(env, db.db(), "NOTION_TOKEN", "first")).toEqual({ ok: true, created: true });
		expect(await houseKeys.save(env, db.db(), "NOTION_TOKEN", KEY)).toEqual({ ok: true, created: false });
		expect(db.tables.preferences).toHaveLength(1);
		expect(await unseal(SECRET, "NOTION_TOKEN", db.setting("keys.kept.NOTION_TOKEN"))).toBe(KEY);
	});

	it("says what went wrong, and nothing of the key", async () => {
		const said = await houseKeys.save({} as Env, pretendDb({ preferences: [] }).db(), "NOTION_TOKEN", KEY);
		expect(said.ok).toBe(false);
		expect(JSON.stringify(said)).not.toContain(KEY);
	});
});
