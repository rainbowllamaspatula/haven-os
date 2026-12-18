// The Dressing Room's data: the row the Worker sends (mirrors
// backend/src/wardrobe/rules.ts ItemRow), the calls, the template's sorts, and the
// line under the title. Plain logic; the room is DressingRoom.tsx.

import { api, apiUrl } from '../api';
import { newRequestId, withRid } from '../requestId';
import { WriteError } from '../writeAnswer';
import { COLOURS, categories, type Category } from './vocab';
import type { Encoded, Swatch } from './image';
import { place } from '../../../shared/place';

export type Fate = 'keep' | 'maybe' | 'donate' | 'bin';

export type Item = {
  id: string;
  created_at: string;
  updated_at: string;
  name: string;
  category: string;
  colours: string[];
  palette: Swatch[] | null;
  bands: string[];
  occasions: string[];
  feel: string[];
  wear: string | null;
  last_worn: string | null;
  fate: Fate;
  material: string | null;
  brand: string | null;
  size: string | null;
  notes: string | null;
  photo_key: string | null;
  cutout_key: string | null;
  thumb_key: string | null;
  prefer_original: boolean;
  archived: boolean;
};

/** A saved outfit (mirrors backend/src/wardrobe/outfits.ts OutfitRow). */
export type Placement = { item_id: string; x: number; y: number; scale: number };
export type Outfit = {
  id: string;
  created_at: string;
  updated_at: string;
  name: string;
  occasions: string[];
  notes: string | null;
  layout: Placement[];
  picture_key: string | null;
  last_worn: string | null;
  saved_by: 'elle' | 'jay';
};
export type OutfitFields = Partial<Pick<Outfit, 'name' | 'occasions' | 'notes' | 'layout' | 'last_worn'>>;

// ── Trips (stage 4) — mirrors backend/src/wardrobe/trips.ts ──
export type ExtraKind = 'toiletries' | 'meds' | 'electronics' | 'documents' | 'clothing' | 'other';
export type Entry = {
  id: string;
  trip_id: string;
  item_id: string | null;
  label: string | null;
  from_outfit_id: string | null;
  extra_kind: ExtraKind | null;
  qty: number;
  packed: boolean;
  position: number;
  /** A line from the Basics drawer. */
  basic_id: string | null;
};
export type Trip = {
  id: string;
  created_at: string;
  name: string;
  kind: 'trip' | 'move';
  starts_on: string | null;
  ends_on: string | null;
  place: string | null;
  place_lat: number | null;
  place_lon: number | null;
  calendar_source: string | null;
  calendar_source_id: string | null;
  notes: string | null;
  cover_key: string | null;
  entries: Entry[];
  linked_event: { title: string; starts_on: string; ends_on: string } | { missing: true } | null;
};
export type TripFields = Partial<
  Pick<Trip, 'name' | 'kind' | 'starts_on' | 'ends_on' | 'place' | 'place_lat' | 'place_lon' | 'calendar_source' | 'calendar_source_id' | 'notes'>
>;
export type CalendarEvent = { source: string; source_id: string; title: string; starts_on: string; ends_on: string; time: string | null };
export type DayWeather = { date: string; forecast: { high: number; low: number; feels_high: number; rain_chance: number | null; condition: string }; band: string };

// The Basics drawer (7 Nov 2026) — mirrors backend/src/wardrobe/basics.ts.
export type Basic = { id: string; label: string; qty: number; notes: string | null; position: number };

export type State = { items: Item[]; outfits: Outfit[]; trips: Trip[]; categories: Category[]; basics: Basic[]; today: string };

/** The fields a form sends (photos travel separately). */
export type Fields = Partial<Omit<Item, 'id' | 'created_at' | 'updated_at' | 'photo_key' | 'cutout_key' | 'thumb_key'>>;

/** The photo files a save uploads: original + thumb, and the shown cutout. */
export type Upload = { original: Encoded; thumb: Encoded; cutout: Encoded | null };

/**
 * Why a write didn't work, as something to throw. A save refused because it
 * changed while she had the form open keeps the Worker's whole answer (it
 * carries the record as it now stands), so the form can ask which to keep.
 */
