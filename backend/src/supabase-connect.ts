/**
 * The Connect button: permission from Supabase, through Haven's connect service
 * (connect/README.md), instead of a token copied by hand.
 *
 * For each try the house makes a puzzle and keeps the answer, so what comes back
 * is no use to anyone else. The permission is kept here, scrambled, only while
 * the database is being built. Then it's handed back to Supabase and forgotten.
 */
import { seal, unseal } from "./house-keys";

const SERVICE = "https://haven-connect.pages.dev";
const AT = "house/connect.json";
const PUZZLE = "connect: the puzzle's answer";
const PERMISSION = "connect: the permission";
/** For a try, and for what came of it. Building takes a minute or two. */
const HOUR_MS = 3_600_000;

const service = (env: Env): string => (env as { HAVEN_CONNECT?: string }).HAVEN_CONNECT || SERVICE;
const url64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (): string => url64(crypto.getRandomValues(new Uint8Array(32)));

type Kept = { until: number; nonce?: string; puzzle?: unknown; permission?: unknown };
const read = async (env: Env): Promise<Kept | null> => {
	const v = (await (await env.VOICE_NOTES.get(AT))?.json().catch(() => null)) as Kept | null | undefined;
	return typeof v?.until === "number" ? v : null;
};
const write = (env: Env, v: Kept) => env.VOICE_NOTES.put(AT, JSON.stringify(v), { httpMetadata: { contentType: "application/json" } });

const ask = (env: Env, path: string, body: unknown): Promise<Response> =>
	fetch(service(env) + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });

/** Where to send the owner. Null when the service isn't there, so they can use a token instead of meeting a dead page. */
export async function startConnect(env: Env, house: string): Promise<string | null> {
	const up = await fetch(`${service(env)}/up`, { signal: AbortSignal.timeout(8_000) })
		.then((r) => r.json() as Promise<{ ok?: boolean }>)
		.catch(() => null);
	if (!up?.ok) return null;
	const nonce = random();
	const answer = random();
	const challenge = url64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(answer))));
	await handBack(env);
	await write(env, { until: Date.now() + HOUR_MS, nonce, puzzle: await seal(env.SESSION_SECRET, PUZZLE, answer) });
	return `${service(env)}/?${new URLSearchParams({ house, nonce, challenge })}`;
}

/** What they came back with. False when it isn't the try this house made, or Supabase won't have it. */
export async function finishConnect(env: Env, code: unknown, nonce: unknown): Promise<boolean> {
	const kept = await read(env);
	if (!kept?.nonce || kept.until < Date.now() || typeof code !== "string" || !code || nonce !== kept.nonce) return false;
	const verifier = await unseal(env.SESSION_SECRET, PUZZLE, kept.puzzle);
	// One go at each: a code that's been tried is spent.
	await env.VOICE_NOTES.delete(AT);
	if (!verifier) return false;
	const res = await ask(env, "/token", { code, verifier }).catch(() => null);
	const said = (await res?.json().catch(() => null)) as { access_token?: string; refresh_token?: string | null } | null | undefined;
	if (!res?.ok || !said?.access_token) return false;
	await write(env, { until: Date.now() + HOUR_MS, permission: await seal(env.SESSION_SECRET, PERMISSION, JSON.stringify([said.access_token, said.refresh_token ?? null])) });
	return true;
}

async function permission(env: Env, kept: Kept | null): Promise<[access: string, refresh: string | null] | null> {
	if (!kept?.permission) return null;
	const open = await unseal(env.SESSION_SECRET, PERMISSION, kept.permission);
	return open ? (JSON.parse(open) as [string, string | null]) : null;
}

/** The permission, while there is one. */
export async function connected(env: Env): Promise<string | null> {
	const kept = await read(env);
	return kept && kept.until > Date.now() ? ((await permission(env, kept))?.[0] ?? null) : null;
}

/** Finished with it. If the service can't be reached it's forgotten all the same, and runs out by itself in a day. */
export async function handBack(env: Env): Promise<void> {
	const had = await permission(env, await read(env));
	if (had?.[1]) {
		const res = await ask(env, "/done", { refresh_token: had[1] }).catch(() => null);
		if (!res?.ok) console.error("the permission from Supabase couldn't be handed back, so it was only forgotten");
	}
	await env.VOICE_NOTES.delete(AT);
}

/** Each minute in a house with no database: permission nobody went on to use doesn't lie around. */
export async function whileWaiting(env: Env): Promise<void> {
	if (env.ENVIRONMENT !== "production" || !env.SESSION_SECRET) return;
	const kept = await read(env);
	if (kept && kept.until < Date.now()) await handBack(env);
}
