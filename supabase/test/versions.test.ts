/**
 * The version swaps behind the Fuse Box: which prompt is live, and which theme.
 *
 * What they promise: at most one version is live, a swap that fails leaves the
 * old one live, and no version is ever lost.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { newHouse } from "./rooms.ts";

const NOBODY = "00000000-0000-0000-0000-000000000000";
let db: PGlite;
const call = async (sql: string, params: unknown[] = []): Promise<string> => (await db.query<{ r: string }>(`select ${sql} as r`, params)).rows[0].r;
const live = async (table: string) => (await db.query<{ id: string }>(`select id from ${table} where is_active`)).rows.map((r) => r.id);
const count = async (table: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n;

before(async () => {
	db = await newHouse();
});
after(async () => {
	await db.close();
});
beforeEach(async () => {
	await db.exec("truncate prompt_versions, decor_theme_versions");
});

describe("prompt versions", () => {
	const save = (text: string | null) => call("save_prompt_version($1, 'a note')", [text]);

	it("a saved version is live at once, and the one before it is kept", async () => {
		await save("one");
		const two = await save("two");
		assert.deepEqual(await live("prompt_versions"), [two]);
		assert.equal(await count("prompt_versions"), 2);
	});

	it("an older one can be put back", async () => {
		const one = await save("one");
		await save("two");
		await call("activate_prompt_version($1)", [one]);
		assert.deepEqual(await live("prompt_versions"), [one]);
	});

	it("putting back the one that is live already leaves it live", async () => {
		const one = await save("one");
		await call("activate_prompt_version($1)", [one]);
		assert.deepEqual(await live("prompt_versions"), [one]);
	});

	it("an empty prompt is refused, and the live one stays live", async () => {
		const one = await save("one");
		for (const bad of [null, "", "   "]) await assert.rejects(save(bad), /must not be empty/);
		assert.deepEqual(await live("prompt_versions"), [one]);
		assert.equal(await count("prompt_versions"), 1);
	});

	it("a version that isn't there is refused, and the live one stays live", async () => {
		const one = await save("one");
		await assert.rejects(call("activate_prompt_version($1)", [NOBODY]), /no prompt version/);
		assert.deepEqual(await live("prompt_versions"), [one]);
	});

	it("two live at once can't be stored", async () => {
		await save("one");
		await assert.rejects(db.query("insert into prompt_versions (content, is_active) values ('two', true)"));
	});
});

describe("theme versions", () => {
	const save = (name: string | null, tokens: unknown = { light: {} }) => call("save_decor_version($1, $2::jsonb)", [name, tokens === null ? null : JSON.stringify(tokens)]);

	it("a new theme is saved, not put on", async () => {
		await save("VDS");
		assert.deepEqual(await live("decor_theme_versions"), []);
	});

	it("saving over the theme that is on puts the new version on", async () => {
		await call("activate_decor_version($1)", [await save("VDS")]);
		const two = await save("  VDS  ", { light: { accent: "blue" } });
		assert.deepEqual(await live("decor_theme_versions"), [two]);
		assert.equal(await count("decor_theme_versions"), 2);
	});

	it("saving a different theme leaves the one that is on alone", async () => {
		const vds = await save("VDS");
		await call("activate_decor_version($1)", [vds]);
		await save("Winter");
		assert.deepEqual(await live("decor_theme_versions"), [vds]);
	});

	it("putting on another takes the first off; taking it off leaves none, and loses nothing", async () => {
		const [vds, winter] = [await save("VDS"), await save("Winter")];
		await call("activate_decor_version($1)", [vds]);
		await call("activate_decor_version($1)", [winter]);
		assert.deepEqual(await live("decor_theme_versions"), [winter]);
		await call("deactivate_decor()");
		assert.deepEqual(await live("decor_theme_versions"), []);
		assert.equal(await count("decor_theme_versions"), 2);
	});

	it("a theme with no name, or tokens that aren't an object, is refused; the one that is on stays on", async () => {
		const vds = await save("VDS");
		await call("activate_decor_version($1)", [vds]);
		await assert.rejects(save(" "), /name must not be empty/);
		await assert.rejects(save("VDS", ["a", "list"]), /json object/);
		await assert.rejects(save("VDS", null), /json object/);
		await assert.rejects(call("activate_decor_version($1)", [NOBODY]), /no decor version/);
		assert.deepEqual(await live("decor_theme_versions"), [vds]);
	});
});