const fail = (data: { error?: string; moved?: boolean } | null, status = 0): Error =>
  data?.moved ? new WriteError('refused', data.error ?? 'This changed while you had it open.', status, data) : new Error(data?.error ?? "The Dressing Room didn't answer.");

/** What the form started from, for each field it is sending (changedFields.ts). */
type Was<F> = { _was?: F };

export async function loadState(): Promise<State> {
  const res = await api('/wardrobe/state');
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw fail(data);
  return {
    items: data.items as Item[],
    outfits: (data.outfits ?? []) as Outfit[],
    trips: (data.trips ?? []) as Trip[],
    categories: (data.categories ?? []) as Category[],
    basics: (data.basics ?? []) as Basic[],
    today: data.today as string,
  };
}

const EXT: Record<string, string> = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' };

function form(fields: Fields, photos: Upload | null): FormData {
  const f = new FormData();
  f.append('fields', JSON.stringify(fields));
  if (photos) {
    f.append('original', photos.original.blob, `original.${EXT[photos.original.type] ?? 'bin'}`);
    f.append('thumb', photos.thumb.blob, `thumb.${EXT[photos.thumb.type] ?? 'bin'}`);
    if (photos.cutout) f.append('cutout', photos.cutout.blob, `cutout.${EXT[photos.cutout.type] ?? 'bin'}`);
  }
  return f;
}

/**
 * Sends a write, retrying a dropped upload twice (the template's lesson: Safari and
 * flaky mobile data drop big requests with a bare "Load failed"). A real
 * answer from the Worker — even a refusal — is never retried.
 *
 * Every attempt carries the same request id (requestId.ts). A "dropped"
 * upload has sometimes arrived, with only its answer lost; the retry used to
 * make a second piece. With the id, the Worker hands the retry the first
 * answer and makes nothing twice.
 */
async function send(path: string, init: () => RequestInit): Promise<Item | null> {
  let lastError: Error | null = null;
  const address = withRid(path, newRequestId());
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      res = await api(address, init());
    } catch (e) {
      lastError = e as Error;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      continue;
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) throw fail(data, res.status);
    return (data.item as Item | undefined) ?? null;
  }
  throw new Error(`Couldn't reach the house (${lastError?.message ?? 'no connection'}). Everything's still in the form; try again.`);
}

export const createItem = (fields: Fields, photos: Upload | null) =>
  send('/wardrobe/item', () => ({ method: 'POST', body: form(fields, photos) })) as Promise<Item>;

export const updateItem = (id: string, fields: Fields & Was<Fields>, photos: Upload | null) =>
  send(`/wardrobe/item/${id}`, () =>
    photos
      ? { method: 'POST', body: form(fields, photos) }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) },
  ) as Promise<Item>;

export const markWorn = (id: string) => send(`/wardrobe/item/${id}/worn`, () => ({ method: 'POST' })) as Promise<Item>;

export const deleteItem = (id: string) => send(`/wardrobe/item/${id}/delete`, () => ({ method: 'POST' }));

export const fileUrl = (key: string) => apiUrl(`/wardrobe/file/${key}`);

// ── Outfits (stage 3) ───────────────────────────────────────────────────────

/** An outfit write, with the same dropped-upload retry as a piece's. */
async function sendOutfit(path: string, init: () => RequestInit): Promise<{ outfit: Outfit | null; items?: Item[] }> {
  let lastError: Error | null = null;
  const address = withRid(path, newRequestId()); // one id for every attempt, so a retry can't make a second outfit
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      res = await api(address, init());
    } catch (e) {
      lastError = e as Error;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      continue;
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) throw fail(data);
    return { outfit: (data.outfit as Outfit | undefined) ?? null, items: data.items as Item[] | undefined };
  }
  throw new Error(`Couldn't reach the house (${lastError?.message ?? 'no connection'}). Everything's still on the canvas; try again.`);
}

function outfitBody(fields: OutfitFields, picture: Encoded | null): () => RequestInit {
  return () => {
    if (!picture) return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) };
    const f = new FormData();
    f.append('fields', JSON.stringify(fields));
    f.append('picture', picture.blob, `picture.${EXT[picture.type] ?? 'bin'}`);
    return { method: 'POST', body: f };
  };
}

