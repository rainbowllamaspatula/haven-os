/**
 * Where the house is: its timezone, how it writes dates, and its money.
 *
 * This is the only place they're worked out. They're set in the Fuse Box
 * (Identity), kept in the `identity.profile` setting, and read by the Worker
 * (backend/src/house-place.ts), the app (frontend/src/identity.ts) and the
 * sync Workers. Each reads the setting and calls `settle`; everything else asks
 * here. No other file names a timezone, an offset or a currency
 * (`npm run check` looks).
 *
 * Plenty of functions are still called `perthDay` and so on. They mean the
 * house's own day, wherever it is.
 *
 * The database's own functions ask house_timezone(), which reads the same
 * setting, so a change in the Fuse Box reaches both.
 */

export type Place = {
	/** An IANA zone: "Australia/Perth". */
	timezone: string;
	/** How dates and numbers are written: "en-AU". */
	locale: string;
	/** An ISO 4217 code: "AUD". */
	currency: string;
};

/** A house nobody has set up yet. */
export const NEUTRAL_PLACE: Place = { timezone: "UTC", locale: "en-GB", currency: "GBP" };

/** What a zone says about the rest, for a profile saved before it had a locale and a currency. */
const REGIONS: { zones: string; locale: string; currency: string }[] = [{ zones: "Australia/", locale: "en-AU", currency: "AUD" }];

/** A place with its gaps filled: from the zone's own country where it's known, or the neutral ones. */
export function placeOf(p: Partial<Place>): Place {
	const timezone = p.timezone || NEUTRAL_PLACE.timezone;
	const region = REGIONS.find((r) => timezone.startsWith(r.zones)) ?? NEUTRAL_PLACE;
	return { timezone, locale: p.locale || region.locale, currency: p.currency || region.currency };
}

// ── The house's own ─────────────────────────────────────────────────────────

let here: Place | null = null;

/** Set once the profile has been read, and again when it changes. */
export function settle(p: Partial<Place>): Place {
	here = placeOf(p);
	return here;
}

/**
 * Where the house is. Throws if nobody has read it yet, rather than guess: a
 * guessed timezone would save things on the wrong day.
 */
export function place(): Place {
	if (!here) throw new Error("The house's timezone hasn't been read yet.");
	return here;
}

// ── The house's clock ───────────────────────────────────────────────────────

const MINUTE = 60_000;
const clocks = new Map<string, Intl.DateTimeFormat>();
const offsets = new Map<string, number>();

/** How far the zone is ahead of UTC at a moment, in ms. NaN in, NaN out. */
export function offsetMs(at: number, timezone = place().timezone): number {
	if (Number.isNaN(at)) return NaN;
	// Clocks only ever change on a quarter hour, so one answer covers it.
	const quarter = Math.floor(at / (15 * MINUTE));
	const key = `${timezone} ${quarter}`;
	const known = offsets.get(key);
	if (known !== undefined) return known;
	let clock = clocks.get(timezone);
	if (!clock) {
		clock = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
		clocks.set(timezone, clock);
	}
	const start = quarter * 15 * MINUTE;
	const part: Record<string, number> = {};
	for (const p of clock.formatToParts(start)) part[p.type] = Number(p.value);
	const offset = Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) - start;
	if (offsets.size > 10_000) offsets.clear();
	offsets.set(key, offset);
	return offset;
}

/** The offset as it's written in a timestamp: "+01:00". */
export function offsetWords(at = Date.now(), timezone = place().timezone): string {
	const minutes = Math.round(offsetMs(at, timezone) / MINUTE) || 0;
	const two = (n: number) => String(n).padStart(2, "0");
	return `${minutes < 0 ? "-" : "+"}${two(Math.floor(Math.abs(minutes) / 60))}:${two(Math.abs(minutes) % 60)}`;
}

const ms = (at: Date | string | number) => (typeof at === "number" ? at : typeof at === "string" ? Date.parse(at) : at.getTime());

/** A moment as the house's wall clock shows it. Read it with the getUTC… methods only. */
export const wall = (at: Date | string | number = Date.now()): Date => new Date(ms(at) + offsetMs(ms(at)));

/** The moment the house's wall clock showed this, given as if it were UTC. */
export const fromWall = (wallMs: number): number => wallMs - offsetMs(wallMs - offsetMs(wallMs));

/** The house's day at a moment, YYYY-MM-DD. */
export const dayOf = (at: Date | string | number = Date.now()): string => wall(at).toISOString().slice(0, 10);

/** The house's time at a moment, HH:MM. */
export const timeOf = (at: Date | string | number = Date.now()): string => wall(at).toISOString().slice(11, 16);

/** The moment a day (YYYY-MM-DD) begins in the house, in ms. */
export const dayStart = (ymd: string): number => fromWall(Date.parse(`${ymd}T00:00:00Z`));

/** The moment it ends: when the next one begins. */
export const dayEnd = (ymd: string): number => fromWall(Date.parse(`${ymd}T00:00:00Z`) + 24 * 60 * MINUTE);

/** A day and a wall time (HH:MM or HH:MM:SS) as a timestamp with its offset: "2026-07-13T09:30:00+01:00". */
export function stamp(ymd: string, time = "00:00:00"): string {
	const t = time.length === 5 ? `${time}:00` : time;
	return `${ymd}T${t}${offsetWords(fromWall(Date.parse(`${ymd}T${t}Z`)))}`;
}

// ── Dates and money in words ────────────────────────────────────────────────

const dates = new Map<string, Intl.DateTimeFormat>();
const numbers = new Map<string, Intl.NumberFormat>();

/**
 * A date format on the house's clock, in the house's locale unless it names its
 * own. Safe to make at the top of a file: it looks the house up when it's used.
 */
export function houseFormat(opts: Intl.DateTimeFormatOptions, locale?: string): Pick<Intl.DateTimeFormat, "format" | "formatToParts"> {
	const shape = JSON.stringify(opts);
	const get = () => {
		const at = { ...place(), ...(locale ? { locale } : {}) };
		const key = `${at.locale} ${at.timezone} ${shape}`;
		let f = dates.get(key);
		if (!f) {
			f = new Intl.DateTimeFormat(at.locale, { timeZone: at.timezone, ...opts });
			dates.set(key, f);
		}
		return f;
	};
	return { format: (d) => get().format(d), formatToParts: (d) => get().formatToParts(d) };
}

/** An amount in the house's money: 12.5 → "$12.50". */
export function houseMoney(amount: number, opts: Intl.NumberFormatOptions = {}): string {
	return moneyFormat(opts).format(amount);
}

/** The sign in front of it: "$". */
export const currencySign = (): string => moneyFormat({}).formatToParts(0).find((p) => p.type === "currency")?.value ?? "";

function moneyFormat(opts: Intl.NumberFormatOptions): Intl.NumberFormat {
	const { locale, currency } = place();
	const key = `${locale} ${currency} ${JSON.stringify(opts)}`;
	let f = numbers.get(key);
	if (!f) {
		f = new Intl.NumberFormat(locale, { style: "currency", currency, ...opts });
		numbers.set(key, f);
	}
	return f;
}
