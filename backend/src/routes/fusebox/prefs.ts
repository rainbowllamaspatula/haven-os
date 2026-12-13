/** Reading and writing one preferences row: how most circuits keep their settings. */
import type { SupabaseClient } from "@supabase/supabase-js";

export const prefs = (fuseboxDb: SupabaseClient) => ({
	readPref: async (key: string) => {
		const { data, error } = await fuseboxDb
			.from("preferences")
			.select("value")
			.eq("key", key)
			.maybeSingle();
		if (error) throw new Error(error.message);
		return data?.value ?? null;
	},
	writePref: async (key: string, value: unknown) => {
		const { error } = await fuseboxDb.from("preferences").upsert(
			{ key, value, updated_at: new Date().toISOString() },
			{ onConflict: "key" },
		);
		if (error) throw new Error(error.message);
	},
});