export const createOutfit = async (fields: OutfitFields, picture: Encoded | null) =>
  (await sendOutfit('/wardrobe/outfit', outfitBody(fields, picture))).outfit as Outfit;
export const updateOutfit = async (id: string, fields: OutfitFields, picture: Encoded | null) =>
  (await sendOutfit(`/wardrobe/outfit/${id}`, outfitBody(fields, picture))).outfit as Outfit;
/** Stamps the outfit and every piece in it; answers with both, as held. */
export const markOutfitWorn = (id: string) => sendOutfit(`/wardrobe/outfit/${id}/worn`, () => ({ method: 'POST' }));
export const deleteOutfit = (id: string) => sendOutfit(`/wardrobe/outfit/${id}/delete`, () => ({ method: 'POST' }));

/** Donate, bin or archived: the piece isn't coming along any more. */
export const isGone = (i: Pick<Item, 'archived' | 'fate'>) => i.archived || i.fate === 'donate' || i.fate === 'bin';

/** The bands an outfit suits — every piece suits it (untagged suits any). Mirrors the Worker's outfitBands. */
export function outfitBands(pieces: Item[]): string[] {
  const live = pieces.filter((p) => !isGone(p));
  if (!live.length) return [];
  const weather = (p: Item) => p.bands.filter((b) => b !== 'away');
  const allUntagged = live.every((p) => weather(p).length === 0);
  const bands = allUntagged ? [] : ['hot', 'warm', 'cool', 'cold'].filter((b) => live.every((p) => weather(p).length === 0 || p.bands.includes(b)));
  return live.every((p) => p.bands.includes('away')) ? [...bands, 'away'] : bands;
}

/** Which outfits a piece is in. */
export const outfitsWith = (outfits: Outfit[], itemId: string) => outfits.filter((o) => o.layout.some((p) => p.item_id === itemId));

/** A piece's photo as a blob, for composing (fetched, so the canvas stays clean). */
export async function pieceBlob(key: string): Promise<Blob> {
  const res = await api(`/wardrobe/file/${key}`);
  if (!res.ok) throw new Error("A piece's photo didn't load.");
  return res.blob();
}

/** The big picture for a piece: the cutout unless she chose the original. */
export function shownKey(i: Item): { key: string | null; cutout: boolean } {
  const cutout = !!i.cutout_key && !i.prefer_original;
  return { key: cutout ? i.cutout_key : i.photo_key, cutout };
}

// ── Sorting (the template's sort.ts) ───────────────────────────────────────────────

export type Sort = 'newest' | 'category' | 'colour' | 'wear' | 'worn';
export const SORTS: { value: Sort; label: string }[] = [
  { value: 'newest', label: 'Newest' },
  { value: 'category', label: 'Category' },
  { value: 'colour', label: 'Colour' },
  { value: 'wear', label: 'Most worn' },
  { value: 'worn', label: 'Last worn' },
];

function hsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return [h, s, l];
}

/**
 * Where a piece sits on the spectrum: light neutrals, dark neutrals, then the
 * hues around the wheel. Uses the photo's own leading colour when there is
 * one, else its first colour tag; untagged pieces go last.
 */
export function spectrumRank(i: Item): number {
  const hex =
    i.palette?.[0]?.hex ??
    (COLOURS.find((c) => c.value === i.colours[0] && c.hex !== 'pattern')?.hex as string | undefined);
  if (!hex) return 10_000;
  const [h, s, l] = hsl(hex);
  if (s < 0.15) return l * 100; // neutrals 0–100, light to dark below
  return 200 + h + (1 - l) * 0.5;
}

const WEAR_ORDER: Record<string, number> = { often: 0, sometimes: 1, rarely: 2 };

