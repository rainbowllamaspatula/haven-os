// The Kitchen's shared pieces: the bottom sheet, the recipe picker, the
// I ate… sheet, the day picker, and the two forms the mockup left to Elle's
// call (add/edit recipe, new product). Kitchen.tsx owns the state.

import { useMemo, useState, type ReactNode } from 'react';
import { useSheet } from '../useSheet';
import { bodyOf, bodyOfRecipe, RECIPE_WORDS, valuesOfBody, type IngDraft, type RecipeBody } from './recipeShape';
import { whatToSend, type Choice } from '../changedFields';
import { useClash } from '../useClash';
import { SaveClash } from '../SaveClash';
import {
  SPOONS,
  TIME_STEPS,
  addDays,
  amountWords,
  dayShort,
  qtyWords,
  spoonWords,
  timeWords,
  titleCase,
  type ExtraView,
  type ItemView,
  type KitchenState,
  type LogSlot,
  type OpenPlan,
  type PlanSlot,
  type RecipeDetail,
  type RecipeSlot,
  type RecipeView,
  type Tracking,
} from './data';

/** One write: null when it failed (the room has already said why), else the Worker's answer. */
/**
 * One Kitchen write: sends it, toasts `done` (or why it failed), reloads the
 * room. Resolves with the answer, or null when it didn't save. `onMoved` is
 * for a form that sends what it started from: if the save is refused because
 * it changed while she had it open, it is handed the Worker's answer (which
 * carries the record as it now stands) in place of a failure toast.
 */
export type Act = (
  path: string,
  body: Record<string, unknown>,
  done?: string | null,
  onMoved?: (answer: Record<string, unknown>) => void,
) => Promise<{ result?: unknown } | null>;

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  // The dim layer, the X, Back and Escape, and keeping Tab inside: useSheet.
  const sheet = useSheet(onClose, { rank: 40 });
  return (
    <div className="kt__scrim" {...sheet.scrim}>
      <div className="kt__sheet" aria-label={title} {...sheet.panel}>
        <div className="kt__sheet-head">
          <h2 className="kt__sheet-title">{title}</h2>
          <button className="kt__iconbtn" aria-label="Close" onClick={sheet.requestClose}>
            <i className="ti ti-x" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** A spoon, drawn here because the icon font hasn't got a plain one. Tabler-ish: 2px stroke, round ends. */
export function SpoonIcon({ off = false }: { off?: boolean }) {
  return (
    <svg className={`kt__spoon ${off ? 'kt__spoon--off' : ''}`} viewBox="0 0 24 24" aria-hidden="true">
      <ellipse cx="15" cy="9" rx="4.2" ry="5.8" transform="rotate(45 15 9)" />
      <path d="M11.6 12.4 4 20" />
    </svg>
  );
}

/** n spoons, as icons. */
export function Spoons({ n }: { n: number }) {
  return (
    <span className="kt__spoons" role="img" aria-label={spoonWords(n)} title={spoonWords(n)}>
      {Array.from({ length: n }, (_, i) => (
        <SpoonIcon key={i} />
      ))}
    </span>
  );
}

/** What a recipe asks of her: spoons (energy) and the rough time, side by side. */
export function PacePill({ spoons, minutes }: { spoons: number; minutes: number }) {
  return (
    <span className="kt__pill kt__pill--pace">
      <Spoons n={spoons} />
      <span className="kt__pace-time">{timeWords(minutes)}</span>
    </span>
  );
}

/** Search + a list of recipes; can-make ones first, a "Missing: X" note on the rest. */
export function RecipePicker({
  recipes,
  slot,
  onPick,
  selected,
}: {
  recipes: RecipeView[];
  slot?: RecipeSlot | null;
  onPick: (r: RecipeView) => void;
  selected?: string | null;
}) {
  const [q, setQ] = useState('');
  const rows = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return recipes
      .filter((r) => !r.archived)
      .filter((r) => !ql || r.name.toLowerCase().includes(ql))
      .sort((a, b) => {
        const fa = slot && a.slots.includes(slot) ? 0 : 1;
        const fb = slot && b.slots.includes(slot) ? 0 : 1;
        return fa - fb || Number(b.can_make) - Number(a.can_make) || a.name.localeCompare(b.name);
      });
  }, [recipes, q, slot]);
  return (
    <>
      <label className="kt__search">
        <i className="ti ti-search" aria-hidden="true" />
        <input type="search" placeholder="Search recipes" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search recipes" />
      </label>
      <div className="kt__pick">
        {rows.length === 0 && <div className="kt__empty">No recipe matches.</div>}
        {rows.map((r) => (
          <button key={r.id} className={selected === r.id ? 'kt__picked' : ''} onClick={() => onPick(r)}>
            <span>
              {r.name}
              <br />
              <small className={r.can_make ? 'kt__ok' : 'kt__warn'}>
                {r.can_make ? (r.planned ? `Set aside for ${r.planned}` : 'Can make now') : `Missing: ${r.missing.join(', ')}`}
              </small>
            </span>
            <PacePill spoons={r.spoons} minutes={r.minutes} />
          </button>
        ))}
      </div>
    </>
  );
}

