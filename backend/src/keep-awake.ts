/**
 * Keeping a quiet house's database awake. Supabase puts a free project to sleep
 * after a week it counts as quiet, and the every-minute job's reads didn't count
 * (Moonlight Bay slept on 5 September with them running). So once an hour the
 * house writes one small note to its own database: when it last did. Whether a
 * write counts isn't written down anywhere; a test house left alone says.
 * If it sleeps anyway, the house says how to wake it (asleep.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** On the hour. A missed one is no matter: there are 167 more in a week. */
export const onTheHour = (scheduledTime: number) => new Date(scheduledTime).getUTCMinutes() === 0;

export async function keepAwake(_env: Env, db: SupabaseClient): Promise<void> {
	const at = new Date().toISOString();
	const { error } = await db.from("preferences").upsert({ key: "house.awake", value: { at }, updated_at: at }, { onConflict: "key" });
	if (error) console.error("keeping the database awake:", error.message);
}
