import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hashPassword, checkHousePassword, setupRequired } from "../src/setup";

// First-run setup (Haven fork). auth.ts is untouched — these tests pin the
// wiring AROUND it: env password wins byte-for-byte, hash path only when the
// env secret is absent, and our install can never present as virgin.

// A preferences table to hold in your head: rows by key, and the few questions setup asks.
function prefs(rows: Record<string, unknown> = {}, inserts: unknown[] = []) {
	const table = new Map(Object.entries(rows));
	const db = {
		from: () => ({
			select: () => ({
				eq: (_c: string, key: string) => ({
					maybeSingle: async () => ({ data: table.has(key) ? { value: table.get(key) } : null, error: null }),
				}),
				in: async (_c: string, keys: string[]) => ({ data: keys.filter((k) => table.has(k)).map((key) => ({ key })), error: null }),
			}),
			insert: async (v: { key: string; value: unknown }) => {
				inserts.push(v);
				table.set(v.key, v.value);
				return { error: null };
			},
			upsert: async (v: { key: string; value: unknown }, o?: { ignoreDuplicates?: boolean }) => {
				if (!(o?.ignoreDuplicates && table.has(v.key))) table.set(v.key, v.value);
				return { error: null };
			},
		}),
	};
	return { db: db as unknown as SupabaseClient, table };
}
const dbWith = (row: unknown | null, inserts: unknown[] = []): SupabaseClient => prefs(row === null ? {} : { "auth.password": row }, inserts).db;

const ENV_WITH_PASSWORD = { VALE_PASSWORD: "our-house-password" } as unknown as Env;
const ENV_WITHOUT = { VALE_PASSWORD: "" } as unknown as Env;

describe("checkHousePassword", () => {
	it("env password wins — exact match passes, wrong fails, DB never consulted", async () => {
		// A db stub that throws if touched: the env path must not read it.
		const explosive = {
			from: () => {
				throw new Error("the env path must never read the DB");
			},
		} as unknown as SupabaseClient;
		expect(await checkHousePassword(ENV_WITH_PASSWORD, explosive, "our-house-password")).toBe(true);
		expect(await checkHousePassword(ENV_WITH_PASSWORD, explosive, "wrong")).toBe(false);
	});

	it("hash path: a stored PBKDF2 row verifies the right password and refuses the wrong one", async () => {
		const stored = await hashPassword("steffs-password");
		const db = dbWith(stored);
		expect(await checkHousePassword(ENV_WITHOUT, db, "steffs-password")).toBe(true);
		expect(await checkHousePassword(ENV_WITHOUT, db, "not-it")).toBe(false);
	});

	it("no env password and no row = nothing passes (never an open door)", async () => {
		const db = dbWith(null);
		expect(await checkHousePassword(ENV_WITHOUT, db, "")).toBe(false);
		expect(await checkHousePassword(ENV_WITHOUT, db, "anything")).toBe(false);
	});
});

describe("setupRequired", () => {
	it("an env-password install (ours) is never virgin — no DB read", async () => {
		const explosive = {
			from: () => {
				throw new Error("must not be read");
			},
		} as unknown as SupabaseClient;
		expect(await setupRequired(ENV_WITH_PASSWORD, explosive)).toBe(false);
	});

	it("no env password + no stored hash = virgin", async () => {
		expect(await setupRequired(ENV_WITHOUT, dbWith(null))).toBe(true);
	});

	it("no env password + a stored hash = configured, and it's marked so from then on", async () => {
		const house = prefs({ "auth.password": await hashPassword("x".repeat(10)) });
		expect(await setupRequired(ENV_WITHOUT, house.db)).toBe(false);
		expect(house.table.has("house.set_up")).toBe(true);
	});

	it("once set up, it stays set up, even with the password gone (Wave 7b)", async () => {
		expect(await setupRequired(ENV_WITHOUT, prefs({ "house.set_up": { at: "2026-12-18T00:00:00Z" } }).db)).toBe(false);
	});
});
