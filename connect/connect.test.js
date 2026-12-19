import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import service, { houseAddress } from "./site/_worker.js";

const ENV = { CLIENT_ID: "made-up-id", CLIENT_SECRET: "made-up-client-secret" };
const HERE = "https://haven-connect.pages.dev";
const HOUSE = "https://lantern-house.example.workers.dev";
const of43 = () => randomBytes(32).toString("base64url");
const verifier = of43();
const challenge = createHash("sha256").update(verifier).digest("base64url");
const nonce = of43();

const ask = (path, init = {}, env = ENV) => service.fetch(new Request(HERE + path, { redirect: "manual", ...init }), env);
const form = (fields, origin = HERE) => ({ method: "POST", headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });
const post = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** As far as Supabase's page: the state it was given, and the browser's cookie. */
async function setOff(house = HOUSE) {
	const res = await ask("/go", form({ house, nonce, challenge }));
	const to = new URL(res.headers.get("Location"));
	return { res, to, state: to.searchParams.get("state"), cookie: res.headers.get("Set-Cookie").split(";")[0] };
}

const real = { fetch: globalThis.fetch, now: Date.now, log: console.log, error: console.error };
let sent, logged;
beforeEach(() => {
	sent = [];
	logged = [];
	globalThis.fetch = async (url, init) => {
		sent.push({ url: String(url), init });
		return Response.json({ access_token: "made-up-access", refresh_token: "made-up-refresh", expires_in: 86400, project_refs: null });
	};
	console.log = console.error = (...a) => logged.push(a);
});
afterEach(() => {
	globalThis.fetch = real.fetch;
	Date.now = real.now;
	console.log = real.log;
	console.error = real.error;
	assert.deepEqual(logged, [], "it logged something");
});

