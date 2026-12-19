import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deploySettings, readJsonc } from "./settings.mjs";

// As Haven ships it. This also runs in an owner's copy, where the file has their own names in it.
const HERE = readJsonc(readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8"));
HERE.name = "haven-os";
HERE.r2_buckets = HERE.r2_buckets.map(({ binding }) => ({ binding, bucket_name: `haven-${binding.toLowerCase().replace("_", "-")}` }));
const STORE = "abcdefabcdefabcdefabcdefabcdefab";
/** What the Deploy button leaves in an owner's copy. */
const house = () => {
	const own = structuredClone(HERE);
	own.name = "lantern-house";
	delete own.secrets_store_secrets;
	own.r2_buckets = own.r2_buckets.map((b) => ({ ...b, bucket_name: b.bucket_name.replace("haven", "lantern-house"), preview_bucket_name: "p" }));
	return own;
};
/** The same from before 1.2, when the keys were in a store of Cloudflare's. */
const older = () => ({ ...house(), secrets_store_secrets: ["ANTHROPIC_API_KEY", "NOTION_TOKEN"].map((k) => ({ binding: k, store_id: STORE, secret_name: k })) });

describe("reading wrangler.jsonc", () => {
	it("drops comments and trailing commas, and nothing in quotes", () => {
		assert.deepEqual(readJsonc('{ // one\n "a": "https://x.test/*not*/,]", /* two */ "b": [1, 2,], }'), { a: "https://x.test/*not*/,]", b: [1, 2] });
	});
});

describe("the settings a house is deployed with", () => {
	it("keep its own name and buckets", () => {
		const s = deploySettings(HERE, house(), { HAVEN_VERSION: "1.0.0" });
		assert.equal(s.name, "lantern-house");
		assert.deepEqual(s.r2_buckets.map((b) => b.bucket_name), ["lantern-house-voice-notes", "lantern-house-gallery"]);
		assert.equal("secrets_store_secrets" in s, false);
		assert.equal(s.vars.GALLERY_BUCKET, "lantern-house-gallery");
		assert.equal(s.vars.HAVEN_VERSION, "1.0.0");
	});

	it("always have the front door's lock on, whatever the house's own copy says", () => {
		const own = { ...house(), vars: { ENVIRONMENT: "development", NOTION_VERSION: "1999-01-01" } };
		const { vars } = deploySettings(HERE, own, {});
		assert.deepEqual([vars.ENVIRONMENT, vars.NOTION_VERSION], ["production", "2025-09-03"]);
	});

	it("take everything else from the release, a new job included", () => {
		const release = structuredClone(HERE);
		release.compatibility_date = "2027-01-01";
		release.triggers.crons.push("0 3 * * *");
		const s = deploySettings(release, house(), {});
		assert.equal(s.compatibility_date, "2027-01-01");
		assert.deepEqual(s.triggers.crons, release.triggers.crons);
		assert.equal(s.main, HERE.main);
		assert.deepEqual(s.assets, HERE.assets);
	});

	it("keep an address the owner gave it", () => {
		const own = { ...house(), routes: [{ pattern: "lantern.test", custom_domain: true }], workers_dev: false };
		const s = deploySettings(HERE, own, {});
		assert.deepEqual([s.routes, s.workers_dev], [own.routes, false]);
	});

	it("leave an older house every key it has in its store", () => {
		const own = older();
		const s = deploySettings(HERE, own, {});
		assert.deepEqual(s.secrets_store_secrets, own.secrets_store_secrets);
	});

	it("stop when the house is missing something, and say what", () => {
		const own = older();
		for (const k of own.secrets_store_secrets) k.store_id = "0".repeat(32);
		assert.throws(() => deploySettings(HERE, own, {}), /key store/);
		const release = structuredClone(HERE);
		release.r2_buckets.push({ binding: "ATTIC", bucket_name: "haven-attic" });
		assert.throws(() => deploySettings(release, house(), {}), /ATTIC/);
	});
});

describe("the Deploy screen", () => {
	it("asks for one thing", () => {
		const asked = readFileSync(new URL("../../.env.example", import.meta.url), "utf8").match(/^[A-Z_]+(?==)/gm);
		assert.deepEqual(asked, ["SESSION_SECRET"]);
		// These come up as boxes to fill in.
		assert.equal("vars" in HERE, false);
		assert.equal("secrets_store_secrets" in HERE, false);
	});
	it("says what each thing on it is", () => {
		const { cloudflare } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
		assert.deepEqual(Object.keys(cloudflare.bindings).sort(), ["SESSION_SECRET", ...HERE.r2_buckets.map((b) => b.binding)].sort());
	});
});

describe("what's new", () => {
	const news = JSON.parse(readFileSync(new URL("../../whats-new.json", import.meta.url), "utf8")).releases;
	const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
	it("starts with the version this is, and has something to say about each", () => {
		assert.equal(news[0].version, version);
		for (const r of news) {
			assert.match(r.version, /^\d+\.\d+\.\d+$/);
			assert.match(r.date, /^\d{4}-\d\d-\d\d$/);
			assert.ok(r.new.length > 0 && r.new.every((line) => typeof line === "string" && line.length > 0), r.version);
		}
	});
});
