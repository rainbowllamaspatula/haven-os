/** The settings a house is deployed with: the release's, with the house's own put back in. */

/** JSON with comments and trailing commas. Anything in quotes is left alone, so an address keeps its //. */
export function readJsonc(text) {
	const quoted = String.raw`"(?:\\.|[^"\\])*"`;
	const plain = text.replace(new RegExp(String.raw`(${quoted})|//[^\n]*|/\*[\s\S]*?\*/`, "g"), (_, q) => q ?? "");
	return JSON.parse(plain.replace(new RegExp(String.raw`(${quoted})|,(?=\s*[}\]])`, "g"), (_, q) => q ?? ""));
}

export function deploySettings(release, house, build) {
	const store = house.secrets_store_secrets?.[0]?.store_id;
	if (!house.name) throw new Error("This house's wrangler.jsonc doesn't say what it's called.");
	if (!store || /^0+$/.test(store)) throw new Error("This house's wrangler.jsonc doesn't say which key store is its own.");
	const own = new Map((house.r2_buckets ?? []).map((b) => [b.binding, b]));
	const { $schema: _, ...rest } = release;
	const settings = {
		...rest,
		name: house.name,
		secrets_store_secrets: (release.secrets_store_secrets ?? []).map((s) => ({ ...s, store_id: store })),
		r2_buckets: (release.r2_buckets ?? []).map((b) => {
			if (!own.has(b.binding)) throw new Error(`This release wants a bucket this house hasn't got: ${b.binding}.`);
			return { ...b, ...own.get(b.binding) };
		}),
		vars: { ...release.vars, ...build },
	};
	// The Gallery's bucket is named twice, and the Deploy button only renames one of them.
	if (own.has("GALLERY")) settings.vars.GALLERY_BUCKET = own.get("GALLERY").bucket_name;
	// An address of its own, if the owner has given it one.
	for (const key of ["routes", "route", "workers_dev"]) if (house[key] !== undefined) settings[key] = house[key];
	return settings;
}
