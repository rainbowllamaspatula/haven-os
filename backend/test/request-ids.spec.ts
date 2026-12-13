import { describe, it, expect, vi } from "vitest";
import { once, requestIdOf, type Remembered, type RequestIdStore } from "../src/request-ids";

// Request ids (Wave 3, 6 Dec 2026): the same create, asked for twice, is only
// done once. The rule is tested here against a pretend table.

const CORS = { "Access-Control-Allow-Origin": "*" };
const quick = async () => {};
const ID = "3f6c2a10-9b7e-4c1d-8a55-0e2f6d7b9c01";

function table() {
	const rows = new Map<string, Remembered>();
	const store: RequestIdStore = {
		async claim(id) {
			if (rows.has(id)) return false;
			rows.set(id, { status: null, body: null });
			return true;
		},
		async read(id) {
			return rows.get(id) ?? null;
		},
		async remember(id, status, body) {
			rows.set(id, { status, body });
		},
		async forget(id) {
			rows.delete(id);
		},
	};
	return { rows, store };
}

const created = (n: number) => Response.json({ ok: true, item: { id: `piece-${n}` } }, { headers: CORS });

describe("which requests carry an id", () => {
	const u = (s: string) => new URL(s);
	it("a write with a well-formed id does", () => {
		expect(requestIdOf("POST", u(`https://vale.test/api/wardrobe/item?_rid=${ID}`))).toBe(ID);
	});
	it("a read never does, whatever its address says", () => {
		expect(requestIdOf("GET", u(`https://vale.test/api/wardrobe/state?_rid=${ID}`))).toBeNull();
	});
	it("an id that isn't the right shape is ignored (it goes into a database key)", () => {
		for (const bad of ["short", "has spaces in it here", "'; drop table request_ids; --", "a".repeat(65), ""]) {
			expect(requestIdOf("POST", u(`https://vale.test/api/x?_rid=${encodeURIComponent(bad)}`))).toBeNull();
		}
	});
});

describe("the same create, asked for twice", () => {
	it("is done once, and the second asker gets the first answer", async () => {
		const t = table();
		let made = 0;
		const work = async () => created(++made);

		const first = await once(t.store, ID, work, CORS, quick);
		const second = await once(t.store, ID, work, CORS, quick);

		expect(made).toBe(1); // one piece, not two
		expect(await first.json()).toEqual({ ok: true, item: { id: "piece-1" } });
		expect(await second.json()).toEqual({ ok: true, item: { id: "piece-1" } }); // the same piece
		expect(second.headers.get("X-Replayed")).toBe("1");
		expect(second.headers.get("Access-Control-Allow-Origin")).toBe("*"); // readable from the sandbox too
	});

	it("a retry that arrives while the first is still working waits for it, and does not start a second", async () => {
		const t = table();
		let made = 0;
		let finish!: () => void;
		const slow = () =>
			new Promise<Response>((resolve) => {
				made++;
				finish = () => resolve(created(made));
			});

		const first = once(t.store, ID, slow, CORS, quick);
		await Promise.resolve();
		// The retry: the first hasn't answered yet. Its pause is where we let the first finish.
		let waited = 0;
		const second = once(
			t.store,
			ID,
			async () => {
				made++;
				return created(made);
			},
			CORS,
			async () => {
				if (++waited === 2) finish();
				await new Promise((r) => setTimeout(r, 1)); // a real pause, as in life: the first needs a moment to record its answer
			},
		);

		const [a, b] = await Promise.all([first, second]);
		expect(made).toBe(1);
		expect(await a.json()).toEqual({ ok: true, item: { id: "piece-1" } });
		expect(await b.json()).toEqual({ ok: true, item: { id: "piece-1" } });
	});

	it("if the first never finishes, the retry is told so rather than making a second", async () => {
		const t = table();
		await t.store.claim(ID); // a first run that is stuck
		let made = 0;
		const res = await once(t.store, ID, async () => created(++made), CORS, quick);
		expect(made).toBe(0);
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ ok: false, in_progress: true });
	});

	it("different ids are different requests", async () => {
		const t = table();
		let made = 0;
		await once(t.store, ID, async () => created(++made), CORS, quick);
		await once(t.store, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", async () => created(++made), CORS, quick);
		expect(made).toBe(2);
	});
});

describe("when the work fails", () => {
	it("a refusal is not remembered, so the same id can be tried again and can succeed", async () => {
		const t = table();
		const refused = await once(t.store, ID, async () => Response.json({ ok: false, error: "It needs a name." }, { status: 400 }), CORS, quick);
		expect(refused.status).toBe(400);
		expect(t.rows.has(ID)).toBe(false);

		const again = await once(t.store, ID, async () => created(1), CORS, quick);
		expect(await again.json()).toEqual({ ok: true, item: { id: "piece-1" } });
	});

	it("a crash lets go of the id too", async () => {
		const t = table();
		await expect(
			once(
				t.store,
				ID,
				async () => {
					throw new Error("boom");
				},
				CORS,
				quick,
			),
		).rejects.toThrow("boom");
		expect(t.rows.has(ID)).toBe(false);
	});

	it("a retry waiting on a first run that then fails takes over and does the work", async () => {
		const t = table();
		await t.store.claim(ID); // a first run, in flight
		let made = 0;
		let waited = 0;
		const res = await once(t.store, ID, async () => created(++made), CORS, async () => {
			if (++waited === 1) await t.store.forget(ID); // the first run fails and lets go
		});
		expect(made).toBe(1);
		expect(await res.json()).toEqual({ ok: true, item: { id: "piece-1" } });
	});
});

describe("when the table of ids can't be reached", () => {
	it("the save goes ahead without the protection: the safety net never blocks a save", async () => {
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		const broken: RequestIdStore = {
			claim: async () => {
				throw new Error("relation request_ids does not exist");
			},
			read: async () => null,
			remember: async () => {},
			forget: async () => {},
		};
		const res = await once(broken, ID, async () => created(1), CORS, quick);
		expect(await res.json()).toEqual({ ok: true, item: { id: "piece-1" } });
		quiet.mockRestore();
	});

	it("a save that worked is still sent back when remembering it fails", async () => {
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		const t = table();
		const store: RequestIdStore = {
			...t.store,
			remember: async () => {
				throw new Error("write failed");
			},
		};
		const res = await once(store, ID, async () => created(1), CORS, quick);
		expect(await res.json()).toEqual({ ok: true, item: { id: "piece-1" } });
		quiet.mockRestore();
	});
});
