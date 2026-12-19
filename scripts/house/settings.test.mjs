import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deploySettings, readJsonc } from "./settings.mjs";

// As Haven ships it. This also runs in an owner's copy, where the file has their own names in it.
const HERE = readJsonc(readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8"));
HERE.name = "haven-os";
for (const s of HERE.secrets_store_secrets ?? []) s.store_id = "0".repeat(32);
HERE.r2_buckets = HERE.r2_buckets.map(({ binding }) => ({ binding, bucket_name: `haven-${binding.toLowerCase().replace("_", "-")}` }));
const STORE = "abcdefabcdefabcdefabcdefabcdefab";
/** What the Deploy button leaves in an owner's copy. */
const house = () => {
	const own = structuredClone(HERE);
	own.name = "lantern-house";
	for (const s of own.secrets_store_secrets) s.store_id = STORE;
	own.r2_buckets = own.r2_buckets.map((b) => ({ ...b, bucket_name: b.bucket_name.replace("haven", "lantern-house"), preview_bucket_name: "p" }));
	return own;
};

describe("reading wrangler.jsonc", () => {
	it("drops comments and trailing commas, and nothing in quotes", () => {
		assert.deepEqual(readJsonc('{ // one\n "a": "https://x.test/*not*/,]", /* two */ "b": [1, 2,], }'), { a: "https://x.test/*not*/,]", b: [1, 2] });
	});
});

describe("the settings a house is deployed with", () => {
	it("keep its own name, buckets and key store", () => {
		const s = deploySettings(HERE, house(), { HAVEN_VERSION: "1.0.0" });
		assert.equal(s.name, "lantern-house");
		assert.deepEqual(s.r2_buckets.map((b) => b.bucket_name), ["lantern-house-voice-notes", "lantern-house-gallery"]);
		assert.ok(s.secrets_store_secrets.length > 0 && s.secrets_store_secrets.every((x) => x.store_id === STORE));
		assert.equal(s.vars.GALLERY_BUCKET, "lantern-house-gallery");
		assert.equal(s.vars.HAVEN_VERSION, "1.0.0");
	});

	it("take everything else from the release, a new key and a new job included", () => {
		const release = structuredClone(HERE);
		release.compatibility_date = "2027-01-01";
		release.triggers.crons.push("0 3 * * *");
		release.secrets_store_secrets.push({ binding: "NEW_KEY", store_id: "0".repeat(32), secret_name: "NEW_KEY" });
		const s = deploySettings(release, house(), {});
		assert.equal(s.compatibility_date, "2027-01-01");
		assert.deepEqual(s.triggers.crons, release.triggers.crons);
		assert.deepEqual(s.secrets_store_secrets.at(-1), { binding: "NEW_KEY", store_id: STORE, secret_name: "NEW_KEY" });
		assert.equal(s.main, HERE.main);
		assert.deepEqual(s.assets, HERE.assets);
	});

	it("keep an address the owner gave it", () => {
		const own = { ...house(), routes: [{ pattern: "lantern.test", custom_domain: true }], workers_dev: false };
		const s = deploySettings(HERE, own, {});
		assert.deepEqual([s.routes, s.workers_dev], [own.routes, false]);
	});

	it("need no key store in a house that never had one", () => {
		const own = house();
		delete own.secrets_store_secrets;
		const s = deploySettings(HERE, own, {});
		assert.equal("secrets_store_secrets" in s, false);
		assert.equal(s.name, "lantern-house");
	});

	it("leave an older house every key it has in its store, when the release asks for none", () => {
		const release = structuredClone(HERE);
		delete release.secrets_store_secrets;
		const own = house();
		const s = deploySettings(release, own, {});
		assert.deepEqual(s.secrets_store_secrets, own.secrets_store_secrets);
	});

	it("stop when the house is missing something, and say what", () => {
		assert.throws(() => deploySettings(HERE, HERE, {}), /key store/);
		const release = structuredClone(HERE);
		release.r2_buckets.push({ binding: "ATTIC", bucket_name: "haven-attic" });
		assert.throws(() => deploySettings(release, house(), {}), /ATTIC/);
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
