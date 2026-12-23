import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingMissing, whenMissing } from "../src/config";

// A new house has saved none of the Hearth's settings. That isn't a fault: the
// room opens with what Home Assistant shows, and Goodnight says what it needs.

const rows: Record<string, unknown> = {};
let broken = false;

vi.mock("@supabase/supabase-js", () => ({
	createClient: () => ({
		from: () => ({
			select: () => ({
				eq: (_: string, key: string) => ({
					maybeSingle: async () => (broken ? { data: null, error: { message: "the database is away" } } : { data: key in rows ? { value: rows[key] } : null, error: null }),
				}),
			}),
		}),
	}),
}));
vi.mock("../src/home", async (original) => ({ ...(await original<object>()), getHomeCached: async () => ({ lights: [], vacuums: [{ name: "Robo" }] }) }));

const ask = async (method: string, path: string) => {
	const { handleHearth } = await import("../src/routes/hearth");
	const url = new URL(`https://house.test${path}`);
	const answer = await handleHearth(new Request(url, { method }) as never, url, {} as Env, {} as never, {} as never);
	return { status: answer!.status, body: (await answer!.json()) as Record<string, unknown> };
};

afterEach(() => {
	for (const k of Object.keys(rows)) delete rows[k];
	broken = false;
});

describe("the Hearth in a new house", () => {
	it("opens, with no vacuums or speakers chosen", async () => {
		const { status, body } = await ask("GET", "/api/home");
		expect(status).toBe(200);
		expect(body).toMatchObject({ ok: true, home: { vacuums: [{ name: "Robo" }] }, rosters: { vacuums: [], audio: { everywhere: null, areas: [] } } });
	});

	it("shows what was chosen, once it is", async () => {
		rows["hearth.vacuums"] = [{ name: "Robo", areas: ["Kitchen"] }];
		const { body } = await ask("GET", "/api/home");
		expect(body).toMatchObject({ rosters: { vacuums: [{ name: "Robo", areas: ["Kitchen"] }], audio: { areas: [] } } });
	});

	it("still says so when a setting is wrong, or can't be read", async () => {
		rows["hearth.vacuums"] = "nonsense";
		expect((await ask("GET", "/api/home")).body).toMatchObject({ ok: false, error: expect.stringContaining("hearth.vacuums is invalid") });
		broken = true;
		expect((await ask("GET", "/api/home")).body).toMatchObject({ ok: false, error: expect.stringContaining("the database is away") });
	});

	it("says Goodnight has no light yet, and that nothing was touched", async () => {
		const { body } = await ask("POST", "/api/home/goodnight");
		expect(body).toMatchObject({ ok: false, unset: true, partial: false });
	});
});

describe("whenMissing", () => {
	it("lets only a setting never saved through", () => {
		expect(whenMissing(7)(new SettingMissing("x"))).toBe(7);
		expect(() => whenMissing(7)(new Error("x"))).toThrow("x");
	});
});
