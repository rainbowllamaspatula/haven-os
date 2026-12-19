/**
 * Building the house's database, with permission from its owner's Supabase account.
 *
 * The permission is a token: one they copied from their account page, or one the
 * Connect button got. It's used for these few calls and never kept or logged.
 * What each call needs is in Supabase's API reference (api.supabase.com/api/v1).
 */
import { createClient } from "@supabase/supabase-js";
import SETUP from "../../supabase/setup.sql";
import { addressOf, forgetMade, noteMade, noteReady, whereItIs } from "./house-database";

const API = "https://api.supabase.com/v1";

/** Something the owner can put right, in words for them. */
export class Refused extends Error {}
/** The permission itself is what's wrong: it's run out, or there isn't enough of it. */
export class Denied extends Refused {}

type Answer = { status: number; ok: boolean; said: unknown };
async function ask(token: string, method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 30_000): Promise<Answer> {
	// Not http.ts's fetch: that needs this-house.ts, which needs this.
	const res = await fetch(API + path, {
		method,
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		...(body ? { body: JSON.stringify(body) } : {}),
		signal: AbortSignal.timeout(timeoutMs),
	});
	return { status: res.status, ok: res.ok, said: await res.json().catch(() => null) };
}
const words = (a: Answer): string => {
	const m = (a.said as { message?: unknown } | null)?.message;
	return typeof m === "string" && m ? m : `it answered ${a.status}`;
};

/** What went wrong, for every call alike. */
function refusal(a: Answer, doing: string): Refused {
	if (a.status === 401) return new Denied("Supabase didn't accept that token. Copy it again, all of it, or make a new one.");
	if (a.status === 403) return new Denied(`That token isn't allowed to ${doing}. Make a new one with every permission on the list.`);
	if (a.status === 429) return new Refused("Supabase asked us to slow down. Wait a minute, then try again.");
	return new Refused(`Supabase wouldn't ${doing}: ${words(a)}.`);
}

export type Organisation = { slug: string; name: string };
export async function organisations(token: string): Promise<Organisation[]> {
	const a = await ask(token, "GET", "/organizations");
	if (!a.ok || !Array.isArray(a.said)) throw refusal(a, "show your organisations");
	return (a.said as { slug?: string; id?: string; name?: string }[]).map((o) => ({ slug: String(o.slug ?? o.id ?? ""), name: String(o.name ?? "") })).filter((o) => o.slug);
}

/** Where a database can live: Supabase's own list of places. */
export const CITIES = [
	"ap-southeast-2", "ap-southeast-1", "ap-northeast-1", "ap-northeast-2", "ap-east-1", "ap-south-1",
	"eu-west-2", "eu-west-1", "eu-west-3", "eu-central-1", "eu-central-2", "eu-north-1",
	"us-east-1", "us-east-2", "us-west-1", "us-west-2", "ca-central-1", "sa-east-1",
] as const;

const FULL =
	"Your Supabase account already has its two free projects, which is all it allows. In Supabase, pause or delete one you don't need, then come back and try again.";

/** Asks for the project. One that's been asked for already is the one it goes on with. */
export async function makeProject(env: Env, token: string, organisation: string, city: string): Promise<void> {
	if ((await whereItIs(env)).is !== "none") return;
	if (!(CITIES as readonly string[]).includes(city)) throw new Refused("Pick a city from the list.");
	if (!/^[\w-]+$/.test(organisation)) throw new Refused("Pick an organisation from the list.");
	const bytes = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
	const a = await ask(token, "POST", "/projects", {
		// Supabase won't have two of the same name, and an owner may have tried before.
		name: `haven-${bytes(2)}`,
		organization_slug: organisation,
		// Nothing in the house ever uses it, so it isn't kept. The owner can set a new one in Supabase.
		db_pass: bytes(24),
		region_selection: { type: "specific", code: city },
	});
	if (!a.ok) {
		const e = (a.said as { error?: { code?: string; feature?: string } } | null)?.error;
		if (e?.feature === "free_project_limit" || /maximum limits for the number of active free projects/i.test(words(a))) throw new Refused(FULL);
		throw refusal(a, "make a project");
	}
	const p = a.said as { ref?: string; id?: string } | null;
	await noteMade(env, String(p?.ref ?? p?.id ?? ""));
}

export type Built = { is: "ready" } | { is: "waiting"; for: "project" | "tables" | "key"; why?: string };

/**
 * One go at finishing it. Safe to ask again and again, which is how the wizard
 * waits: a new project takes a little while to answer. The setup file can be run
 * twice with no harm, so a go that stopped halfway is simply done over.
 */
export async function buildDatabase(env: Env, token: string): Promise<Built> {
	const now = await whereItIs(env);
	if (now.is === "ready") return { is: "ready" };
	if (now.is === "none") throw new Refused("There's no project to build in yet.");
	const { ref } = now;

	const project = await ask(token, "GET", `/projects/${ref}`);
	if (project.status === 404 || project.status === 403) {
		if (now.is === "shut") throw new Refused(`That Supabase account can't see your house's own project (${ref}). Use the account it's in.`);
		if (project.status === 404) {
			await forgetMade(env);
			throw new Refused("That project isn't in your Supabase account any more. Let's make it again.");
		}
	}
	if (!project.ok) throw refusal(project, "show the new project");
	const status = (project.said as { status?: string } | null)?.status;
	if (status === "INACTIVE") throw new Refused("Your project is paused. In Supabase, open it and press Restore project, then come back and try again.");
	if (status !== "ACTIVE_HEALTHY") return { is: "waiting", for: "project", why: status };

	// A house that's only lost its key has its tables, and everything in them. They're left alone.
	if (now.is === "made") {
		const sql = await ask(token, "POST", `/projects/${ref}/database/query`, { query: SETUP }, 60_000);
		if (sql.status === 401 || sql.status === 403) throw refusal(sql, "build your database");
		if (!sql.ok) return { is: "waiting", for: "tables", why: words(sql) };
	}

	const keys = await ask(token, "GET", `/projects/${ref}/api-keys?reveal=true`);
	if (!keys.ok || !Array.isArray(keys.said)) throw refusal(keys, "read your project's keys");
	const all = keys.said as { type?: string; name?: string; api_key?: string | null }[];
	const key = all.find((k) => k.type === "secret" && /^sb_secret_[\w-]+$/.test(k.api_key ?? "")) ?? all.find((k) => k.name === "service_role" && /^eyJ[\w.-]+$/.test(k.api_key ?? ""));
	if (!key?.api_key) throw new Denied("Supabase showed your project's keys with the secret part hidden. Make a new token with every permission on the list.");

	// Only a key that opens it is worth keeping. A new table takes the API a moment to notice.
	const db = createClient(addressOf(ref), key.api_key, { auth: { persistSession: false, autoRefreshToken: false } });
	const { error } = await db.from("rooms").select("name").limit(1);
	if (error) return { is: "waiting", for: "key", why: error.message };
	await noteReady(env, ref, key.api_key);
	return { is: "ready" };
}