describe("whose house it is", () => {
	it("shows the address that's asking, and goes nowhere by itself", async () => {
		const res = await ask(`/?${new URLSearchParams({ house: HOUSE, nonce, challenge })}`);
		const html = await res.text();
		assert.equal(res.status, 200);
		assert.match(html, /lantern-house\.example\.workers\.dev/);
		assert.match(html, /If somebody sent you a link/);
		assert.equal(res.headers.get("X-Frame-Options"), "DENY");
		assert.match(res.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
		assert.doesNotMatch(html, /http-equiv|<script/);
		assert.deepEqual(sent, []);
	});

	it("takes a whole https address and nothing dressed up as one", () => {
		assert.equal(houseAddress("https://a.example"), "https://a.example");
		assert.equal(houseAddress("https://a.example/"), "https://a.example");
		assert.equal(houseAddress("http://localhost:8799"), "http://localhost:8799");
		for (const no of ["http://a.example", "https://good.example@evil.example", "https://a.example/path", "https://a.example?x", "https://a.example#x", "javascript:alert(1)", "//a.example", "", null, "https://a.example\\.evil.example", "http://localhost.evil.example"]) {
			assert.equal(houseAddress(no), null, String(no));
		}
	});

	it("can't have its page made to say anything else", async () => {
		const res = await ask(`/?${new URLSearchParams({ house: 'https://x"><script>', nonce, challenge })}`);
		assert.equal(res.status, 400);
		assert.doesNotMatch(await res.text(), /<script/);
	});
});

describe("off to Supabase and back", () => {
	it("asks for the answer to come here, with the house's puzzle", async () => {
		const { res, to } = await setOff();
		assert.equal(res.status, 303);
		assert.equal(to.origin + to.pathname, "https://api.supabase.com/v1/oauth/authorize");
		assert.equal(to.searchParams.get("redirect_uri"), `${HERE}/back`);
		assert.equal(to.searchParams.get("code_challenge"), challenge);
		assert.equal(to.searchParams.get("code_challenge_method"), "S256");
		assert.match(res.headers.get("Set-Cookie"), /^__Host-.*HttpOnly; Secure; SameSite=Lax$/);
		assert.ok(!to.href.includes(ENV.CLIENT_SECRET));
	});

	it("won't set off because another site pressed the button", async () => {
		for (const origin of ["https://evil.example", "null"]) assert.equal((await ask("/go", form({ house: HOUSE, nonce, challenge }, origin))).status, 400);
		const bare = form({ house: HOUSE, nonce, challenge });
		delete bare.headers.Origin;
		assert.equal((await ask("/go", bare)).status, 400);
	});

	it("takes the answer to the house that asked, out of sight of servers", async () => {
		const { state, cookie } = await setOff();
		const res = await ask(`/back?${new URLSearchParams({ code: "a+code/1", state })}`, { headers: { Cookie: `other=1; ${cookie}` } });
		assert.equal(res.status, 303);
		assert.equal(res.headers.get("Location"), `${HOUSE}/#connect=${encodeURIComponent("a+code/1")}&nonce=${nonce}`);
	});

	it("says no, when they said no", async () => {
		const { state, cookie } = await setOff();
		const res = await ask(`/back?${new URLSearchParams({ error: "access_denied", state })}`, { headers: { Cookie: cookie } });
		assert.equal(res.headers.get("Location"), `${HOUSE}/#connect=no`);
	});

	it("gives the answer to nobody when anything's been changed", async () => {
		const { state, cookie } = await setOff();
		const [body, sig] = state.split(".");
		const bent = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url")), house: "https://evil.example" })).toString("base64url");
		const tries = {
			"another house in it": [`${bent}.${sig}`, cookie],
			"no signature": [body, cookie],
			"nothing at all": ["", cookie],
			"another browser": [state, `__Host-haven-connect=${of43()}`],
			"no cookie": [state, ""],
		};
		for (const [what, [s, c]] of Object.entries(tries)) {
			const res = await ask(`/back?${new URLSearchParams({ code: "c", state: s })}`, { headers: { Cookie: c } });
			assert.equal(res.status, 400, what);
			assert.equal(res.headers.get("Location"), null, what);
		}
		const other = await setOff();
		assert.equal((await service.fetch(new Request(`${HERE}/back?${new URLSearchParams({ code: "c", state: other.state })}`, { headers: { Cookie: other.cookie } }), { ...ENV, CLIENT_SECRET: "another" })).status, 400);
	});

	it("runs out after fifteen minutes", async () => {
		const { state, cookie } = await setOff();
		const then = Date.now() + 16 * 60_000;
		Date.now = () => then;
		const res = await ask(`/back?${new URLSearchParams({ code: "c", state })}`, { headers: { Cookie: cookie } });
		assert.equal(res.status, 400);
	});
});

describe("the permission itself", () => {
	it("is swapped for the code and the answer to the puzzle, with Haven's secret added here", async () => {
		const res = await ask("/token", post({ code: "c", verifier }));
		assert.deepEqual(await res.json(), { access_token: "made-up-access", refresh_token: "made-up-refresh", expires_in: 86400 });
		const body = new URLSearchParams(sent[0].init.body);
		assert.equal(body.get("code_verifier"), verifier);
		assert.equal(body.get("redirect_uri"), `${HERE}/back`);
		assert.equal(sent[0].init.headers.Authorization, `Basic ${btoa("made-up-id:made-up-client-secret")}`);
		assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
		assert.equal(res.headers.get("Cache-Control"), "no-store");
	});

	it("isn't asked for without the puzzle's answer", async () => {
		for (const body of [{ code: "c" }, { verifier }, { code: "c", verifier: "short" }, [], "x"]) assert.equal((await ask("/token", post(body))).status, 400);
		assert.deepEqual(sent, []);
	});

	it("says only that Supabase refused, when it did or couldn't be reached", async () => {
		globalThis.fetch = async () => Response.json({ message: "bad code made-up-client-secret" }, { status: 400 });
		assert.deepEqual(await (await ask("/token", post({ code: "c", verifier }))).json(), { error: "refused", status: 400 });
		globalThis.fetch = async () => {
			throw new Error("made-up-client-secret");
		};
		const res = await ask("/token", post({ code: "c", verifier }));
		assert.deepEqual([res.status, await res.json()], [502, { error: "unreachable" }]);
	});

	it("is handed back when it's finished with", async () => {
		globalThis.fetch = async (url, init) => {
			sent.push({ url: String(url), init });
			return new Response(null, { status: 204 });
		};
		assert.equal((await ask("/done", post({ refresh_token: "made-up-refresh" }))).status, 200);
		assert.equal(sent[0].url, "https://api.supabase.com/v1/oauth/revoke");
		assert.equal(JSON.parse(sent[0].init.body).refresh_token, "made-up-refresh");
	});
});

it("says whether it's ready, and does nothing until it is", async () => {
	assert.deepEqual(await (await ask("/up")).json(), { ok: true });
	assert.deepEqual(await (await ask("/up", {}, {})).json(), { ok: false });
	assert.equal((await ask(`/?house=${HOUSE}`, {}, {})).status, 503);
});
