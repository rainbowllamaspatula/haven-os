// The Kitchen's data: the shapes the Worker sends (mirrors
// backend/src/kitchen/store.ts snapshot), and the one write helper every
// action goes through. Plain logic, like tasks.ts — the room is Kitchen.tsx.

import { postJson } from '../write';
import { api } from '../api';
import { NO_HOME_ASSISTANT } from '../../../shared/kitchen-list';

export type RecipeSlot = 'breakfast' | 'lunch' | 'dinner';
export type PlanSlot = 'lunch' | 'dinner';
export type LogSlot = RecipeSlot | 'snack';
export type Level = 'in' | 'low' | 'out';
export type Tracking = 'servings' | 'count' | 'state';

export type Suggestion = {
  recipe_id: string;
  name: string;
  /** Energy needed, 1–5. */
  spoons: number;
  /** Rough minutes, start to finish (always one of TIME_STEPS). */
  minutes: number;
  /** "~15 min". */
  time_words: string;
  pace_words: string;
  last_eaten: string | null;
  why: string;
};

export type PlannedMeal = {
  plan_id: string;
  recipe_id: string;
  name: string;
  /** Energy needed, 1–5. */
  spoons: number;
  /** Rough minutes, start to finish (always one of TIME_STEPS). */
  minutes: number;
  /** "~15 min". */
  time_words: string;
  pace_words: string;
  ready: boolean;
  missing: string[];
  note: string;
  extras: ExtraView[];
};

/** A pantry item on the side of one planned meal. */
export type ExtraView = {
  item_id: string;
  item: string;
  tracking: Tracking | null;
  qty: number | null;
  packs: number | null;
  product_id: string | null;
  words: string;
};

export type Cell = {
  plan: { id: string; recipe_id: string; name: string; status: string; extras: ExtraView[] } | null;
  eaten: { log_id: string; name: string; note: string | null }[];
};

export type Week = {
  monday: string;
  label: string;
  days: { date: string; day: string; dom: number; lunch: Cell; dinner: Cell }[];
};

export type Product = { id: string; item_id: string; name: string; servings_per_pack: number; receipt_aliases: string[] };

export type ItemView = {
  id: string;
  name: string;
  tracking: Tracking;
  quantity: number | null;
  state: Level | null;
  reorder_at: number | null;
  is_staple: boolean;
  is_basic: boolean;
  auto_list: boolean;
  unit_label: string | null;
  /** False until someone has said how much is in — never auto-listed till then. */
  stock_set: boolean;
  level: Level;
  available: number | null;
  earmarked: number;
  earmark_uses: { recipe: string; amount: number; when: string }[];
  products: Product[];
};

export type RecipeView = {
  id: string;
  name: string;
  /** Energy needed, 1–5. */
  spoons: number;
  /** Rough minutes, start to finish (always one of TIME_STEPS). */
  minutes: number;
  /** "~15 min". */
  time_words: string;
  pace_words: string;
  slots: RecipeSlot[];
  work_lunch: boolean;
  archived: boolean;
  last_eaten: string | null;
  last_words: string;
  times_this_month: number;
  can_make: boolean;
  missing: string[];
  planned: string | null;
  keep_or_go: boolean;
};

export type RecipeDetail = RecipeView & {
  steps: string | null;
  notes: string;
  recent: { eaten_on: string; slot: LogSlot; label: string }[];
  ingredients: {
    item_id: string;
    name: string;
    tracking: Tracking;
    unit_label: string | null;
    amount: number | null;
    is_sprinkle: boolean;
    is_basic: boolean;
    available: number | null;
    state: Level | null;
    level: Level;
  }[];
};

export type ListRow = {
  id: string;
  item_id: string | null;
  label: string;
  reason: 'plan' | 'staple' | 'hand';
  detail: string;
  on_ha: boolean;
  done: boolean;
  created_at: string;
};

export type Waiting = { plan_id: string; recipe_id: string; name: string; from: string | null; from_date: string | null; extras: ExtraView[] };

/** A meal I ate… could be eating: planned, or waiting in Still to eat. */
export type OpenPlan = {
  plan_id: string;
  recipe_id: string;
  status: 'planned' | 'deferred';
  date: string | null;
  slot: PlanSlot | null;
  when: string;
  extras: ExtraView[];
};