/** Today onward, this week and next — the days a meal can be given. */
export function DayPicker({
  today,
  date,
  slot,
  onChange,
}: {
  today: string;
  date: string;
  slot: PlanSlot;
  onChange: (date: string, slot: PlanSlot) => void;
}) {
  const days = Array.from({ length: 10 }, (_, n) => addDays(today, n));
  return (
    <>
      <div className="kt__chiprow">
        {days.map((d) => (
          <button key={d} className={`kt__chip ${d === date ? 'kt__chip--on' : ''}`} onClick={() => onChange(d, slot)}>
            {d === today ? 'Today' : `${dayShort(d)} ${Number(d.slice(8))}`}
          </button>
        ))}
      </div>
      <div className="kt__chips">
        {(['lunch', 'dinner'] as const).map((s) => (
          <button key={s} className={`kt__chip ${s === slot ? 'kt__chip--on' : ''}`} onClick={() => onChange(date, s)}>
            {titleCase(s)}
          </button>
        ))}
      </div>
    </>
  );
}

// ── Items and amounts: the picker and stepper I ate… and + extra share ─────

/** An item and how much, as drafted: per is a pack's id when it's in packs, null for servings / the count. */
export type PortionDraft = { item_id: string; amount: number; per: string | null };

const draftFromExtra = (x: ExtraView): PortionDraft => ({
  item_id: x.item_id,
  amount: x.packs ?? x.qty ?? 1,
  per: x.packs !== null && x.product_id ? x.product_id : null,
});

/** The Worker's shape: { item, qty } or { item, packs, product }; an in / low / out item just names itself. */
function portionBody(d: PortionDraft, items: ItemView[]): Record<string, unknown> {
  const item = items.find((i) => i.id === d.item_id);
  if (item?.tracking === 'state') return { item: d.item_id };
  return d.per ? { item: d.item_id, packs: d.amount, product: d.per } : { item: d.item_id, qty: d.amount };
}

/** One search over recipes (optional) and pantry items; tap one to pick it. */
export function KitchenSearch({
  items,
  recipes,
  slot,
  onItem,
  onRecipe,
  skip = [],
  placeholder,
}: {
  items: ItemView[];
  recipes?: RecipeView[];
  slot?: RecipeSlot | null;
  onItem: (i: ItemView) => void;
  onRecipe?: (r: RecipeView) => void;
  /** Item ids not to offer (already picked, or the quick button's item). */
  skip?: string[];
  placeholder: string;
}) {
  const [q, setQ] = useState('');
  const ql = q.trim().toLowerCase();
  const rs = useMemo(
    () =>
      (recipes ?? [])
        .filter((r) => !r.archived && (!ql || r.name.toLowerCase().includes(ql)))
        .sort((a, b) => {
          const fa = slot && a.slots.includes(slot) ? 0 : 1;
          const fb = slot && b.slots.includes(slot) ? 0 : 1;
          return fa - fb || Number(b.can_make) - Number(a.can_make) || a.name.localeCompare(b.name);
        }),
    [recipes, ql, slot],
  );
  const is = useMemo(
    () => items.filter((i) => !skip.includes(i.id) && (!ql || i.name.toLowerCase().includes(ql))).sort((a, b) => a.name.localeCompare(b.name)),
    [items, ql, skip],
  );
  return (
    <>
      <label className="kt__search">
        <i className="ti ti-search" aria-hidden="true" />
        <input type="search" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} aria-label={placeholder} />
      </label>
      <div className="kt__pick">
        {rs.length === 0 && is.length === 0 && <div className="kt__empty">Nothing matches.</div>}
        {onRecipe && rs.length > 0 && <div className="kt__pick-sec">Recipes</div>}
        {onRecipe &&
          rs.map((r) => (
            <button key={r.id} onClick={() => (onRecipe(r), setQ(''))}>
              <span>
                {r.name}
                <br />
                <small className={r.can_make ? 'kt__ok' : 'kt__warn'}>
                  {r.can_make ? (r.planned ? `Set aside for ${r.planned}` : 'Can make now') : `Missing: ${r.missing.join(', ')}`}
                </small>
              </span>
              <PacePill spoons={r.spoons} minutes={r.minutes} />
            </button>
          ))}
        {onRecipe && is.length > 0 && <div className="kt__pick-sec">From the pantry</div>}
        {is.map((i) => (
          <button key={i.id} onClick={() => (onItem(i), setQ(''))}>
            <span>
              {i.name}
              <br />
              <small className="kt__muted">{i.tracking === 'state' ? titleCase(i.state ?? 'out') : `${amountWords(i)} in`}</small>
            </span>
            <i className="ti ti-plus" aria-hidden="true" />
          </button>
        ))}
      </div>
    </>
  );
}

