/**
 * Haven's releases, and how this house takes one.
 *
 * Pressing Update does two things, in this order:
 *   1. the database takes the new version's files. They only ever add, so the
 *      version that's running carries on as it was.
 *   2. Cloudflare is asked to build the house again, which builds the newest
 *      release (scripts/house.mjs). A build that fails deploys nothing.
 * So wherever it stops, the house still works.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchWithTimeout } from "./http";
import { roomFile } from "./house-files";
import { NeedsPaste, behind, catchUp, putIn, roomsIn, versionsIn } from "./house-rooms";

const REPO = "rainbowllamaspatula/haven-os";
const UPDATE = "house.update";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** A build that hasn't said anything for this long isn't going to. Cloudflare stops one at 20 minutes. */
const TOO_LONG_MS = 30 * 60_000;

export type Release = { version: string; date: string; new: string[] };
type Update = { to: string; build: string; at: string };

const numbers = (v: string): number[] | null => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number) ?? null;
export function newer(a: string, b: string): boolean {
	const x = numbers(a);
	const y = numbers(b);
	if (!x || !y) return !!x;
	const i = x.findIndex((n, at) => n !== y[at]);
	return i >= 0 && x[i] > y[i];
}

// ── What's out there ────────────────────────────────────────────────────────

/** GitHub sends /releases/latest on to the newest release's own page. Asking that way isn't rationed, as its API is. */
export async function newestRelease(): Promise<string | null> {
	const res = await fetchWithTimeout(`https://github.com/${REPO}/releases/latest`, { redirect: "manual" }, { service: "github", timeoutMs: 10_000 });
	const to = res.headers.get("location") ?? "";
	const tag = /\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec(to)?.[1];
	if (tag) return tag;
	if (/\/releases\/?$/.test(to)) return null;
	throw new Error(`GitHub didn't say what the newest version is (it answered ${res.status}).`);
}

async function fileAt(version: string, path: string): Promise<string> {
	const res = await fetchWithTimeout(`https://raw.githubusercontent.com/${REPO}/v${version}/${path}`, {}, { service: "github", timeoutMs: 15_000 });
	if (!res.ok) throw new Error(`Couldn't read ${path} from version ${version} (GitHub answered ${res.status}).`);
	return res.text();
}

/** What each version since the one running brings, newest first. */
export async function newsSince(running: string, newest: string): Promise<Release[]> {
	const said = JSON.parse(await fileAt(newest, "whats-new.json")) as { releases?: Release[] };
	return (said.releases ?? []).filter((r) => newer(r.version, running) && !newer(r.version, newest));
}

// ── Cloudflare ──────────────────────────────────────────────────────────────

type Build = { build_uuid: string; status: string; build_outcome: string | null; trigger?: { trigger_uuid?: string } };

/** Cloudflare won't start a build with the token this house has. */
export class NeedsToken extends Error {
	constructor() {
		super("The house's Cloudflare token isn't allowed to start a build.");
	}
}

async function builds<T>(env: Env, db: SupabaseClient, path: string, body?: unknown): Promise<T> {
	const { data } = await db.from("preferences").select("value").eq("key", "cf.account_id").maybeSingle();
	const account = env.CF_ACCOUNT_ID || (typeof data?.value === "string" ? data.value : "");
	if (!account || !env.CF_SECRETS_STORE_TOKEN) throw new NeedsToken();
	const res = await fetchWithTimeout(
		`https://api.cloudflare.com/client/v4/accounts/${account}/builds/${path}`,
		{
			method: body ? "POST" : "GET",
			headers: { Authorization: `Bearer ${env.CF_SECRETS_STORE_TOKEN}`, "Content-Type": "application/json" },
			...(body ? { body: JSON.stringify(body) } : {}),
		},
		{ service: "cloudflare", timeoutMs: 20_000 },
	);
	const said = (await res.json().catch(() => null)) as { success?: boolean; result?: T; errors?: { message?: string }[] } | null;
	// A token of the wrong kind is "Invalid token"; one without the permission is an authentication error.
	if (res.status === 401 || res.status === 403) throw new NeedsToken();
	if (!res.ok || said?.success === false || !said?.result) {
		throw new Error(`Cloudflare said no: ${said?.errors?.map((e) => e.message).filter(Boolean).join("; ") || `it answered ${res.status}`}.`);
	}
	return said.result;
}