export type LogEntry = { log_id: string; slot: LogSlot; what: string; source: string; at: string };

export type KitchenState = {
  today: string;
  today_words: string;
  this_monday: string;
  next: {
    date: string;
    slot: PlanSlot;
    when: string;
    planned: PlannedMeal | null;
    suggestions: Suggestion[];
  };
  scrounge: string[] | null;
  week: Week;
  this_week: Week;
  still_to_eat: Waiting[];
  carry_over: Waiting[];
  open_plans: OpenPlan[];
  today_log: LogEntry[];
  recipes: RecipeView[];
  items: ItemView[];
  list: ListRow[];
  pepsi: { item_id: string; name: string; quantity: number | null } | null;
  /** Items taken out of the pantry, to put back. */
  archived: { id: string; name: string; tracking: Tracking }[];
};

export type ListState = { rows: ListRow[]; ha_only: string[]; ha_ok: boolean; ha_error: string | null };

/** The house has no Home Assistant: the Kitchen's list is the only one, and that's not a failure. */
export const listAlone = (l: { ha_error: string | null } | null | undefined): boolean => l?.ha_error === NO_HOME_ASSISTANT;
/** Home Assistant is there and didn't answer. */
export const haFailed = (l: { ha_ok: boolean; ha_error: string | null } | null | undefined): boolean => !!l && !l.ha_ok && !listAlone(l);

// ── Spoons and rough time ────────────────────────────────────────────────────

export const SPOONS = [1, 2, 3, 4, 5] as const;
/** The only times a recipe takes: rough, never to the minute. Mirrors the Worker's TIME_STEPS. */
export const TIME_STEPS = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240] as const;

/** "~15 min", "~1 hr", "~1½ hr". */
export function timeWords(minutes: number): string {
  if (minutes < 60) return `~${minutes} min`;
  return `~${qtyWords(minutes / 60)} hr`;
}

export const spoonWords = (n: number) => `${n} ${n === 1 ? 'spoon' : 'spoons'}`;

// ── Halves ───────────────────────────────────────────────────────────────────

const FRACTIONS: Record<string, string> = { '0.25': '¼', '0.5': '½', '0.75': '¾' };

/** 0.5 → "½", 1.5 → "1½", 2 → "2": halves read like a person says them. */
export function qtyWords(n: number): string {
  const r = Math.round(n * 100) / 100;
  const whole = Math.floor(r);
  const frac = FRACTIONS[String(Math.round((r - whole) * 100) / 100)];
  if (frac) return whole ? `${whole}${frac}` : frac;
  return String(r);
}

/** Singular up to and including one: "½ serving", "1 serving", "1½ servings". */
export const isOne = (n: number) => n > 0 && n <= 1;

/** One write. Throws the Worker's own words on a refusal, so the room can say them. */
export function kitchenPost(path: string, body: Record<string, unknown>): Promise<{ result?: unknown; list?: { ha_ok: boolean; ha_error: string | null } }> {
  return postJson(`/kitchen/${path}`, body, 'The Kitchen');
}

export async function kitchenGet<T>(path: string): Promise<T> {
  const res = await api(`/kitchen/${path}`);
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw new Error(data?.error ?? "The Kitchen didn't answer.");
  return data as T;
}

// ── Small words ──────────────────────────────────────────────────────────────

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const dayLong = (ymd: string) => DAYS[new Date(`${ymd}T00:00:00Z`).getUTCDay()];
export const dayShort = (ymd: string) => dayLong(ymd).slice(0, 3);
export function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}


/** "4 servings", "3 cans", "Low". */
export function amountWords(i: { tracking: Tracking; unit_label: string | null; quantity: number | null; state: Level | null }, n?: number | null): string {
  if (i.tracking === 'state') return i.state === 'in' ? 'In' : i.state === 'low' ? 'Low' : 'Out';
  const q = n ?? i.quantity ?? 0;
  if (i.unit_label) return `${qtyWords(q)} ${i.unit_label}`;
  if (i.tracking === 'servings') return `${qtyWords(q)} ${isOne(q) ? 'serving' : 'servings'}`;
  return qtyWords(q);
}

export const TRACKING_WORDS: Record<Tracking, string> = { servings: 'Servings', count: 'Count', state: 'In / low / out' };

export const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
