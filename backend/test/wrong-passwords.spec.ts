import { describe, expect, it } from "vitest";
import { pretendDb } from "./pretend-db";
import { TRIES, WINDOW_MS, rightOne, waitFor, wrongOne } from "../src/wrong-passwords";

// A Haven house counts wrong passwords itself: nothing else does it for it.
const from = (ip: string) => new Request("https://house.test/api/login", { headers: { "CF-Connecting-IP": ip } });
const SECRET = "made-up-session-secret-of-thirty-chars";
const T0 = Date.UTC(2026, 11, 18, 10, 0);

function house() {
	const h = pretendDb({ preferences: [] });
	// The pretend table only needs the two deletes this uses.
	const db = h.db() as unknown as { from: (t: string) => Record<string, unknown> };
	const from_ = db.from.bind(db);
	db.from = (t: string) => ({
		...from_(t),
		delete: () => ({
			eq: async (_c: string, key: string) => {
				h.tables.preferences = h.tables.preferences.filter((r) => r.key !== key);
				return { error: null };
			},
			like: (_c: string, prefix: string) => ({
				lt: async (_d: string, before: string) => {
					h.tables.preferences = h.tables.preferences.filter((r) => !(String(r.key).startsWith(prefix.replace("%", "")) && String(r.updated_at) < before));
					return { error: null };
				},
			}),
		}),
	});
	return { h, db: db as never };
}

describe("wrong passwords, counted by the house", () => {
	it(`lets an address try ${TRIES} times, then makes it wait a quarter of an hour`, async () => {
		const { db } = house();
		for (let i = 1; i < TRIES; i++) expect(await wrongOne(db, from("203.0.113.9"), SECRET, T0 + i)).toBe(0);
		expect(await wrongOne(db, from("203.0.113.9"), SECRET, T0 + TRIES)).toBe(15);
		expect(await waitFor(db, from("203.0.113.9"), SECRET, T0 + 60_000)).toBe(15);
		expect(await waitFor(db, from("203.0.113.9"), SECRET, T0 + WINDOW_MS + TRIES + 1)).toBe(0);
	});

	it("doesn't make anyone else wait, so a stranger can't lock the owner out", async () => {
		const { db } = house();
		for (let i = 0; i < TRIES; i++) await wrongOne(db, from("203.0.113.9"), SECRET, T0 + i);
		expect(await waitFor(db, from("198.51.100.7"), SECRET, T0 + 10)).toBe(0);
	});

	it("starts an address again after the right password", async () => {
		const { db } = house();
		for (let i = 0; i < TRIES - 1; i++) await wrongOne(db, from("203.0.113.9"), SECRET, T0 + i);
		await rightOne(db, from("203.0.113.9"), SECRET);
		expect(await wrongOne(db, from("203.0.113.9"), SECRET, T0 + 100)).toBe(0);
	});

	it("forgets wrong ones older than a quarter of an hour", async () => {
		const { db } = house();
		for (let i = 0; i < TRIES - 1; i++) await wrongOne(db, from("203.0.113.9"), SECRET, T0 + i);
		expect(await wrongOne(db, from("203.0.113.9"), SECRET, T0 + WINDOW_MS + 1000)).toBe(0);
	});

	it("keeps no address, only a keyed hash of it, and clears counts a day old", async () => {
		const { h, db } = house();
		await wrongOne(db, from("203.0.113.9"), SECRET, T0);
		expect(JSON.stringify(h.tables.preferences)).not.toContain("203.0.113.9");
		expect(h.tables.preferences[0].key).toMatch(/^door\.[0-9a-f]{24}$/);
		await wrongOne(db, from("198.51.100.7"), SECRET, T0 + 2 * 86_400_000);
		expect(h.tables.preferences).toHaveLength(1);
	});
});
