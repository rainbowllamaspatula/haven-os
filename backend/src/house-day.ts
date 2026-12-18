/**
 * The house day: it turns over at 4am, not midnight. The evening runs past
 * twelve most nights, and something done at 00:31 belongs to the day it closed.
 */
import { dayOf } from "../../shared/place";

/** The hour the house day turns over. */
export const HOUSE_DAY_STARTS_AT = 4;

export const HOUSE_SHIFT_MS = HOUSE_DAY_STARTS_AT * 3_600_000;

/** An ISO timestamp → the house day it belongs to ("YYYY-MM-DD"), or "" if it isn't one. */
export function houseDayOf(iso: string): string {
	const t = Date.parse(iso);
	return Number.isNaN(t) ? "" : dayOf(t - HOUSE_SHIFT_MS);
}