export function sortItems(items: Item[], sort: Sort): Item[] {
  const out = [...items];
  switch (sort) {
    case 'newest':
      return out.sort((a, b) => b.created_at.localeCompare(a.created_at));
    case 'category': {
      const order = new Map<string, number>(categories().map((c, n) => [c.value, n]));
      return out.sort((a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99) || a.name.localeCompare(b.name));
    }
    case 'colour':
      // Light neutrals first, so flip the neutral lightness.
      return out.sort((a, b) => {
        const ra = spectrumRank(a), rb = spectrumRank(b);
        const fa = ra < 200 ? 100 - ra : ra, fb = rb < 200 ? 100 - rb : rb;
        return fa - fb;
      });
    case 'wear':
      return out.sort((a, b) => (WEAR_ORDER[a.wear ?? ''] ?? 3) - (WEAR_ORDER[b.wear ?? ''] ?? 3));
    case 'worn':
      return out.sort((a, b) => (b.last_worn ?? '').localeCompare(a.last_worn ?? ''));
  }
}

// ── The line under the title ────────────────────────────────────────────────

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const SAY = ['None', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
const say = (n: number) => SAY[n] ?? String(n);

/** Days between two YYYY-MM-DD dates. */
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * One honest sentence from the real counts — never guilt words. Declutter
 * numbers lead while there are any; otherwise the longest-unworn count.
 */
export function titleLine(items: Item[], today: string): string {
  const live = items.filter((i) => !i.archived);
  if (live.length === 0) return 'Nothing in here yet.';
  const parts = [plural(live.length, 'piece')];
  const donate = live.filter((i) => i.fate === 'donate').length;
  const bin = live.filter((i) => i.fate === 'bin').length;
  const maybe = live.filter((i) => i.fate === 'maybe').length;
  if (donate || bin || maybe) {
    const going = [donate && `${donate} to donate`, bin && `${bin} to bin`].filter(Boolean).join(', ');
    parts.push([going, maybe && `${maybe} still a maybe`].filter(Boolean).join(', '));
  } else {
    const stale = live.filter((i) => i.last_worn && daysBetween(i.last_worn, today) > 90).length;
    if (stale) parts.push(`${say(stale)} you haven't worn in three months`);
  }
  return parts.join('. ') + '.';
}

/** "Worn today" / "Worn yesterday" / "Worn 3 Nov". */
export function wornWords(day: string | null, today: string): string | null {
  if (!day) return null;
  const gap = daysBetween(day, today);
  if (gap === 0) return 'Worn today';
  if (gap === 1) return 'Worn yesterday';
  const d = new Date(`${day}T00:00:00Z`);
  const month = d.toLocaleString(place().locale, { month: 'short', timeZone: 'UTC' });
  const year = day.slice(0, 4) === today.slice(0, 4) ? '' : ` ${day.slice(0, 4)}`;
  return `Worn ${d.getUTCDate()} ${month}${year}`;
}

// ── Trips (stage 4) ─────────────────────────────────────────────────────────

/** A trip write: the same dropped-request retry as everything else in the room. */
async function sendJson<T>(path: string, body?: unknown): Promise<T> {
  let lastError: Error | null = null;
  const address = withRid(path, newRequestId()); // one id for every attempt, so a retry can't make a second trip
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      res = await api(address, {
        method: 'POST',
        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
    } catch (e) {
      lastError = e as Error;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      continue;
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) throw fail(data, res.status);
    return data as T;
  }
  throw new Error(`Couldn't reach the house (${lastError?.message ?? 'no connection'}). Try again.`);
}

export const createTrip = async (f: TripFields) => (await sendJson<{ trip: Trip }>('/wardrobe/trip', f)).trip;
export const updateTrip = async (id: string, f: TripFields & Was<TripFields>) => (await sendJson<{ trip: Trip }>(`/wardrobe/trip/${id}`, f)).trip;
export const deleteTrip = (id: string) => sendJson(`/wardrobe/trip/${id}/delete`);
export const copyTrip = async (id: string) => (await sendJson<{ trip: Trip }>(`/wardrobe/trip/${id}/copy`)).trip;
export const unpackTrip = async (id: string) => (await sendJson<{ trip: Trip }>(`/wardrobe/trip/${id}/unpack`)).trip;
export const addToTrip = (
  id: string,
  body: {
    item_ids?: string[];
    outfit_id?: string;
    extras?: { label: string; kind: ExtraKind; qty: number }[];
    moving?: boolean;
    basics?: { id: string; qty: number }[];
  },
) => sendJson<{ trip: Trip; added: number; already: string[] }>(`/wardrobe/trip/${id}/add`, body);
export const setPacked = async (id: string, packed: boolean) => (await sendJson<{ entry: Entry }>(`/wardrobe/entry/${id}`, { packed })).entry;
export const deleteEntry = (id: string) => sendJson(`/wardrobe/entry/${id}/delete`);

export const createBasic = async (f: { label: string; qty?: number; notes?: string | null }) =>
  (await sendJson<{ basic: Basic }>('/wardrobe/basic', f)).basic;
export const updateBasic = async (id: string, f: Partial<Pick<Basic, 'label' | 'qty' | 'notes' | 'position'>>) =>
  (await sendJson<{ basic: Basic }>(`/wardrobe/basic/${id}`, f)).basic;
export const deleteBasic = (id: string) => sendJson(`/wardrobe/basic/${id}/delete`);

// ── Categories (7 Nov 2026) ─────────────────────────────────────────────────

export type CategoryChange =
  | { action: 'add'; label: string; kind: Category['kind'] }
  | { action: 'edit'; value: string; label?: string; kind?: Category['kind'] }
  | { action: 'remove'; value: string; move_to?: string };

/** One change to Elle's list; a removal that moved pieces sends the pieces back too. */
export const changeCategories = (change: CategoryChange) =>
  sendJson<{ categories: Category[]; moved: number; items?: Item[] }>('/wardrobe/categories', change);

/** The trip's cover, composed on the device and sent as multipart (a trip edit). */
export async function sendTripCover(id: string, cover: Encoded): Promise<Trip> {
  const f = new FormData();
  f.append('fields', '{}');
  f.append('picture', cover.blob, `cover.${EXT[cover.type] ?? 'bin'}`);
  const res = await api(`/wardrobe/trip/${id}`, { method: 'POST', body: f });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw fail(data);
  return data.trip as Trip;
}

export async function loadCalendarEvents(): Promise<CalendarEvent[]> {
  const res = await api('/wardrobe/calendar-events');
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw fail(data);
  return data.events as CalendarEvent[];
}

export async function loadTripForecast(id: string): Promise<{ days: DayWeather[]; note: string | null }> {
  const res = await api(`/wardrobe/trip/${id}/forecast`);
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw fail(data);
  return { days: data.days as DayWeather[], note: (data.note as string | null) ?? null };
}

/** The dates a trip runs on: a linked event's, else its own. */
export function tripRange(t: Trip): { starts: string | null; ends: string | null } {
  if (t.linked_event && !('missing' in t.linked_event)) return { starts: t.linked_event.starts_on, ends: t.linked_event.ends_on };
  return { starts: t.starts_on, ends: t.ends_on };
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dm = (d: string, m: boolean) => `${Number(d.slice(8, 10))}${m ? ` ${MON[Number(d.slice(5, 7)) - 1]}` : ''}`;
/** the template's tripDates: "3-7 Nov", "3 Nov - 2 Dec", "from 3 Nov", "". */
export function tripDates(starts: string | null, ends: string | null): string {
  if (starts && ends) {
    if (starts === ends) return dm(starts, true);
    return starts.slice(0, 7) === ends.slice(0, 7) ? `${dm(starts, false)}–${dm(ends, true)}` : `${dm(starts, true)} – ${dm(ends, true)}`;
  }
  if (starts) return `from ${dm(starts, true)}`;
  if (ends) return `until ${dm(ends, true)}`;
  return '';
}

/** Upcoming and undated first (soonest first), then past (most recent first). */
export function sortTrips(trips: Trip[], today: string): Trip[] {
  const end = (t: Trip) => tripRange(t).ends ?? tripRange(t).starts;
  const past = (t: Trip) => !!end(t) && end(t)! < today;
  const s = (t: Trip) => tripRange(t).starts ?? '9999';
  return [
    ...trips.filter((t) => !past(t)).sort((a, b) => s(a).localeCompare(s(b)) || b.created_at.localeCompare(a.created_at)),
    ...trips.filter(past).sort((a, b) => s(b).localeCompare(s(a))),
  ];
}
