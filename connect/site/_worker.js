// @ts-check
/**
 * Haven's connect service. What it's for, and why it's safe, is in ../README.md.
 *
 * It has nowhere to keep anything, and nothing here may log: a code or a
 * permission passes through it.
 */

const SUPABASE = "https://api.supabase.com/v1/oauth";
const COOKIE = "__Host-haven-connect";
const MINUTES = 15;

/** @typedef {{ CLIENT_ID?: string, CLIENT_SECRET?: string, SUPABASE_OAUTH?: string }} Env */

const enc = new TextEncoder();
/** @param {ArrayBuffer | Uint8Array} b */
const url64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** @param {string} s */
const from64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const random = () => url64(crypto.getRandomValues(new Uint8Array(32)));
/** @param {string} s */
const digest = async (s) => url64(await crypto.subtle.digest("SHA-256", enc.encode(s)));

/** @param {Env} env */
const signer = (env) => crypto.subtle.importKey("raw", enc.encode(`haven connect state ${env.CLIENT_SECRET}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

/** @param {Env} env @param {object} what */
async function sign(env, what) {
	const body = url64(enc.encode(JSON.stringify(what)));
	return `${body}.${url64(await crypto.subtle.sign("HMAC", await signer(env), enc.encode(body)))}`;
}
/** What was signed here, or null for anything else. @param {Env} env @param {string} state */
async function signed(env, state) {
	const [body, sig, more] = state.split(".");
	if (!body || !sig || more !== undefined) return null;
	try {
		if (!(await crypto.subtle.verify("HMAC", await signer(env), from64(sig), enc.encode(body)))) return null;
		return JSON.parse(new TextDecoder().decode(from64(body)));
	} catch {
		return null;
	}
}

/**
 * The house's address, plain and whole: https, and nothing after the name. This
 * computer's own address is allowed for trying things out; it can't be anyone else.
 * @param {string | null} given
 */
export function houseAddress(given) {
	let url;
	try {
		url = new URL(given ?? "");
	} catch {
		return null;
	}
	const here = url.protocol === "http:" && url.hostname === "localhost";
	if ((url.protocol !== "https:" && !here) || url.username || url.password) return null;
	return url.origin === (given ?? "").replace(/\/$/, "").toLowerCase() ? url.origin : null;
}
/** What a house makes for each try. @param {string | null} s */
const token43 = (s) => (/^[\w-]{43}$/.test(s ?? "") ? /** @type {string} */ (s) : null);

const SAFE = {
	"Cache-Control": "no-store",
	"X-Content-Type-Options": "nosniff",
	// Never inside another page, where a click could be stolen.
	"X-Frame-Options": "DENY",
	"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://api.supabase.com https://supabase.com",
	"Referrer-Policy": "strict-origin",
};
/** @param {string} s */
const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** @param {string} title @param {string} body */
const page = (title, body, status = 200) =>
	new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#14110e;color:#cfc6b8;font:16px/1.55 system-ui,sans-serif}
main{max-width:30rem;background:#1e1a15;border:1px solid #37301f;border-radius:16px;padding:28px}h1{margin:0 0 12px;font:600 1.45rem/1.25 Georgia,serif;color:#eda94e}p{margin:0 0 14px}
.house{padding:12px 14px;border:1px solid #57492f;border-radius:10px;background:#14110e;color:#f6efe2;font-weight:600;overflow-wrap:anywhere}
button{width:100%;padding:12px;border:0;border-radius:10px;background:#eda94e;color:#1b150c;font:600 1rem system-ui,sans-serif;cursor:pointer}small{display:block;margin-top:14px;color:#9c9283}
</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`,
		{ status, headers: { ...SAFE, "Content-Type": "text/html; charset=utf-8" } },
	);
const lost = (/** @type {string} */ why) => page("That didn't work", `<p>${esc(why)}</p><p>Go back to your house and press <b>Connect Supabase</b> again.</p>`, 400);
/** @param {unknown} body */
const json = (body, status = 200) => Response.json(body, { status, headers: SAFE });

/** 1. Whose house is it? @param {URL} url */
function ask(url) {
	if (![...url.searchParams].length) {
		return page("Haven's connect service", "<p>This helps a new Haven house connect to its owner's Supabase account. There's nothing to do here by yourself: it starts from the button in your house.</p>");
	}
	const house = houseAddress(url.searchParams.get("house"));
	const nonce = token43(url.searchParams.get("nonce"));
	const challenge = token43(url.searchParams.get("challenge"));
	if (!house || !nonce || !challenge) return lost("The link wasn't complete.");
	return page(
		"Is this your house?",
		`<p>This house is asking for permission to build its database in your Supabase account:</p>
<p class="house">${esc(house.replace(/^https:\/\//, ""))}</p>
<p>Go on only if that's the address of <b>your own</b> house, and you pressed the button there just now. If somebody sent you a link to this page, close it.</p>
<form method="post" action="/go"><input type="hidden" name="house" value="${esc(house)}"><input type="hidden" name="nonce" value="${nonce}"><input type="hidden" name="challenge" value="${challenge}"><button>Yes, it's my house</button></form>
<small>Next, Supabase shows you what Haven is asking for. Press <b>Authorize Haven</b> there. It says <b>all projects</b> because yours isn't made yet. Your house gives the permission back as soon as its database is ready.</small>`,
	);
}

/** 2. On to Supabase. Only from the page above: another site can't press its button. @param {Request} request @param {URL} url @param {Env} env */
async function go(request, url, env) {
	if (request.headers.get("Origin") !== url.origin) return lost("That didn't come from this page.");
	const form = await request.formData().catch(() => null);
	const field = (/** @type {string} */ name) => {
		const v = form?.get(name);
		return typeof v === "string" ? v : null;
	};
	const house = houseAddress(field("house"));
	const nonce = token43(field("nonce"));
	const challenge = token43(field("challenge"));
	if (!house || !nonce || !challenge) return lost("The link wasn't complete.");
	const browser = random();
	const state = await sign(env, { house, nonce, browser: await digest(browser), until: Date.now() + MINUTES * 60_000 });
	const to = new URLSearchParams({
		client_id: env.CLIENT_ID ?? "",
		redirect_uri: `${url.origin}/back`,
		response_type: "code",
		code_challenge: challenge,
		code_challenge_method: "S256",
		state,
	});
	return new Response(null, {
		status: 303,
		headers: { ...SAFE, Location: `${env.SUPABASE_OAUTH ?? SUPABASE}/authorize?${to}`, "Set-Cookie": `${COOKIE}=${browser}; Path=/; Max-Age=${MINUTES * 60}; HttpOnly; Secure; SameSite=Lax` },
	});
}

/** 3. Supabase's answer, to the house that asked. @param {Request} request @param {URL} url @param {Env} env */
async function back(request, url, env) {
	const was = await signed(env, url.searchParams.get("state") ?? "");
	const house = houseAddress(was?.house ?? null);
	if (!was || !house) return lost("Supabase's answer didn't match anything asked from here.");
	if (!(Date.now() < was.until)) return lost("That took more than fifteen minutes, so the answer ran out.");
	const cookie = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(request.headers.get("Cookie") ?? "")?.[1] ?? "";
	if ((await digest(cookie)) !== was.browser) return lost("The answer came back in a different browser from the one that asked.");
	const code = url.searchParams.get("code");
	// After the #, so it's never sent to a server or written in anybody's log on the way.
	const said = code && !url.searchParams.get("error") ? `connect=${encodeURIComponent(code)}&nonce=${was.nonce}` : "connect=no";
	return new Response(null, { status: 303, headers: { ...SAFE, Location: `${house}/#${said}`, "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
}

/** @param {Env} env @param {string} path @param {RequestInit} init */
const supabase = (env, path, init) => fetch(`${env.SUPABASE_OAUTH ?? SUPABASE}${path}`, { ...init, method: "POST", signal: AbortSignal.timeout(20_000) });

/** 4. The code for the permission. The house has to have the answer to its own puzzle. @param {Record<string, unknown>} body @param {URL} url @param {Env} env */
async function swap(body, url, env) {
	const { code, verifier } = body;
	if (typeof code !== "string" || !code || code.length > 2000 || typeof verifier !== "string" || !/^[\w-]{43,128}$/.test(verifier)) return json({ error: "incomplete" }, 400);
	const res = await supabase(env, "/token", {
		headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", Authorization: `Basic ${btoa(`${env.CLIENT_ID}:${env.CLIENT_SECRET}`)}` },
		body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: `${url.origin}/back`, code_verifier: verifier }),
	});
	const said = await res.json().catch(() => null);
	if (!res.ok || typeof said?.access_token !== "string") return json({ error: "refused", status: res.status }, 400);
	return json({ access_token: said.access_token, refresh_token: said.refresh_token ?? null, expires_in: said.expires_in ?? null });
}

/** 5. Finished with. @param {Record<string, unknown>} body @param {Env} env */
async function done(body, env) {
	if (typeof body.refresh_token !== "string" || !body.refresh_token) return json({ error: "incomplete" }, 400);
	const res = await supabase(env, "/revoke", {
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ client_id: env.CLIENT_ID, client_secret: env.CLIENT_SECRET, refresh_token: body.refresh_token }),
	});
	return json({ ok: res.ok }, res.ok ? 200 : 400);
}

export default {
	/** @param {Request} request @param {Env} env */
	async fetch(request, env) {
		const url = new URL(request.url);
		const what = `${request.method} ${url.pathname}`;
		try {
			if (what === "GET /up") return json({ ok: !!env.CLIENT_ID && !!env.CLIENT_SECRET });
			if (!env.CLIENT_ID || !env.CLIENT_SECRET) return page("Not ready yet", "<p>Haven's connect service isn't finished. In your house, use a token instead.</p>", 503);
			if (what === "GET /") return ask(url);
			if (what === "POST /go") return await go(request, url, env);
			if (what === "GET /back") return await back(request, url, env);
			if (what === "POST /token" || what === "POST /done") {
				const body = await request.json().catch(() => null);
				if (!body || typeof body !== "object") return json({ error: "incomplete" }, 400);
				return await (url.pathname === "/token" ? swap(body, url, env) : done(body, env));
			}
			return page("Nothing here", "<p>There's no page at this address.</p>", 404);
		} catch {
			// Not what went wrong: the words could have a code in them.
			return request.method === "POST" && url.pathname !== "/go" ? json({ error: "unreachable" }, 502) : lost("Something went wrong on the way to Supabase.");
		}
	},
};
