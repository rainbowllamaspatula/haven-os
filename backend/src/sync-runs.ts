/**
 * Sync health with a memory (26 Oct 2026). sync_health keeps each sync's
 * LATEST run — enough for the sidebar, not for "it's been failing on and off
 * all day". Every run also lands in sync_runs, and only the last RUNS_KEPT
 * per worker are kept, so "what failed, and when" can be answered from the
 * house instead of guessed. 144 is a full day of the ten-minute media sync
 * (28 Oct 2026: 20 was only three hours of it, and an overnight blip was gone
 * by morning) — and six days of the hourly reading sync.
 *
 * Never throws: a lost health write is logged, not a failed sync.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export const RUNS_KEPT = 144;

export type RunRow = { worker: string; ran_at: unknown; ok: boolean; error: string | null; items: number | null; last_ok_at?: unknown };

export async function recordRun(supabase: SupabaseClient, row: Record<string, unknown>): Promise<void> {
	const worker = String(row.worker);
	try {
		const { error } = await supabase.from("sync_health").upsert(row, { onConflict: "worker" });
		if (error) console.error(`${worker} health write failed:`, error.message);
	} catch (e) {
		console.error(`${worker} health write failed:`, e instanceof Error ? e.message : e);
	}
	try {
		const { error } = await supabase
			.from("sync_runs")
			.insert({ worker, ran_at: row.ran_at, ok: row.ok, error: row.error ?? null, items: row.items ?? null });
		if (error) throw new Error(error.message);
		// Keep the newest RUNS_KEPT for this worker.
		const { data, error: readErr } = await supabase
			.from("sync_runs")
			.select("id")
			.eq("worker", worker)
			.order("ran_at", { ascending: false })
			.range(RUNS_KEPT, RUNS_KEPT + 200);
		if (readErr) throw new Error(readErr.message);
		const old = ((data ?? []) as { id: number }[]).map((r) => r.id);
		if (old.length) {
			const { error: delErr } = await supabase.from("sync_runs").delete().in("id", old);
			if (delErr) throw new Error(delErr.message);
		}
	} catch (e) {
		console.error(`${worker} run history write failed:`, e instanceof Error ? e.message : e);
	}
}

// ── One blip isn't "failing" (29 Oct 2026) ───────────────────────────────────
// A media server goes quiet for half a minute now and then —
// about one media run in thirty, each cleared by the next run ten minutes
// later. A lone failed run right after a good one reads as healthy on the
// sidebar and in the room ("Synced" then carries last_ok_at, which is true);
// two failures in a row — twenty minutes and more — still say failing. The
// stored row and the run history stay exactly as they happened.
//
// The mail sync joined on 12 Dec 2026, when a tick with a failed step
// stopped counting as healthy. It runs every minute and tries again by itself,
// so one bad minute is nothing and two in a row is something.

const ONE_BLIP_TOLERATED = new Set(["media-sync", "postbox-sync"]);

/** A health row as the house shows it, given the worker's two newest runs (newest first). Pure; exported for tests. */
export function shownHealth<T extends { ok: boolean; error?: string | null }>(worker: string, row: T, recent: { ok: boolean }[]): T {
	if (row.ok || !ONE_BLIP_TOLERATED.has(worker)) return row;
	const [latest, before] = recent;
	if (latest && !latest.ok && before?.ok) return { ...row, ok: true, error: null };
	return row;
}

/** shownHealth for the workers whose latest run failed, reading their two newest runs. Never throws. */
export async function withBlipsForgiven<T extends { worker: string; ok: boolean; error?: string | null }>(supabase: SupabaseClient, rows: T[]): Promise<T[]> {
	return Promise.all(
		rows.map(async (row) => {
			if (row.ok || !ONE_BLIP_TOLERATED.has(row.worker)) return row;
			try {
				const { data } = await supabase.from("sync_runs").select("ok").eq("worker", row.worker).order("ran_at", { ascending: false }).limit(2);
				return shownHealth(row.worker, row, (data ?? []) as { ok: boolean }[]);
			} catch {
				return row;
			}
		}),
	);
}