/** The line a build that stopped leaves behind, to say why (scripts/house.mjs). */
async function whyItStopped(env: Env, db: SupabaseClient, build: string): Promise<string | null> {
	const log = await builds<unknown>(env, db, `builds/${build}/logs`).catch(() => null);
	return /haven stopped: ((?:\\.|[^"\\\n])+)/.exec(JSON.stringify(log) ?? "")?.[1].replace(/\\n.*$/, "").replace(/\\(.)/g, "$1") ?? null;
}

// ── Taking one ──────────────────────────────────────────────────────────────

async function lastUpdate(db: SupabaseClient): Promise<Update | null> {
	const { data, error } = await db.from("preferences").select("value").eq("key", UPDATE).maybeSingle();
	if (error) throw new Error(`Couldn't read how the last update went: ${error.message}`);
	const v = data?.value as Partial<Update> | null;
	return v?.to && v.build && v.at ? (v as Update) : null;
}

export type Progress = { to: string; state: "building" | "done" | "failed"; at: string; why?: string };

/** How the last update is going, or went. Nothing to say: null. */
export async function progress(env: Env, db: SupabaseClient): Promise<Progress | null> {
	const last = await lastUpdate(db);
	if (!last) return null;
	const { to, at, build } = last;
	if (env.HAVEN_VERSION && !newer(to, env.HAVEN_VERSION)) return { to, at, state: "done" };
	const old = Date.now() - Date.parse(at) > TOO_LONG_MS;
	const b = await builds<Build>(env, db, `builds/${build}`).catch((err) => {
		console.error("asking about the build:", err);
		return null;
	});
	if (b?.status === "stopped" && b.build_outcome !== "success") {
		return { to, at, state: "failed", why: (await whyItStopped(env, db, build)) ?? "Cloudflare didn't finish building it." };
	}
	// Built, and about to be the one that answers.
	if (!old) return { to, at, state: "building" };
	return { to, at, state: "failed", why: "Cloudflare never said it was finished." };
}

/** Whether the database can take an update: yes, or it needs its one last paste. */
export async function databaseReady(db: SupabaseClient): Promise<boolean> {
	try {
		await versionsIn(db);
		return true;
	} catch (err) {
		if (err instanceof NeedsPaste) return false;
		throw err;
	}
}

/** The new version's files that this database hasn't had, for the rooms it has. */
async function newFiles(db: SupabaseClient, version: string) {
	const here = await roomsIn(db);
	const texts = await Promise.all(["core", ...[...here].filter((r) => r !== "front_room")].map((r) => fileAt(version, `supabase/rooms/${r}.sql`)));
	return behind(db, texts.map(roomFile));
}

export async function startUpdate(env: Env, db: SupabaseClient): Promise<Progress> {
	const going = await progress(env, db);
	if (going?.state === "building") return going;

	const running = env.HAVEN_VERSION ?? "";
	if (!UUID.test(env.HAVEN_BUILD ?? "")) throw new Error("This house wasn't built by Cloudflare, so it can't ask to be built again.");
	const to = await newestRelease();
	if (!to || !newer(to, running)) throw new Error("This house is on the newest version already.");

	// The build this house came from knows what starts another. Asked first, so a
	// token that can't do it is found out before anything has been touched.
	const trigger = (await builds<Build>(env, db, `builds/${env.HAVEN_BUILD}`)).trigger?.trigger_uuid;
	if (!trigger || !UUID.test(trigger)) throw new Error("Cloudflare found this house's build, but not what started it.");

	// Whatever this version was still owed, then what the new one brings.
	await catchUp(db);
	for (const file of await newFiles(db, to)) await putIn(db, file);

	const build = await builds<Build>(env, db, `triggers/${trigger}/builds`, { branch: env.HAVEN_BRANCH || "main" });
	const update: Update = { to, build: build.build_uuid, at: new Date().toISOString() };
	const { error } = await db.from("preferences").upsert({ key: UPDATE, value: update, updated_at: update.at }, { onConflict: "key" });
	if (error) throw new Error(`The build has started, but the house couldn't make a note of it: ${error.message}`);
	return { to, at: update.at, state: "building" };
}