const stepFmt = qtyWords;
/** Steppers move in halves: half a bag of Gummy Snakes is a real amount. */
const HALF = 0.5;

/** One picked item: a − n + stepper, servings / packs where it has a pack size, and a remove. */
export function PortionRow({ d, item, onChange, onRemove }: { d: PortionDraft; item: ItemView | undefined; onChange: (d: PortionDraft) => void; onRemove: () => void }) {
  if (!item) return null;
  const base = item.unit_label ?? (item.tracking === 'servings' ? 'Servings' : 'Count');
  const pack = item.products.find((p) => p.id === d.per);
  const total = pack ? d.amount * pack.servings_per_pack : d.amount;
  return (
    <div className="kt__portion">
      <div className="kt__row">
        <span className="kt__nm">
          {item.name}
          {item.tracking !== 'state' && pack && <span className="kt__sub">{amountWords(item, total)}</span>}
        </span>
        {item.tracking === 'state' ? (
          <span className="kt__sub">Logged, not counted</span>
        ) : (
          <span className="kt__stepper">
            <button aria-label="Half less" disabled={d.amount <= HALF} onClick={() => onChange({ ...d, amount: Math.max(HALF, d.amount - HALF) })}>
              −
            </button>
            <b>{stepFmt(d.amount)}</b>
            <button aria-label="Half more" onClick={() => onChange({ ...d, amount: d.amount + HALF })}>
              +
            </button>
          </span>
        )}
        <button className="kt__iconbtn" aria-label={`Remove ${item.name}`} onClick={onRemove}>
          <i className="ti ti-x" aria-hidden="true" />
        </button>
      </div>
      {item.tracking !== 'state' && item.products.length > 0 && (
        <div className="kt__chips">
          <button className={`kt__chip kt__chip--sm ${!d.per ? 'kt__chip--on' : ''}`} onClick={() => onChange({ ...d, per: null })}>
            {titleCase(base)}
          </button>
          {item.products.map((p) => (
            <button key={p.id} className={`kt__chip kt__chip--sm ${d.per === p.id ? 'kt__chip--on' : ''}`} onClick={() => onChange({ ...d, per: p.id })}>
              {item.products.length === 1 ? 'Packs' : p.name} · {stepFmt(p.servings_per_pack)} each
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The meal a picked recipe would be eating: the same rule the Worker uses. */
function matchPlan(k: KitchenState, recipeId: string, date: string, slot: LogSlot | null): OpenPlan | null {
  const planned = k.open_plans.filter((p) => p.status === 'planned' && p.recipe_id === recipeId && p.date === date);
  return (
    planned.find((p) => p.slot === slot || slot === 'snack') ??
    planned[0] ??
    k.open_plans.find((p) => p.status === 'deferred' && p.recipe_id === recipeId) ??
    null
  );
}

/**
 * I ate… — one entry holding any mix of a recipe, pantry items and a note.
 * The slot is always chosen, never guessed from the clock. Picking a recipe
 * that's planned (that day, or in Still to eat) fills in that meal's extras
 * to adjust; what's confirmed is what comes off.
 */
export function AteSheet({
  k,
  act,
  onClose,
  preset,
}: {
  k: KitchenState;
  act: Act;
  onClose: () => void;
  preset?: { recipe?: string | null; slot?: LogSlot; date?: string } | null;
}) {
  const [slot, setSlot] = useState<LogSlot | null>(preset?.slot ?? null);
  const [date, setDate] = useState(preset?.date ?? k.today);
  const [recipe, setRecipe] = useState<string | null>(null);
  const [plan, setPlan] = useState<OpenPlan | null>(null);
  const [portions, setPortions] = useState<PortionDraft[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [asks, setAsks] = useState<{ item_id: string; name: string }[] | null>(null);

  const pickRecipe = (id: string | null, d = date, s = slot) => {
    setRecipe(id);
    const p = id ? matchPlan(k, id, d, s) : null;
    setPlan(p);
    // A planned meal brings its extras; switching recipe drops the last meal's.
    setPortions((cur) => {
      const own = cur.filter((x) => !plan?.extras.some((e) => e.item_id === x.item_id));
      const add = (p?.extras ?? []).filter((e) => !own.some((x) => x.item_id === e.item_id)).map(draftFromExtra);
      return [...own, ...add];
    });
  };
  // Opened from a recipe's Had it: start with it picked.
  const [started, setStarted] = useState(false);
  if (!started) {
    setStarted(true);
    if (preset?.recipe) pickRecipe(preset.recipe, preset.date ?? k.today, preset.slot ?? null);
  }

  const pepsi = k.pepsi?.item_id;
  const ready = slot !== null && (recipe !== null || portions.length > 0 || note.trim().length > 0);
  const recipeName = k.recipes.find((r) => r.id === recipe)?.name;

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    const data = await act(
      'log',
      {
        slot,
        date,
        ...(recipe ? { recipe_id: recipe } : {}),
        ...(plan ? { plan_id: plan.plan_id } : {}),
        items: portions.map((d) => portionBody(d, k.items)),
        ...(note.trim() ? { other_note: note.trim() } : {}),
      },
      'Logged. The pantry\'s up to date.',
    );
    setBusy(false);
    if (!data) return;
    const state = portions
      .map((d) => k.items.find((i) => i.id === d.item_id))
      .filter((i): i is ItemView => i?.tracking === 'state')
      .map((i) => ({ item_id: i.id, name: i.name }));
    if (state.length) setAsks(state);
    else onClose();
  };

  if (asks) {
    return (
      <Sheet title="Logged" onClose={onClose}>
        <p className="kt__muted">Those are in / low / out, so nothing was counted down. Anything running low now?</p>
        {asks.map((a) => (
          <div key={a.item_id} className="kt__row">
            <span>{a.name}</span>
            <span className="kt__chips" style={{ flex: 'none' }}>
              {(['low', 'out'] as const).map((st) => (
                <button
                  key={st}
                  className="kt__chip kt__chip--sm"
                  onClick={async () => {
                    if (await act('stock', { item_id: a.item_id, state: st }, `${a.name}: ${st}.`)) {
                      setAsks((cur) => {
                        const left = (cur ?? []).filter((x) => x.item_id !== a.item_id);
                        if (!left.length) onClose();
                        return left;
                      });
                    }
                  }}
                >
                  Mark it {st}
                </button>
              ))}
            </span>
          </div>
        ))}
        <button className="kt__btn2" onClick={onClose}>
          Still fine
        </button>
      </Sheet>
    );
  }

  return (
    <Sheet title="I ate…" onClose={onClose}>
      <div className="kt__chips" role="group" aria-label="Which meal">
        {(['breakfast', 'lunch', 'dinner', 'snack'] as const).map((s) => (
          <button
            key={s}
            className={`kt__chip ${s === slot ? 'kt__chip--on' : ''}`}
            onClick={() => {
              setSlot(s);
              if (recipe && !plan) pickRecipe(recipe, date, s);
            }}
          >
            {titleCase(s)}
          </button>
        ))}
      </div>
      <label className="kt__field">
        When
        <input
          type="date"
          value={date}
          max={k.today}
          onChange={(e) => {
            const d = e.target.value || k.today;
            setDate(d);
            if (recipe) pickRecipe(recipe, d, slot);
          }}
        />
      </label>

      {(recipe || portions.length > 0) && (
        <div className="kt__picked-list">
          {recipe && (
            <div className="kt__portion">
              <div className="kt__row">
                <span className="kt__nm">
                  {recipeName}
                  <span className="kt__sub">{plan ? `Planned for ${plan.when}${plan.extras.length ? ', its extras are filled in' : ''}` : 'Recipe'}</span>
                </span>
                <button className="kt__iconbtn" aria-label={`Remove ${recipeName}`} onClick={() => pickRecipe(null)}>
                  <i className="ti ti-x" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
          {portions.map((d, n) => (
            <PortionRow
              key={d.item_id}
              d={d}
              item={k.items.find((i) => i.id === d.item_id)}
              onChange={(next) => setPortions((cur) => cur.map((x, i) => (i === n ? next : x)))}
              onRemove={() => setPortions((cur) => cur.filter((_, i) => i !== n))}
            />
          ))}
        </div>
      )}

      <KitchenSearch
        items={k.items}
        recipes={k.recipes}
        slot={slot === 'snack' ? null : slot}
        skip={[...portions.map((p) => p.item_id), ...(pepsi ? [pepsi] : [])]}
        placeholder={recipe ? 'Add something from the pantry' : 'Search recipes and the pantry'}
        onRecipe={(r) => pickRecipe(r.id)}
        onItem={(i) => setPortions((cur) => [...cur, { item_id: i.id, amount: 1, per: null }])}
      />

      <label className="kt__field">
        Anything else? (optional)
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Takeaway in town" />
      </label>
      <p className="kt__muted">
        {slot === null ? 'Pick which meal it was first.' : 'What you confirm is what comes off the pantry. A note on its own touches nothing.'}
      </p>
      <button className="kt__btn kt__btn--wide" disabled={!ready || busy} onClick={save}>
        {busy ? 'Logging…' : 'Log it'}
      </button>

      <TodayLog k={k} act={act} />
    </Sheet>
  );
}

/** Today's entries, newest first, each with an undo. */
export function TodayLog({ k, act }: { k: KitchenState; act: Act }) {
  if (!k.today_log.length) return null;
  return (
    <section className="kt__todaylog">
      <h3 className="kt__h3">Eaten today</h3>
      {k.today_log.map((l) => (
        <div key={l.log_id} className="kt__row kt__logrow">
          <span className="kt__nm">
            {l.what}
            <span className="kt__sub">{titleCase(l.slot)}</span>
          </span>
          <button
            className="kt__btn2 kt__btn--sm"
            onClick={() => {
              if (window.confirm(`Undo ${l.what}? Stock and the plan go back to how they were.`)) {
                void act('log/undo', { log_id: l.log_id }, `Undone. ${l.what} is back how it was.`);
              }
            }}
          >
            Undo
          </button>
        </div>
      ))}
    </section>
  );
}

/** + extra on a planned meal: the same picker and stepper, saved as the meal's whole extras list. */
export function ExtrasSheet({
  k,
  act,
  planId,
  name,
  when,
  extras,
  onClose,
}: {
  k: KitchenState;
  act: Act;
  planId: string;
  name: string;
  when: string;
  extras: ExtraView[];
  onClose: () => void;
}) {
  const [drafts, setDrafts] = useState<PortionDraft[]>(extras.map(draftFromExtra));
  const [busy, setBusy] = useState(false);
  const pepsi = k.pepsi?.item_id;
  return (
    <Sheet title={`Extras with ${name}`} onClose={onClose}>
      <p className="kt__muted">For {when} only, not the recipe. They're set aside like its ingredients.</p>
      {drafts.length > 0 && (
        <div className="kt__picked-list">
          {drafts.map((d, n) => (
            <PortionRow
              key={d.item_id}
              d={d}
              item={k.items.find((i) => i.id === d.item_id)}
              onChange={(next) => setDrafts((cur) => cur.map((x, i) => (i === n ? next : x)))}
              onRemove={() => setDrafts((cur) => cur.filter((_, i) => i !== n))}
            />
          ))}
        </div>
      )}
      <KitchenSearch
        items={k.items}
        skip={[...drafts.map((d) => d.item_id), ...(pepsi ? [pepsi] : [])]}
        placeholder="Add from the pantry"
        onItem={(i) => setDrafts((cur) => [...cur, { item_id: i.id, amount: 1, per: null }])}
      />
      <button
        className="kt__btn kt__btn--wide"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const ok = await act(
            'plan',
            { action: 'extras', plan_id: planId, extras: drafts.map((d) => portionBody(d, k.items)) },
            drafts.length ? 'Extras saved and set aside.' : 'Extras cleared.',
          );
          setBusy(false);
          if (ok) onClose();
        }}
      >
        {busy ? 'Saving…' : 'Save extras'}
      </button>
    </Sheet>
  );
}

// ── Add / edit recipe ────────────────────────────────────────────────────────

export function RecipeForm({
  items,
  recipe,
  act,
  onClose,
  onSaved,
}: {
  items: ItemView[];
  recipe: RecipeDetail | null;
  act: Act;
  onClose: () => void;
  onSaved: (id: string | null) => void;
}) {
  const [name, setName] = useState(recipe?.name ?? '');
  const [spoons, setSpoons] = useState<number>(recipe?.spoons ?? 2);
  const [minutes, setMinutes] = useState<number>(recipe?.minutes ?? 15);
  const [slots, setSlots] = useState<RecipeSlot[]>(recipe?.slots ?? ['dinner']);
  const [workLunch, setWorkLunch] = useState(recipe?.work_lunch ?? false);
  const [steps, setSteps] = useState(recipe?.steps ?? '');
  const [notes, setNotes] = useState(recipe?.notes ?? '');
  const [ings, setIngs] = useState<IngDraft[]>(
    recipe?.ingredients.map((i) => ({ item: i.name, amount: i.amount === null ? '' : String(i.amount), is_sprinkle: i.is_sprinkle })) ?? [],
  );
  const [busy, setBusy] = useState(false);
  const known = (n: string) => items.find((i) => i.name.toLowerCase() === n.trim().toLowerCase());
  const inPantry = (n: string) => known(n) !== undefined;
  // What the recipe held when the form opened: a save sends only what differs
  // from it, and asks if one of those changed underneath her (changedFields.ts).
  const clash = useClash<RecipeBody, RecipeDetail>(recipe ? bodyOfRecipe(recipe, inPantry) : null);

  const toggleSlot = (s: RecipeSlot) => setSlots((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  const setIng = (n: number, patch: Partial<IngDraft>) => setIngs((cur) => cur.map((x, i) => (i === n ? { ...x, ...patch } : x)));

  const save = () => send(bodyOf({ name, spoons, minutes, slots, workLunch, steps, notes, ings }, inPantry), clash.from);

  // The save itself. A new recipe sends everything. An edit sends only what
  // changed since `from`, with what each of those held then; the Worker
  // refuses if one of them has changed underneath her.
  const send = async (mine: RecipeBody, from: RecipeBody | null) => {
    const changed = from ? whatToSend(from, mine) : null;
    if (recipe && !changed) return onSaved(recipe.id); // nothing changed: nothing to send
    setBusy(true);
    clash.clear();
    const body: Record<string, unknown> = recipe && changed ? { id: recipe.id, ...changed.patch, _was: changed.was } : { ...mine };
    const data = await act('recipe', body, recipe ? 'Saved.' : `${mine.name} is in the library.`, (answer) => {
      // Refused because it changed while she had it open: ask, don't pick.
      const held = answer.recipe as RecipeDetail | undefined;
      if (held) clash.refused(mine, bodyOfRecipe(held, inPantry), held);
    });
    setBusy(false);
    if (data) onSaved((data.result as { id?: string } | undefined)?.id ?? recipe?.id ?? null);
  };

  // She chose. The form takes what she chose, and saves again from the latest.
  const keep = (kept: Choice) => {
    const next = clash.settle(kept);
    if (!next) return;
    const v = valuesOfBody(next.form);
    setName(v.name);
    setSpoons(v.spoons);
    setMinutes(v.minutes);
    setSlots(v.slots);
    setWorkLunch(v.workLunch);
    setSteps(v.steps);
    setNotes(v.notes);
    setIngs(v.ings);
    void send(next.form, next.opened);
  };

  return (
    <Sheet title={recipe ? 'Edit recipe' : 'New recipe'} onClose={onClose}>
      <label className="kt__field">
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Cheesy chips" />
      </label>
      <div className="kt__field">
        <span>
          Spoons <span className="kt__muted">· the energy it takes: {spoonWords(spoons)}</span>
        </span>
        <div className="kt__spoonpick" role="radiogroup" aria-label="Spoons">
          {SPOONS.map((n) => (
            <button key={n} role="radio" aria-checked={spoons === n} aria-label={spoonWords(n)} onClick={() => setSpoons(n)}>
              <SpoonIcon off={n > spoons} />
            </button>
          ))}
        </div>
      </div>
      <div className="kt__field">
        <span>
          Rough time <span className="kt__muted">· start to finish</span>
        </span>
        <div className="kt__chips">
          {TIME_STEPS.map((m) => (
            <button key={m} className={`kt__chip kt__chip--sm ${minutes === m ? 'kt__chip--on' : ''}`} onClick={() => setMinutes(m)}>
              {timeWords(m)}
            </button>
          ))}
        </div>
      </div>
      <div className="kt__field">
        Good for
        <div className="kt__chips">
          {(['breakfast', 'lunch', 'dinner'] as const).map((s) => (
            <button key={s} className={`kt__chip ${slots.includes(s) ? 'kt__chip--on' : ''}`} onClick={() => toggleSlot(s)}>
              {titleCase(s)}
            </button>
          ))}
          <button className={`kt__chip ${workLunch ? 'kt__chip--on' : ''}`} onClick={() => setWorkLunch((w) => !w)}>
            Work lunch
          </button>
        </div>
      </div>
      <div className="kt__field">
        Ingredients (amounts in each item's own units)
        {ings.map((ing, n) => {
          const item = known(ing.item);
          return (
            <div key={n} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div className="kt__ing">
                <input
                  list="kt-items"
                  value={ing.item}
                  onChange={(e) => setIng(n, { item: e.target.value })}
                  placeholder="Item"
                  aria-label="Item"
                />
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={ing.amount}
                  disabled={item?.tracking === 'state' || ing.is_sprinkle}
                  onChange={(e) => setIng(n, { amount: e.target.value })}
                  placeholder={item?.tracking === 'state' ? '—' : '1'}
                  aria-label="Amount"
                />
                <button
                  className={`kt__chip ${ing.is_sprinkle ? 'kt__chip--on' : ''}`}
                  title="A sprinkle never takes stock or blocks the recipe"
                  onClick={() => setIng(n, { is_sprinkle: !ing.is_sprinkle, amount: '' })}
                >
                  Sprinkle
                </button>
                <button className="kt__iconbtn" aria-label="Remove" onClick={() => setIngs((cur) => cur.filter((_, i) => i !== n))}>
                  <i className="ti ti-trash" aria-hidden="true" />
                </button>
              </div>
              {ing.item.trim() && !item && (
                <div className="kt__chips">
                  <span className="kt__muted">New to the pantry, tracked as</span>
                  {(['servings', 'count', 'state'] as const).map((t) => (
                    <button key={t} className={`kt__chip ${(ing.newTracking ?? 'servings') === t ? 'kt__chip--on' : ''}`} onClick={() => setIng(n, { newTracking: t })}>
                      {t === 'state' ? 'in / low / out' : t}
                    </button>
                  ))}
                </div>
              )}
              {item && <span className="kt__muted">{item.tracking === 'state' ? 'In / low / out — no amount needed' : item.unit_label ?? item.tracking}</span>}
            </div>
          );
        })}
        <datalist id="kt-items">
          {items.map((i) => (
            <option key={i.id} value={i.name} />
          ))}
        </datalist>
        <button className="kt__btn2" onClick={() => setIngs((cur) => [...cur, { item: '', amount: '1', is_sprinkle: false }])}>
          + Add an ingredient
        </button>
      </div>
      <label className="kt__field">
        Steps (optional)
        <textarea value={steps} onChange={(e) => setSteps(e.target.value)} placeholder={'1. Chips in the air fryer.\n2. Cheese on cold at the end.'} />
      </label>
      <label className="kt__field">
        Notes
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} style={{ minHeight: 60 }} />
      </label>
      {clash.clash && <SaveClash what={clash.words(RECIPE_WORDS)} busy={busy} onMine={() => keep('mine')} onLatest={() => keep('latest')} />}
      <button className="kt__btn kt__btn--wide" disabled={busy || !name.trim() || (slots.length === 0 && !workLunch)} onClick={() => void save()}>
        {busy ? 'Saving…' : 'Save recipe'}
      </button>
    </Sheet>
  );
}

// ── New product (and new item) ───────────────────────────────────────────────

export function ProductForm({ items, itemId, act, onClose }: { items: ItemView[]; itemId?: string | null; act: Act; onClose: () => void }) {
  const preset = items.find((i) => i.id === itemId);
  const [item, setItem] = useState(preset?.name ?? '');
  const [tracking, setTracking] = useState<Tracking>('servings');
  const [name, setName] = useState('');
  const [per, setPer] = useState('1');
  const [aliases, setAliases] = useState('');
  // A new item's starting stock. Left blank, it's "not counted yet" — never "out".
  const [startQty, setStartQty] = useState('');
  const [startState, setStartState] = useState<'in' | 'low' | 'out' | null>(null);
  const [busy, setBusy] = useState(false);
  const known = items.find((i) => i.name.toLowerCase() === item.trim().toLowerCase());
  const save = async () => {
    setBusy(true);
    const ok = await act(
      'product',
      {
        item: item.trim(),
        ...(known
          ? {}
          : {
              tracking,
              ...(tracking === 'state' ? (startState ? { state: startState } : {}) : startQty.trim() !== '' ? { quantity: Number(startQty) } : {}),
            }),
        ...(name.trim() && (known?.tracking ?? tracking) !== 'state'
          ? { name: name.trim(), servings_per_pack: Number(per) || 1, receipt_aliases: aliases.split(',').map((a) => a.trim()).filter(Boolean) }
          : {}),
      },
      known ? `Saved ${name.trim() || item.trim()}.` : `${item.trim()} is in the pantry.`,
    );
    setBusy(false);
    if (ok) onClose();
  };
  const state = (known?.tracking ?? tracking) === 'state';
  return (
    <Sheet title={preset ? `A pack of ${preset.name}` : 'New item or pack'} onClose={onClose}>
      <label className="kt__field">
        Item
        <input list="kt-items-p" value={item} onChange={(e) => setItem(e.target.value)} placeholder="Sweetcorn" disabled={!!preset} />
        <datalist id="kt-items-p">
          {items.map((i) => (
            <option key={i.id} value={i.name} />
          ))}
        </datalist>
      </label>
      {item.trim() && !known && (
        <div className="kt__field">
          New to the pantry — tracked as
          <div className="kt__chips">
            {(['servings', 'count', 'state'] as const).map((t) => (
              <button key={t} className={`kt__chip ${tracking === t ? 'kt__chip--on' : ''}`} onClick={() => setTracking(t)}>
                {t === 'state' ? 'in / low / out' : t}
              </button>
            ))}
          </div>
        </div>
      )}
      {item.trim() && !known && (
        <div className="kt__field">
          What's in now? (leave it and it stays off the list until you count it)
          {tracking === 'state' ? (
            <div className="kt__chips">
              {(['in', 'low', 'out'] as const).map((st) => (
                <button key={st} className={`kt__chip ${startState === st ? 'kt__chip--on' : ''}`} onClick={() => setStartState(startState === st ? null : st)}>
                  {st.charAt(0).toUpperCase() + st.slice(1)}
                </button>
              ))}
            </div>
          ) : (
            <input type="number" min="0" step="0.5" value={startQty} onChange={(e) => setStartQty(e.target.value)} placeholder="Not counted yet" aria-label="How many now" />
          )}
        </div>
      )}
      {!state && (
        <>
          <label className="kt__field">
            Pack name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Big tin" />
          </label>
          <label className="kt__field">
            {(known?.tracking ?? tracking) === 'count' ? 'Units per pack' : 'Servings per pack'}
            <input type="number" min="0.5" step="0.5" value={per} onChange={(e) => setPer(e.target.value)} />
          </label>
          <label className="kt__field">
            How it shows on a receipt (optional, commas between)
            <input value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="WW CORN KERNELS 420G" />
          </label>
        </>
      )}
      <button className="kt__btn kt__btn--wide" disabled={busy || !item.trim() || (!!known && !name.trim())} onClick={save}>
        {busy ? 'Saving…' : 'Save'}
      </button>
    </Sheet>
  );
}
