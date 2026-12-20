/**
 * The Kitchen — room ten (8 Oct 2026). The food side of the house, built
 * from the approved Claude Design mockup of the Kitchen.
 *
 * Its job is to take two decisions off its owner — what's in, and what
 * they fancy — on the days their energy is lowest. So the room never asks for
 * precision: servings and counts, a tap to log, a tap for the quick item, and
 * suggestions that only ever use what isn't set aside for a planned meal.
 *
 * Five tabs (Today, Plan, Recipes, Pantry, Shopping) over ONE read of the
 * Kitchen's state (GET /api/kitchen/state); every write goes through the
 * same store functions the Jay tools use, then the room re-reads. Shopping
 * reads its own list too, because that one talks to Home Assistant.
 *
 * Its own lane: everything lives in frontend/src/kitchen/ beside the
 * backend's kitchen/ folder, so it can be lifted out later.
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { MD_PLUGINS } from '../markdown';
import { useBackLayer, useReadSequence, useVisiblePoll } from '../hooks';
import { StaleRibbon } from '../StaleRibbon';
import { staleAfter } from '../staleness';
import {
  addDays,
  amountWords,
  dayLong,
  dayShort,
  kitchenGet,
  haFailed,
  kitchenPost,
  listAlone,
  qtyWords,
  spoonWords,
  timeWords,
  titleCase,
  TRACKING_WORDS,
  type Cell,
  type ExtraView,
  type ItemView,
  type KitchenState,
  type Level,
  type ListState,
  type LogSlot,
  type PlanSlot,
  type RecipeDetail,
  type Suggestion,
  type Tracking,
  type Waiting,
} from './data';
import { AteSheet, DayPicker, PacePill, Spoons, ExtrasSheet, ProductForm, RecipeForm, RecipePicker, Sheet, TodayLog, type Act } from './parts';
import { WriteError } from '../writeAnswer';
import { movedBody } from '../changedFields';
import './kitchen.css';
import { dayOf } from '../../../shared/place';
import { KITCHEN_WORDS } from '../this-house';
import { useIdentity } from '../identity';

type Tab = 'today' | 'plan' | 'recipes' | 'pantry' | 'shopping';
const TABS: { id: Tab; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'plan', label: 'Plan' },
  { id: 'recipes', label: 'Recipes' },
  { id: 'pantry', label: 'Pantry' },
  { id: 'shopping', label: 'Shopping' },
];

type SheetState =
  | { kind: 'ate'; recipe?: string | null; slot?: LogSlot; date?: string }
  | { kind: 'extras'; planId: string; name: string; when: string; extras: ExtraView[] }
  | { kind: 'slot'; date: string; slot: PlanSlot; cell: Cell }
  | { kind: 'swap'; planId: string; slot: PlanSlot | null }
  | { kind: 'give-day'; meal: Waiting; lapsed: boolean }
  | { kind: 'add-to-plan'; recipeId: string; name: string }
  | { kind: 'recipe-form'; recipe: RecipeDetail | null }
  | { kind: 'product'; itemId?: string | null }
  | null;

const POLL_MS = 60_000;

export function Kitchen({ active }: { active: boolean }) {
  const [tab, setTab] = useState<Tab>('today');
  const [k, setK] = useState<KitchenState | null>(null);
  const [week, setWeek] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [recipeId, setRecipeId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  const seq = useReadSequence();

  const fetchState = useCallback(
    async (w: string | null) => {
      const s = seq.begin();
      try {
        const data = await kitchenGet<KitchenState>(`state${w ? `?week=${w}` : ''}`);
        if (!seq.isCurrent(s)) return true;
        setK(data);
        setLoadError(null);
        return true;
      } catch (e) {
        if (seq.isCurrent(s)) setLoadError((e as Error).message);
        return false;
      }
    },
    [seq],
  );
  const load = useCallback(() => fetchState(week), [fetchState, week]);

  // The poll does the first load on entering the room; a week change loads
  // straight away from its own button. Its health feeds the stale ribbon:
  // stock and the plan used to stay on screen as if live when a refresh failed.
  const { lastSuccessAt, failing } = useVisiblePoll(load, POLL_MS, active);
  const goWeek = (w: string | null) => {
    setWeek(w);
    void fetchState(w);
  };

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), toast.bad ? 7000 : 3500);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Requests in flight, by what they ask for. A second tap that asks for the
  // very same thing while the first is still working is dropped — every write
  // waits on a Home Assistant sync, so there is a real gap to tap twice in.
  const inFlight = useRef(new Set<string>());
  const act: Act = useCallback(
    async (path, body, done, onMoved) => {
      const key = `${path}:${JSON.stringify(body)}`;
      if (inFlight.current.has(key)) return null;
      inFlight.current.add(key);
      try {
        const data = await kitchenPost(path, body);
        const haNote = haFailed(data.list) ? ` (Home Assistant's list didn't update: ${data.list!.ha_error})` : '';
        if (done || haNote) setToast({ text: `${done ?? 'Done.'}${haNote}`, bad: Boolean(haNote) });
        await load();
        return data;
      } catch (e) {
        // Refused because it changed while she had the form open: the form
        // asks which to keep, so no toast says it failed (changedFields.ts).
        const moved = onMoved && e instanceof WriteError ? movedBody(e.body) : null;
        if (moved && onMoved) onMoved(moved);
        else setToast({ text: (e as Error).message, bad: true });
        return null;
      } finally {
        inFlight.current.delete(key);
      }
    },
    [load],
  );

  useBackLayer(recipeId !== null && tab === 'recipes', () => setRecipeId(null), 30);

  if (!k) {
    return (
      <div className="kt">
        <div className="kt__empty">{loadError ? `The Kitchen didn't answer: ${loadError}` : 'Opening the Kitchen…'}</div>
      </div>
    );
  }

  const showRecipe = tab === 'recipes' && recipeId !== null;

  return (
    <div className="kt">
      <StaleRibbon lastSuccessAt={lastSuccessAt} failing={failing} staleMs={staleAfter(POLL_MS)} />
      {!showRecipe && (
        <>
          <div className="kt__head">
            <p className="kt__cap">{k.today_words}</p>
            <h1 className="kt__title">The Kitchen</h1>
          </div>
          <nav className="kt__tabs" aria-label="Kitchen">
            {TABS.map((t) => (
              <button key={t.id} className={`kt__tab ${tab === t.id ? 'kt__tab--on' : ''}`} onClick={() => setTab(t.id)} aria-current={tab === t.id}>
                {t.label}
              </button>
            ))}
          </nav>
        </>
      )}

      {tab === 'today' && <Today k={k} act={act} setSheet={setSheet} goTo={setTab} />}
      {tab === 'plan' && (
        <Plan
          k={k}
          act={act}
          setSheet={setSheet}
          onWeek={(m) => goWeek(m === k.this_monday ? null : m)}
        />
      )}
      {tab === 'recipes' &&
        (recipeId ? (
          <RecipePage id={recipeId} k={k} act={act} setSheet={setSheet} onBack={() => setRecipeId(null)} />
        ) : (
          <Recipes k={k} act={act} onOpen={setRecipeId} onNew={() => setSheet({ kind: 'recipe-form', recipe: null })} />
        ))}
      {tab === 'pantry' && <Pantry k={k} act={act} setSheet={setSheet} />}
      {tab === 'shopping' && <Shopping k={k} active={active && tab === 'shopping'} onToast={(text, bad) => setToast({ text, bad })} />}

      {sheet?.kind === 'ate' && <AteSheet k={k} act={act} preset={sheet} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'extras' && (
        <ExtrasSheet k={k} act={act} planId={sheet.planId} name={sheet.name} when={sheet.when} extras={sheet.extras} onClose={() => setSheet(null)} />
      )}
      {sheet?.kind === 'slot' && <SlotSheet k={k} act={act} s={sheet} setSheet={setSheet} />}
      {sheet?.kind === 'swap' && (
        <Sheet title="Swap for…" onClose={() => setSheet(null)}>
          <RecipePicker
            recipes={k.recipes}
            slot={sheet.slot}
            onPick={async (r) => {
              if (await act('plan', { action: 'swap', plan_id: sheet.planId, recipe_id: r.id }, `Swapped for ${r.name}.`)) setSheet(null);
            }}
          />
        </Sheet>
      )}
      {sheet?.kind === 'give-day' && <GiveDaySheet k={k} act={act} meal={sheet.meal} lapsed={sheet.lapsed} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'add-to-plan' && <AddToPlanSheet k={k} act={act} recipeId={sheet.recipeId} name={sheet.name} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'recipe-form' && (
        <RecipeForm
          items={k.items}
          recipe={sheet.recipe}
          act={act}
          onClose={() => setSheet(null)}
          onSaved={(id) => {
            setSheet(null);
            if (id) {
              setTab('recipes');
              setRecipeId(id);
            }
          }}
        />
      )}
      {sheet?.kind === 'product' && <ProductForm items={k.items} itemId={sheet.itemId} act={act} onClose={() => setSheet(null)} />}

      {toast && <div className={`kt__toast ${toast.bad ? 'kt__toast--bad' : ''}`} role="status">{toast.text}</div>}
    </div>
  );
}

// ── Today ────────────────────────────────────────────────────────────────────

/** The ideas' filter: at most this many spoons, at most about this long. null = any. */
type IdeaFilter = { spoons: number | null; minutes: number | null };
const IDEA_FILTER_KEY = 'vale.kitchen.idea-filter';
const SPOON_CAPS = [1, 2, 3, 4] as const;
const TIME_CAPS = [10, 15, 30, 60] as const;

function readIdeaFilter(): IdeaFilter {
  try {
    const v = JSON.parse(localStorage.getItem(IDEA_FILTER_KEY) ?? 'null');
    return { spoons: typeof v?.spoons === 'number' ? v.spoons : null, minutes: typeof v?.minutes === 'number' ? v.minutes : null };
  } catch {
    return { spoons: null, minutes: null };
  }
}

function suggestPath(slot: string, f: IdeaFilter, exclude: string[]): string {
  const q = new URLSearchParams({ slot });
  if (f.spoons) q.set('max_spoons', String(f.spoons));
  if (f.minutes) q.set('max_minutes', String(f.minutes));
  if (exclude.length) q.set('exclude', exclude.join(','));
  return `suggest?${q}`;
}

function Today({ k, act, setSheet, goTo }: { k: KitchenState; act: Act; setSheet: (s: SheetState) => void; goTo: (t: Tab) => void }) {
  const [extra, setExtra] = useState<Suggestion[] | null>(null);
  const [seen, setSeen] = useState<string[]>([]);
  const [filter, setFilterState] = useState<IdeaFilter>(readIdeaFilter);
  const filtered = filter.spoons !== null || filter.minutes !== null;
  const next = k.next;
  // The snapshot's ideas are unfiltered; with a filter on, only fetched ones count.
  const ideas = extra ?? (filtered ? [] : next.suggestions);
  const planned = next.planned;
  // Reset "show me different ones" whenever the next meal itself changes.
  const key = `${next.date}-${next.slot}-${planned?.plan_id ?? ''}`;
  const [lastKey, setLastKey] = useState(key);
  if (key !== lastKey) {
    setLastKey(key);
    setExtra(null);
    setSeen([]);
  }

  const different = async () => {
    const exclude = [...seen, ...ideas.map((i) => i.recipe_id)];
    try {
      const r = await kitchenGet<{ suggestions: Suggestion[] }>(suggestPath(next.slot, filter, exclude));
      setSeen(exclude);
      setExtra(r.suggestions.length ? r.suggestions : []);
    } catch {
      /* keep what's showing */
    }
  };

  // A filter on (or changed, or a new slot): fetch fresh ideas that fit it.
  const filterKey = `${key}|${filter.spoons ?? ''}|${filter.minutes ?? ''}`;
  useEffect(() => {
    if (planned || !filtered) return;
    let live = true;
    kitchenGet<{ suggestions: Suggestion[] }>(suggestPath(next.slot, filter, []))
      .then((r) => live && setExtra(r.suggestions))
      .catch(() => live && setExtra([]));
    return () => {
      live = false;
    };
    // filterKey carries everything this depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  const setFilter = (f: IdeaFilter) => {
    setFilterState(f);
    setSeen([]);
    setExtra(null);
    try {
      localStorage.setItem(IDEA_FILTER_KEY, JSON.stringify(f));
    } catch {
      /* a convenience only */
    }
  };

  const rows = k.this_week.days.filter((d) => d.date >= k.today);
  const listCount = k.list.length;
  const firstStaple = k.list.find((l) => l.reason === 'staple') ?? k.list[0];
  const slotWord = next.when === next.slot ? titleCase(next.slot) : titleCase(next.when);

  return (
    <>
      <div className="kt__body">
        <section className="kt__card kt__card--hero">
          {planned ? (
            <>
              <div className="kt__row">
                <p className="kt__cap kt__label">Next meal · {slotWord}</p>
                <PacePill spoons={planned.spoons} minutes={planned.minutes} />
              </div>
              <div>
                <h2 className="kt__h2">{planned.name}</h2>
                {planned.extras.length > 0 && <p className="kt__extras">With {listWords(planned.extras.map((x) => x.words))}</p>}
                <p className={planned.ready ? 'kt__muted' : 'kt__warn'}>{planned.note}</p>
              </div>
              <WorkingButton
                className="kt__btn kt__btn--wide"
                onAct={() =>
                  // With extras, open I ate… filled in, so what she actually had is what comes off.
                  planned.extras.length
                    ? setSheet({ kind: 'ate', recipe: planned.recipe_id, slot: next.slot, date: next.date })
                    : act('log', { slot: next.slot, date: next.date, recipe_id: planned.recipe_id, plan_id: planned.plan_id }, `Had ${planned.name}. Stock's updated.`)
                }
              >
                Had it
              </WorkingButton>
              <button
                className="kt__link"
                onClick={() => setSheet({ kind: 'extras', planId: planned.plan_id, name: planned.name, when: slotWord.toLowerCase(), extras: planned.extras })}
              >
                + extra
              </button>
              <div className="kt__btns">
                <button className="kt__btn2" onClick={() => setSheet({ kind: 'swap', planId: planned.plan_id, slot: next.slot })}>
                  Swap
                </button>
                <button className="kt__btn2" onClick={() => act('plan', { action: 'defer', plan_id: planned.plan_id }, `${planned.name} is in Still to eat, its ingredients still set aside till Friday.`)}>
                  Defer
                </button>
                <button className="kt__btn2" onClick={() => act('plan', { action: 'skip', plan_id: planned.plan_id }, `Skipped. Its ingredients are back in the pool.`)}>
                  Skip
                </button>
              </div>
            </>
          ) : (
            <>
              <div>
                <p className="kt__cap kt__label">Next meal · {slotWord}</p>
                <h2 className="kt__h2">Nothing planned</h2>
                <p className="kt__muted">
                  {filtered && extra === null
                    ? 'Finding ideas that fit…'
                    : ideas.length
                    ? `${ideas.length === 3 ? 'Three ideas' : ideas.length === 2 ? 'Two ideas' : 'One idea'} from what's in. Nothing set aside for the week gets touched.`
                    : filtered
                      ? "Nothing that fits that can be made from what's free right now. Loosen the filter?"
                      : "Nothing in the library can be made from what's free right now."}
                </p>
              </div>
              <div className="kt__ideafilter">
                <div className="kt__chips" role="group" aria-label="Spoons">
                  <button className={`kt__chip kt__chip--sm ${filter.spoons === null ? 'kt__chip--on' : ''}`} onClick={() => setFilter({ ...filter, spoons: null })}>
                    Any spoons
                  </button>
                  {SPOON_CAPS.map((n) => (
                    <button
                      key={n}
                      className={`kt__chip kt__chip--sm ${filter.spoons === n ? 'kt__chip--on' : ''}`}
                      aria-label={`Up to ${spoonWords(n)}`}
                      onClick={() => setFilter({ ...filter, spoons: filter.spoons === n ? null : n })}
                    >
                      ≤ <Spoons n={n} />
                    </button>
                  ))}
                </div>
                <div className="kt__chips" role="group" aria-label="Time">
                  <button className={`kt__chip kt__chip--sm ${filter.minutes === null ? 'kt__chip--on' : ''}`} onClick={() => setFilter({ ...filter, minutes: null })}>
                    Any time
                  </button>
                  {TIME_CAPS.map((m) => (
                    <button
                      key={m}
                      className={`kt__chip kt__chip--sm ${filter.minutes === m ? 'kt__chip--on' : ''}`}
                      aria-label={`Up to ${timeWords(m)}`}
                      onClick={() => setFilter({ ...filter, minutes: filter.minutes === m ? null : m })}
                    >
                      ≤ {timeWords(m)}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                {ideas.map((s) => (
                  <div className="kt__idea" key={s.recipe_id}>
                    <div className="kt__idea-main">
                      <span className="kt__idea-name">{s.name}</span>
                      <span className="kt__idea-sub">
                        <PacePill spoons={s.spoons} minutes={s.minutes} />
                        {s.why}
                      </span>
                    </div>
                    <button
                      className="kt__btn2"
                      onClick={() => act('plan', { action: 'add', date: next.date, slot: next.slot, recipe_id: s.recipe_id }, `${s.name} it is. Its ingredients are set aside.`)}
                    >
                      Have this
                    </button>
                  </div>
                ))}
              </div>
              <button className="kt__btn2 kt__btn--dashed" onClick={different}>
                Show me different ones
              </button>
            </>
          )}
        </section>

        {k.scrounge && (
          <section className="kt__card kt__scrounge">
            <p className="kt__cap">Weekend breakfast</p>
            <p style={{ margin: 0, fontSize: 15 }}>
              {k.scrounge.length ? `Fancy breakfast? Up for grabs: ${listWords(k.scrounge)}.` : 'Nothing breakfasty is free this morning.'}
            </p>
            <p className="kt__muted" style={{ fontSize: 12 }}>
              Only from things not set aside for planned meals.
            </p>
          </section>
        )}

        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="kt__rowb">
            <h3 className="kt__h3">This week</h3>
            <button className="kt__link" onClick={() => goTo('plan')}>
              Full plan
            </button>
          </div>
          <div className="kt__card kt__strip">
            {rows.map((d) => (
              <div className="kt__strip-row" key={d.date}>
                <span className={`kt__strip-day ${d.date === k.today ? 'kt__strip-day--today' : ''}`}>{d.day}</span>
                <StripCell cell={d.lunch} />
                <StripCell cell={d.dinner} />
              </div>
            ))}
            <div className="kt__strip-row">
              <span />
              <span className="kt__cap" style={{ fontSize: 10 }}>
                Lunch
              </span>
              <span className="kt__cap" style={{ fontSize: 10 }}>
                Dinner
              </span>
            </div>
          </div>
        </section>

        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h3 className="kt__h3">Still to eat this week</h3>
          {k.still_to_eat.length ? (
            <div className="kt__chips">
              {k.still_to_eat.map((m) => (
                <button key={m.plan_id} className="kt__chip" onClick={() => setSheet({ kind: 'give-day', meal: m, lapsed: false })}>
                  {m.name}
                  {m.from ? ` · deferred from ${m.from}` : ''}
                </button>
              ))}
            </div>
          ) : (
            <p className="kt__muted">Nothing deferred. Clean slate.</p>
          )}
        </section>

        {k.today_log.length > 0 && (
          <div className="kt__card">
            <TodayLog k={k} act={act} />
          </div>
        )}

        <button className="kt__card kt__listline" onClick={() => goTo('shopping')}>
          <i className="ti ti-shopping-cart" aria-hidden="true" />
          <span>
            {listCount ? (
              <>
                <b>
                  {listCount} {listCount === 1 ? 'thing' : 'things'} on the list.
                </b>{' '}
                {firstStaple ? `${firstStaple.label} is one of them.` : ''}
              </>
            ) : (
              <>
                <b>The list's empty.</b> Nothing's running low.
              </>
            )}
          </span>
          <i className="ti ti-chevron-right" aria-hidden="true" />
        </button>
      </div>

      <div className="kt__fab-row">
        <button className="kt__ate" onClick={() => setSheet({ kind: 'ate' })}>
          <i className="ti ti-plus" aria-hidden="true" /> I ate…
        </button>
        {k.pepsi && (
          <button
            className="kt__pepsi"
            onClick={() => act('pepsi', {}, `One down. ${Math.max(0, (k.pepsi!.quantity ?? 0) - 1)} left.`)}
            title={`Takes one ${k.pepsi.name} out of the pantry`}
          >
            <i className="ti ti-bottle" aria-hidden="true" /> {KITCHEN_WORDS.quickButton(k.pepsi.name)} <small>{k.pepsi.quantity ?? 0}</small>
          </button>
        )}
      </div>
    </>
  );
}

const listWords = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')}, ${xs[xs.length - 1]}` : xs[0]);

function StripCell({ cell }: { cell: Cell }) {
  if (cell.eaten.length) return <span className="kt__eaten">{cell.eaten.map((e) => e.name).join(', ')}</span>;
  if (cell.plan) {
    return (
      <span style={{ fontWeight: 600 }}>
        {cell.plan.name}
        {cell.plan.extras.length > 0 && <span className="kt__sub"> + {cell.plan.extras.map((x) => x.item).join(', ')}</span>}
      </span>
    );
  }
  return <span className="kt__open">Open</span>;
}

// ── Plan ─────────────────────────────────────────────────────────────────────

function Plan({ k, setSheet, onWeek, act }: { k: KitchenState; act: Act; setSheet: (s: SheetState) => void; onWeek: (monday: string) => void }) {
  const w = k.week;
  const slotView = (date: string, slot: PlanSlot, cell: Cell) => {
    const past = date < k.today;
    if (cell.eaten.length) {
      const e = cell.eaten;
      const note = e.find((x) => x.note)?.note;
      return (
        <button className="kt__slot kt__slot--done" onClick={() => setSheet({ kind: 'slot', date, slot, cell })}>
          <span>{e.map((x) => x.name).join(', ')}</span>
          <small>Eaten{note ? ` · ${note}` : ''}</small>
        </button>
      );
    }
    if (cell.plan && cell.plan.status === 'planned') {
      const now = date === k.today && slot === k.next.slot && k.next.date === k.today;
      return (
        <button className={`kt__slot ${now ? 'kt__slot--now' : ''}`} onClick={() => setSheet({ kind: 'slot', date, slot, cell })}>
          <span>{cell.plan.name}</span>
          <small>{cell.plan.extras.length ? `+ ${cell.plan.extras.map((x) => x.item).join(', ')}` : 'Ingredients set aside'}</small>
        </button>
      );
    }
    if (past) {
      return (
        <button className="kt__slot kt__slot--empty kt__slot--past" onClick={() => setSheet({ kind: 'slot', date, slot, cell })}>
          + Log
        </button>
      );
    }
    return (
      <button className="kt__slot kt__slot--empty" onClick={() => setSheet({ kind: 'slot', date, slot, cell })}>
        + Add
      </button>
    );
  };

  return (
    <div className="kt__body kt__body--tight">
      {k.carry_over.length > 0 && (
        <section className="kt__card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h3 className="kt__h3">Carry over?</h3>
          <p className="kt__muted">These didn't get eaten and their ingredients went back. Give one a day, or let it go.</p>
          {k.carry_over.map((m) => (
            <div className="kt__row" key={m.plan_id}>
              <span>
                {m.name}
                {m.from ? <span className="kt__muted"> · from {m.from}</span> : null}
              </span>
              <span className="kt__btns" style={{ flex: 'none' }}>
                <button className="kt__btn2" onClick={() => setSheet({ kind: 'give-day', meal: m, lapsed: true })}>
                  Give it a day
                </button>
                <button className="kt__btn2" onClick={() => act('plan', { action: 'let_go', plan_id: m.plan_id }, `Let ${m.name} go.`)}>
                  Let it go
                </button>
              </span>
            </div>
          ))}
        </section>
      )}

      <div className="kt__weeknav">
        <button className="kt__iconbtn" aria-label="Previous week" onClick={() => onWeek(addDays(w.monday, -7))}>
          <i className="ti ti-chevron-left" aria-hidden="true" />
        </button>
        <h2 className="kt__weektitle">{w.label}</h2>
        <button className="kt__iconbtn" aria-label="Next week" onClick={() => onWeek(addDays(w.monday, 7))}>
          <i className="ti ti-chevron-right" aria-hidden="true" />
        </button>
      </div>
      <div className="kt__day">
        <span />
        <span className="kt__cap" style={{ fontSize: 10 }}>
          Lunch
        </span>
        <span className="kt__cap" style={{ fontSize: 10 }}>
          Dinner
        </span>
      </div>
      {w.days.map((d) => (
        <div className="kt__day" key={d.date}>
          <div className={`kt__dl ${d.date === k.today ? 'kt__dl--today' : ''}`}>
            <b>{d.day}</b>
            <span>{d.date === k.today ? 'Today' : d.dom}</span>
          </div>
          {slotView(d.date, 'lunch', d.lunch)}
          {slotView(d.date, 'dinner', d.dinner)}
        </div>
      ))}

      <section className="kt__tray">
        <div className="kt__rowb">
          <h3 className="kt__h3">Still to eat this week</h3>
          {k.still_to_eat.length > 0 && <span className="kt__muted">Tap to give it a day</span>}
        </div>
        {k.still_to_eat.length ? (
          <div className="kt__chips">
            {k.still_to_eat.map((m) => (
              <button key={m.plan_id} className="kt__chip" onClick={() => setSheet({ kind: 'give-day', meal: m, lapsed: false })}>
                {m.name}
                {m.extras.length ? ` + ${m.extras.map((x) => x.item).join(', ')}` : ''}
                {m.from ? ` · from ${m.from}` : ''}
              </button>
            ))}
          </div>
        ) : (
          <p className="kt__muted">Nothing deferred.</p>
        )}
      </section>
      <p className="kt__foot">Gaps are fine. Anything open gets suggestions on the day.</p>
    </div>
  );
}

/** Tap a plan slot: pick a recipe for an open one (or log one on a day that's gone); Had it / swap / defer / skip / clear for a planned one; undo for an eaten one. */
function SlotSheet({ k, act, s, setSheet }: { k: KitchenState; act: Act; s: { date: string; slot: PlanSlot; cell: Cell }; setSheet: (s: SheetState) => void }) {
  const close = () => setSheet(null);
  const title = `${dayLong(s.date)} ${s.slot}`;
  const plan = s.cell.plan?.status === 'planned' ? s.cell.plan : null;
  if (s.cell.eaten.length) {
    return (
      <Sheet title={title} onClose={close}>
        {s.cell.eaten.map((e) => (
          <div key={e.log_id} className="kt__row">
            <span>
              {e.name}
              {e.note ? <span className="kt__muted"> · {e.note}</span> : null}
            </span>
            <button
              className="kt__btn2 kt__btn--sm"
              onClick={async () => {
                if (await act('log/undo', { log_id: e.log_id }, `Undone. ${e.name} is back how it was.`)) close();
              }}
            >
              Undo
            </button>
          </div>
        ))}
        <p className="kt__muted">Eaten. It's in the log.</p>
      </Sheet>
    );
  }
  if (plan) {
    const isToday = s.date === k.today;
    return (
      <Sheet title={title} onClose={close}>
        <h3 className="kt__h2">{plan.name}</h3>
        <p className="kt__muted">Its ingredients{plan.extras.length ? ' and extras are' : ' are'} set aside for this.</p>
        <div className="kt__extras-box">
          {plan.extras.length > 0 ? (
            <span>With {listWords(plan.extras.map((x) => x.words))}</span>
          ) : (
            <span className="kt__muted">No extras.</span>
          )}
          <button
            className="kt__btn2 kt__btn--sm"
            onClick={() => setSheet({ kind: 'extras', planId: plan.id, name: plan.name, when: `${dayShort(s.date)} ${s.slot}`, extras: plan.extras })}
          >
            + extra
          </button>
        </div>
        {s.date <= k.today && (
          <WorkingButton
            className="kt__btn kt__btn--wide"
            onAct={async () => {
              if (plan.extras.length) setSheet({ kind: 'ate', recipe: plan.recipe_id, slot: s.slot, date: s.date });
              else if (await act('log', { slot: s.slot, date: s.date, recipe_id: plan.recipe_id, plan_id: plan.id }, `Had ${plan.name}.`)) close();
            }}
          >
            Had it
          </WorkingButton>
        )}
        <div className="kt__btns">
          <button className="kt__btn2" onClick={() => setSheet({ kind: 'swap', planId: plan.id, slot: s.slot })}>
            Swap
          </button>
          <button
            className="kt__btn2"
            onClick={async () => {
              if (await act('plan', { action: 'defer', plan_id: plan.id }, `${plan.name} is in Still to eat.`)) close();
            }}
          >
            Defer
          </button>
          <button
            className="kt__btn2"
            onClick={async () => {
              if (await act('plan', { action: 'skip', plan_id: plan.id }, 'Skipped. Ingredients released.')) close();
            }}
          >
            Skip
          </button>
        </div>
        <button
          className="kt__link"
          onClick={async () => {
            if (await act('plan', { action: 'clear', plan_id: plan.id }, 'Cleared.')) close();
          }}
        >
          Clear it — planned by mistake
        </button>
        {!isToday && <p className="kt__muted">Defer holds the ingredients until the end of Friday, then lets them go.</p>}
      </Sheet>
    );
  }
  const waiting = [...k.still_to_eat, ...k.carry_over];
  if (s.date < k.today) {
    // A day that's gone: nothing gets planned here any more, but what was
    // eaten can still be logged. Meals that slid off this day come first.
    const fromHere = (m: Waiting) => (m.from_date === s.date ? 0 : 1);
    return (
      <Sheet title={title} onClose={close}>
        <p className="kt__muted">Nothing's logged here. What did you have?</p>
        {waiting.length > 0 && (
          <div className="kt__field">
            Had one of these?
            <div className="kt__chips">
              {[...waiting]
                .sort((a, b) => fromHere(a) - fromHere(b))
                .map((m) => (
                  <button
                    key={m.plan_id}
                    className="kt__chip"
                    onClick={async () => {
                      if (await act('log', { slot: s.slot, date: s.date, recipe_id: m.recipe_id, plan_id: m.plan_id }, `Had ${m.name} on ${dayShort(s.date)}. Stock's updated.`)) close();
                    }}
                  >
                    {m.name}
                    {m.extras.length ? ` + ${m.extras.map((x) => x.item).join(', ')}` : ''}
                    {m.from ? ` · from ${m.from}` : ''}
                  </button>
                ))}
            </div>
          </div>
        )}
        <button className="kt__btn kt__btn--wide" onClick={() => setSheet({ kind: 'ate', slot: s.slot, date: s.date })}>
          Something else…
        </button>
      </Sheet>
    );
  }
  return (
    <Sheet title={title} onClose={close}>
      {waiting.length > 0 && (
        <div className="kt__field">
          Carry one over?
          <div className="kt__chips">
            {waiting.map((m) => (
              <button
                key={m.plan_id}
                className="kt__chip"
                onClick={async () => {
                  if (await act('plan', { action: 'carry_over', plan_id: m.plan_id, date: s.date, slot: s.slot }, `${m.name} is on ${dayShort(s.date)} ${s.slot}.`)) close();
                }}
              >
                {m.name}
                {m.from ? ` · from ${m.from}` : ''}
              </button>
            ))}
          </div>
        </div>
      )}
      <RecipePicker
        recipes={k.recipes}
        slot={s.slot}
        onPick={async (r) => {
          if (await act('plan', { action: 'add', date: s.date, slot: s.slot, recipe_id: r.id }, `${r.name} for ${dayShort(s.date)} ${s.slot}. Ingredients set aside.`)) close();
        }}
      />
    </Sheet>
  );
}

function GiveDaySheet({ k, act, meal, lapsed, onClose }: { k: KitchenState; act: Act; meal: Waiting; lapsed: boolean; onClose: () => void }) {
  const [date, setDate] = useState(k.today);
  const [slot, setSlot] = useState<PlanSlot>(k.next.slot);
  return (
    <Sheet title={meal.name} onClose={onClose}>
      <p className="kt__muted">
        {lapsed ? "Its ingredients went back to the pool. Give it a day and they're set aside again." : `Still to eat${meal.from ? `, from ${meal.from}` : ''}. Give it a day.`}
      </p>
      <DayPicker today={k.today} date={date} slot={slot} onChange={(d, s) => (setDate(d), setSlot(s))} />
      <button
        className="kt__btn kt__btn--wide"
        onClick={async () => {
          if (await act('plan', { action: 'carry_over', plan_id: meal.plan_id, date, slot }, `${meal.name} is on ${dayShort(date)} ${slot}.`)) onClose();
        }}
      >
        Put it on {date === k.today ? 'today' : dayShort(date)} {slot}
      </button>
      {!lapsed && (
        <WorkingButton
          className="kt__btn2"
          onAct={async () => {
            if (await act('log', { slot: k.next.slot, recipe_id: meal.recipe_id, plan_id: meal.plan_id }, `Had ${meal.name}.`)) onClose();
          }}
        >
          Had it just now
        </WorkingButton>
      )}
      <button
        className="kt__link"
        onClick={async () => {
          if (await act('plan', { action: 'let_go', plan_id: meal.plan_id }, `Let ${meal.name} go.`)) onClose();
        }}
      >
        Let it go
      </button>
    </Sheet>
  );
}

function AddToPlanSheet({ k, act, recipeId, name, onClose }: { k: KitchenState; act: Act; recipeId: string; name: string; onClose: () => void }) {
  const [date, setDate] = useState(k.today);
  const [slot, setSlot] = useState<PlanSlot>(k.next.slot);
  return (
    <Sheet title={`Plan ${name}`} onClose={onClose}>
      <DayPicker today={k.today} date={date} slot={slot} onChange={(d, s) => (setDate(d), setSlot(s))} />
      <button
        className="kt__btn kt__btn--wide"
        onClick={async () => {
          if (await act('plan', { action: 'add', date, slot, recipe_id: recipeId }, `${name} for ${dayShort(date)} ${slot}. Ingredients set aside.`)) onClose();
        }}
      >
        Add to {date === k.today ? 'today' : dayShort(date)} {slot}
      </button>
    </Sheet>
  );
}

// ── Recipes ──────────────────────────────────────────────────────────────────

type Filter = 'all' | 'can' | 'work' | 'ages' | 'removed';

function Recipes({ k, act, onOpen, onNew }: { k: KitchenState; act: Act; onOpen: (id: string) => void; onNew: () => void }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const rows = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return k.recipes
      .filter((r) => (filter === 'removed' ? r.archived : !r.archived))
      .filter((r) => !ql || r.name.toLowerCase().includes(ql))
      .filter((r) => (filter === 'can' ? r.can_make : filter === 'work' ? r.work_lunch : filter === 'ages' ? r.keep_or_go || !r.last_eaten : true))
      .sort((a, b) => Number(Boolean(b.planned)) - Number(Boolean(a.planned)) || b.times_this_month - a.times_this_month || a.name.localeCompare(b.name));
  }, [k.recipes, q, filter]);

  return (
    <>
      <div className="kt__body kt__body--tight">
        <label className="kt__search">
          <i className="ti ti-search" aria-hidden="true" />
          <input type="search" placeholder="Search recipes" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search recipes" />
        </label>
        <div className="kt__chiprow">
          {(
            [
              ['all', 'All'],
              ['can', 'Can make now'],
              ['work', 'Work lunch'],
              ['ages', 'Not had in ages'],
              ...(k.recipes.some((r) => r.archived) || filter === 'removed' ? [['removed', 'Removed']] : []),
            ] as [Filter, string][]
          ).map(([f, label]) => (
            <button key={f} className={`kt__chip ${filter === f ? 'kt__chip--on' : ''}`} onClick={() => setFilter(f)}>
              {label}
            </button>
          ))}
        </div>
        {rows.length === 0 && <div className="kt__empty">Nothing here yet.</div>}
        {rows.map((r) => (
          <div key={r.id} className={`kt__card kt__rcard ${r.keep_or_go ? 'kt__rcard--ghost' : ''}`} role="button" tabIndex={0} onClick={() => onOpen(r.id)} onKeyDown={(e) => e.key === 'Enter' && onOpen(r.id)}>
            <div className="kt__row">
              <span className="kt__rname">{r.name}</span>
              <PacePill spoons={r.spoons} minutes={r.minutes} />
            </div>
            <span className="kt__rmeta">
              {[
                r.slots.map(titleCase).join(' · '),
                r.work_lunch ? 'Work lunch' : null,
                r.planned ? `Planned ${r.planned}` : r.last_eaten ? `Last had ${r.last_words}` : 'Not had yet',
                r.times_this_month ? `${r.times_this_month}× this month` : null,
              ]
                .filter(Boolean)
                .join('  ·  ')}
            </span>
            {r.keep_or_go ? (
              <span className="kt__row">
                <span className="kt__warn">Keep it or let it go?</span>
                <span className="kt__btns" style={{ flex: 'none' }} onClick={(e) => e.stopPropagation()}>
                  <button className="kt__btn2" onClick={() => act('recipe', { id: r.id, keep: true }, `Keeping ${r.name}.`)}>
                    Keep
                  </button>
                  <button className="kt__btn2" onClick={() => act('recipe', { id: r.id, archived: true }, `${r.name} is archived.`)}>
                    Let it go
                  </button>
                </span>
              </span>
            ) : r.can_make ? (
              <span className="kt__ok">Can make now{r.planned ? ' · ingredients set aside' : ''}</span>
            ) : (
              <span className="kt__warn">Missing: {r.missing.join(', ')}</span>
            )}
          </div>
        ))}
      </div>
      <button className="kt__plus" aria-label="New recipe" onClick={onNew}>
        <i className="ti ti-plus" aria-hidden="true" />
      </button>
    </>
  );
}

function RecipePage({ id, k, act, setSheet, onBack }: { id: string; k: KitchenState; act: Act; setSheet: (s: SheetState) => void; onBack: () => void }) {
  const [r, setR] = useState<RecipeDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const view = k.recipes.find((x) => x.id === id);
  // Re-read whenever the room's state moves (a log, a plan, a stock change).
  useEffect(() => {
    let live = true;
    kitchenGet<{ recipe: RecipeDetail }>(`recipe?id=${id}`)
      .then((d) => live && setR(d.recipe))
      .catch((e) => live && setErr((e as Error).message));
    return () => {
      live = false;
    };
  }, [id, k]);

  if (!r) {
    return (
      <div className="kt__body">
        <div className="kt__back">
          <button className="kt__iconbtn" aria-label="Back" onClick={onBack}>
            <i className="ti ti-chevron-left" aria-hidden="true" />
          </button>
        </div>
        <div className="kt__empty">{err ?? view?.name ?? 'Opening…'}</div>
      </div>
    );
  }

  return (
    <>
      <div className="kt__body" style={{ paddingBottom: 100 }}>
        <div className="kt__back">
          <button className="kt__iconbtn" aria-label="Back" onClick={onBack}>
            <i className="ti ti-chevron-left" aria-hidden="true" />
          </button>
          <button className="kt__link" style={{ textDecoration: 'none', fontSize: 15 }} onClick={() => setSheet({ kind: 'recipe-form', recipe: r })}>
            Edit
          </button>
        </div>
        <h1 className="kt__title" style={{ fontSize: 34 }}>
          {r.name}
        </h1>
        <div className="kt__chips">
          <PacePill spoons={r.spoons} minutes={r.minutes} />
          {(['breakfast', 'lunch', 'dinner'] as const)
            .filter((s) => r.slots.includes(s))
            .map((s) => (
              <span key={s} className="kt__pill kt__pill--plain">
                {titleCase(s)}
              </span>
            ))}
          <span className={`kt__pill ${r.work_lunch ? 'kt__pill--plain' : 'kt__pill--struck'}`}>Work lunch</span>
        </div>
        <div className="kt__stats">
          <div className="kt__card kt__stat">
            <span className="kt__cap">Last had</span>
            <b>{r.last_eaten ? titleCase(r.last_words) : 'Not yet'}</b>
          </div>
          <div className="kt__card kt__stat">
            <span className="kt__cap">This month</span>
            <b>
              {r.times_this_month} {r.times_this_month === 1 ? 'time' : 'times'}
            </b>
          </div>
        </div>
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h3 className="kt__h3">Uses</h3>
          <div className="kt__card kt__uses">
            {r.ingredients.length === 0 && <p className="kt__muted" style={{ padding: '10px 0' }}>No ingredients yet.</p>}
            {r.ingredients.map((i) => (
              <div className="kt__use" key={i.item_id}>
                <span className="kt__use-name">{i.name}</span>
                <span className="kt__amt">
                  {i.is_sprinkle ? 'a sprinkle' : i.tracking === 'state' ? 'some' : amountWords({ ...i, quantity: i.amount, state: null })}
                </span>
                <span className={`kt__left ${i.level === 'in' ? 'kt__ok' : 'kt__warn'}`}>
                  {i.tracking === 'state'
                    ? titleCase(i.state ?? 'out')
                    : `${qtyWords(i.available ?? 0)} left${i.level === 'low' ? ' · low' : ''}`}
                  {i.is_basic ? ' · basic' : ''}
                </span>
              </div>
            ))}
          </div>
        </section>
        {r.steps && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h3 className="kt__h3">Steps</h3>
            <div className="kt__steps">
              <Markdown remarkPlugins={MD_PLUGINS}>{r.steps}</Markdown>
            </div>
          </section>
        )}
        {r.notes && <p className="kt__muted">{r.notes}</p>}
        {r.recent.length > 0 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h3 className="kt__h3">Last few times</h3>
            <p className="kt__muted">{r.recent.map((x) => `${x.label.replace(/^(\w+)/, '$1')} ${Number(x.eaten_on.slice(8))}`.replace(/^(\w+) (\w+) (\d+)$/, '$1 $3 $2')).join(' · ')}</p>
          </section>
        )}
        {r.archived ? (
          <button className="kt__btn2" onClick={() => act('recipe', { id: r.id, archived: false }, `${r.name} is back in the library.`)}>
            Bring it back
          </button>
        ) : (
          <button className="kt__btn2" onClick={() => act('recipe', { id: r.id, archived: true }, `${r.name} is removed. Recipes › Removed brings it back.`)}>
            Remove recipe
          </button>
        )}
      </div>
      <div className="kt__bar-actions">
        <button className="kt__btn2" onClick={() => setSheet({ kind: 'add-to-plan', recipeId: r.id, name: r.name })}>
          Add to plan
        </button>
        <button className="kt__btn" onClick={() => setSheet({ kind: 'ate', recipe: r.id })}>
          Had it
        </button>
      </div>
    </>
  );
}

// ── Pantry ───────────────────────────────────────────────────────────────────

type PantryFilter = 'all' | 'low' | 'out' | 'staples' | 'basics' | 'uncounted' | 'removed';
type PantrySort = 'az' | 'least' | 'most' | 'kind';
const PANTRY_SORTS: { id: PantrySort; label: string }[] = [
  { id: 'az', label: 'A–Z' },
  { id: 'least', label: 'Least first' },
  { id: 'most', label: 'Most first' },
  { id: 'kind', label: 'By kind' },
];
const PANTRY_VIEW_KEY = 'vale.kitchen.pantry-view';

// The chosen filter and sort are this device's convenience, never a row.
function readPantryView(): { filter: PantryFilter; sort: PantrySort } {
  try {
    const v = JSON.parse(localStorage.getItem(PANTRY_VIEW_KEY) ?? '{}') as { filter?: PantryFilter; sort?: PantrySort };
    return { filter: v.filter && v.filter !== 'removed' ? v.filter : 'all', sort: v.sort ?? 'az' };
  } catch {
    return { filter: 'all', sort: 'az' };
  }
}

const LEVEL_RANK: Record<string, number> = { out: 0, low: 1, in: 2 };
/** Emptiest first (out, low, in, then the smaller number), or fullest first; not counted yet always last. */
function stockOrder(a: ItemView, b: ItemView, fullest: boolean): number {
  if (a.stock_set !== b.stock_set) return a.stock_set ? -1 : 1;
  const dir = fullest ? -1 : 1;
  const r = LEVEL_RANK[a.level] - LEVEL_RANK[b.level];
  if (r) return r * dir;
  return ((a.tracking === 'state' ? 0 : (a.quantity ?? 0)) - (b.tracking === 'state' ? 0 : (b.quantity ?? 0))) * dir;
}

function Pantry({ k, act, setSheet }: { k: KitchenState; act: Act; setSheet: (s: SheetState) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [view, setView] = useState(readPantryView);
  const choose = (next: Partial<typeof view>) => {
    const v = { ...view, ...next };
    setView(v);
    try {
      localStorage.setItem(PANTRY_VIEW_KEY, JSON.stringify(v));
    } catch {
      /* a private window: it just won't be remembered */
    }
  };
  const short = new Set(k.list.filter((l) => l.item_id).map((l) => l.item_id));
  const isLow = (i: ItemView) => short.has(i.id) || (i.stock_set && (i.is_staple || i.is_basic) && i.level !== 'in');
  const ql = q.trim().toLowerCase();
  const matches = (name: string) => !ql || name.toLowerCase().includes(ql);

  const FILTERS: { id: PantryFilter; label: string; keep: (i: ItemView) => boolean; show: boolean }[] = [
    { id: 'all', label: 'All', keep: () => true, show: true },
    { id: 'low', label: 'Running low', keep: isLow, show: true },
    { id: 'out', label: 'Out', keep: (i) => i.stock_set && i.level === 'out', show: true },
    { id: 'staples', label: 'Staples', keep: (i) => i.is_staple, show: true },
    { id: 'basics', label: 'Basics', keep: (i) => i.is_basic, show: true },
    { id: 'uncounted', label: 'Not counted', keep: (i) => !i.stock_set, show: k.items.some((i) => !i.stock_set) || view.filter === 'uncounted' },
    { id: 'removed', label: 'Removed', keep: () => false, show: k.archived.length > 0 || view.filter === 'removed' },
  ];
  const filter = FILTERS.find((f) => f.id === view.filter) ?? FILTERS[0];

  const cmp =
    view.sort === 'least'
      ? (a: ItemView, b: ItemView) => stockOrder(a, b, false) || a.name.localeCompare(b.name)
      : view.sort === 'most'
        ? (a: ItemView, b: ItemView) => stockOrder(a, b, true) || a.name.localeCompare(b.name)
        : (a: ItemView, b: ItemView) => a.name.localeCompare(b.name);
  const items = k.items.filter((i) => matches(i.name) && filter.keep(i)).sort(cmp);

  const sections: { title: string; low?: boolean; rows: ItemView[] }[] =
    view.sort === 'kind'
      ? (['servings', 'count', 'state'] as const)
          .map((t) => ({ title: TRACKING_WORDS[t], rows: items.filter((i) => i.tracking === t) }))
          .filter((s) => s.rows.length)
      : view.filter === 'all'
        ? [
            { title: 'Running low', low: true, rows: items.filter(isLow) },
            { title: 'Everything', rows: items.filter((i) => !isLow(i)) },
          ].filter((s) => s.rows.length || s.title === 'Everything')
        : [{ title: filter.label, low: filter.id === 'low' || filter.id === 'out', rows: items }];

  const row = (i: ItemView) => {
    const sub = [
      i.tracking === 'state' ? 'In / low / out' : titleCase(i.tracking),
      i.is_basic ? 'basic' : null,
      i.reorder_at !== null ? `reorder at ${qtyWords(i.reorder_at)}` : null,
      ...i.earmark_uses.map((u) => `${qtyWords(u.amount)} for ${u.when}`),
      i.products.length > 1 ? `pooled across ${i.products.length} packs` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const isOpen = open === i.id;
    const q = i.quantity ?? 0;
    const full = Math.max(q, (i.reorder_at ?? 0) * 2, 4);
    return (
      <div key={i.id}>
        <button className={`kt__it ${isOpen ? 'kt__it--open' : ''}`} onClick={() => setOpen(isOpen ? null : i.id)} aria-expanded={isOpen}>
          <span className="kt__nm">
            {i.name}
            <span className="kt__sub">{sub}</span>
          </span>
          {!i.stock_set ? (
            <span className="kt__st kt__st--unset">Not counted</span>
          ) : i.tracking === 'state' ? (
            <span className={`kt__st kt__st--${i.level}`}>{titleCase(i.level)}</span>
          ) : i.tracking === 'count' ? (
            <>
              <span className="kt__num">{amountWords(i)}</span>
              {i.level !== 'in' && <span className={`kt__st kt__st--${i.level}`}>{titleCase(i.level)}</span>}
            </>
          ) : (
            <>
              <span className={`kt__bar ${i.level !== 'in' ? 'kt__bar--low' : ''}`}>
                <i style={{ width: `${Math.min(100, (q / full) * 100)}%` }} />
              </span>
              <span className="kt__num">{qtyWords(q)} left</span>
            </>
          )}
        </button>
        {isOpen && <PantryExpand key={`${i.id}:${i.tracking}`} i={i} act={act} onPack={() => setSheet({ kind: 'product', itemId: i.id })} />}
      </div>
    );
  };

  const removed = k.archived.filter((a) => matches(a.name)).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="kt__body kt__body--tight">
      <div className="kt__pantry-top">
        <label className="kt__search">
          <i className="ti ti-search" aria-hidden="true" />
          <input type="search" placeholder="Search pantry" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search pantry" />
        </label>
        <button className="kt__btn2 kt__btn--sm" onClick={() => setSheet({ kind: 'product', itemId: null })} aria-label="New item or pack">
          + Add
        </button>
      </div>
      <div className="kt__pantry-tools">
        <div className="kt__chiprow">
          {FILTERS.filter((f) => f.show).map((f) => (
            <button key={f.id} className={`kt__chip kt__chip--sm ${view.filter === f.id ? 'kt__chip--on' : ''}`} onClick={() => choose({ filter: f.id })}>
              {f.label}
            </button>
          ))}
        </div>
        {view.filter !== 'removed' && (
          <label className="kt__sort">
            <i className="ti ti-arrows-sort" aria-hidden="true" />
            <select value={view.sort} onChange={(e) => choose({ sort: e.target.value as PantrySort })} aria-label="Sort pantry">
              {PANTRY_SORTS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {view.filter === 'removed' ? (
        <>
          <h2 className="kt__sec">Taken out of the pantry</h2>
          <div className="kt__list">
            {removed.length ? (
              removed.map((a) => (
                <div key={a.id} className="kt__it kt__it--static">
                  <span className="kt__nm">
                    {a.name}
                    <span className="kt__sub">{TRACKING_WORDS[a.tracking]}</span>
                  </span>
                  <button className="kt__btn2 kt__btn--sm" onClick={() => act('stock', { item_id: a.id, archived: false }, `${a.name} is back in the pantry.`)}>
                    Put back
                  </button>
                </div>
              ))
            ) : (
              <div className="kt__empty">Nothing matches.</div>
            )}
          </div>
        </>
      ) : (
        sections.map((s) => (
          <Fragment key={s.title}>
            <h2 className={`kt__sec ${s.low ? 'kt__sec--low' : ''}`}>{s.title}</h2>
            <div className="kt__list">{s.rows.length ? s.rows.map(row) : <div className="kt__empty">Nothing matches.</div>}</div>
          </Fragment>
        ))
      )}
    </div>
  );
}

function PantryExpand({ i, act, onPack }: { i: ItemView; act: Act; onPack: () => void }) {
  // The Set box shows what's in stock until she types in it, and goes back to
  // showing stock after any change — so it follows the +1 / −1 taps. It used
  // to keep the number from when the row opened, so Set could undo those
  // taps; and an empty box set the stock to 0 (Number('') is 0).
  const [typed, setTyped] = useState<string | null>(null);
  const set = typed ?? String(i.quantity ?? 0);
  const setAmount = set.trim() === '' ? NaN : Number(set);
  const canSet = Number.isFinite(setAmount) && setAmount >= 0;
  const nudge = (delta: number) => {
    setTyped(null);
    void act('stock', { item_id: i.id, delta });
  };
  const [reorder, setReorder] = useState(i.reorder_at === null ? '' : String(i.reorder_at));
  const [name, setName] = useState(i.name);
  // Switching how it's counted: the kind she's tapped, and what's in under it.
  const [to, setTo] = useState<Tracking | null>(null);
  const [toQty, setToQty] = useState('');
  const [toState, setToState] = useState<Level | null>(null);
  const toggle = (key: 'is_staple' | 'is_basic' | 'auto_list', label: string) => (
    <button className={`kt__chip ${i[key] ? 'kt__chip--on' : ''}`} onClick={() => act('stock', { item_id: i.id, [key]: !i[key] }, 'Saved.')}>
      {label}
    </button>
  );
  const retrack = () => {
    if (!to) return;
    const body: Record<string, unknown> = { item_id: i.id, tracking: to };
    if (to === 'state' && toState) body.state = toState;
    if (to !== 'state' && toQty.trim() !== '') body.quantity = Number(toQty);
    act('stock', body, `${i.name} is counted as ${TRACKING_WORDS[to].toLowerCase()} now.`);
  };
  const rename = () => {
    const n = name.trim();
    if (!n || n === i.name) return;
    act('stock', { item_id: i.id, item_name: n }, `${i.name} is ${n} now.`);
  };
  const remove = () => {
    if (!window.confirm(`Take ${i.name} out of the pantry? It comes off the list too. You can put it back from Removed.`)) return;
    act('stock', { item_id: i.id, archived: true }, `${i.name} is out of the pantry.`);
  };
  return (
    <div className="kt__expand">
      {i.products.length > 0 && (
        <div className="kt__packs">
          {i.products.map((p) => (
            <span key={p.id}>
              <span>
                {p.name} · {amountWords({ ...i, quantity: p.servings_per_pack, state: null }, p.servings_per_pack)} each
              </span>
              {p.receipt_aliases.length > 0 && <span className="kt__sub">{p.receipt_aliases.join(', ')}</span>}
            </span>
          ))}
        </div>
      )}
      {!i.stock_set && <span>Not counted yet, so it stays off the list. Set what's in and it joins in.</span>}
      {i.earmarked > 0 && i.available !== null && (
        <span>
          {qtyWords(i.available)} free, {qtyWords(i.earmarked)} set aside for {i.earmark_uses.map((u) => u.when).join(', ')}.
        </span>
      )}
      {i.tracking === 'state' ? (
        <div className="kt__chips">
          {(['in', 'low', 'out'] as const).map((s) => (
            <button
              key={s}
              className={`kt__chip ${i.stock_set && i.state === s ? 'kt__chip--on' : ''}`}
              onClick={() => act('stock', { item_id: i.id, state: s }, `${i.name}: ${s}.`)}
            >
              {titleCase(s)}
            </button>
          ))}
        </div>
      ) : (
        <div className="kt__adjust">
          <button className="kt__btn2" aria-label="One less" onClick={() => nudge(-1)}>
            −1
          </button>
          <button className="kt__btn2" aria-label="Half less" onClick={() => nudge(-0.5)}>
            −½
          </button>
          <button className="kt__btn2" aria-label="Half more" onClick={() => nudge(0.5)}>
            +½
          </button>
          <button className="kt__btn2" aria-label="One more" onClick={() => nudge(1)}>
            +1
          </button>
          <input type="number" min="0" step="0.5" value={set} onChange={(e) => setTyped(e.target.value)} aria-label="Set to" />
          <button
            className="kt__btn2"
            disabled={!canSet}
            title={canSet ? undefined : 'Type an amount first'}
            onClick={async () => {
              if (await act('stock', { item_id: i.id, set: setAmount, reason: 'correction' }, `${i.name} set to ${qtyWords(setAmount)}.`)) setTyped(null);
            }}
          >
            Set
          </button>
        </div>
      )}
      <div className="kt__toggles">
        {toggle('is_staple', 'Staple')}
        {toggle('is_basic', 'Basic (never blocks)')}
        <button className={`kt__chip ${!i.auto_list ? 'kt__chip--on' : ''}`} onClick={() => act('stock', { item_id: i.id, auto_list: !i.auto_list }, 'Saved.')}>
          Never auto-list
        </button>
      </div>
      {i.tracking !== 'state' && (
        <div className="kt__adjust">
          <span>Reorder at</span>
          <input type="number" min="0" step="0.5" value={reorder} onChange={(e) => setReorder(e.target.value)} aria-label="Reorder at" />
          <button className="kt__btn2" onClick={() => act('stock', { item_id: i.id, reorder_at: reorder === '' ? null : Number(reorder) }, 'Saved.')}>
            Save
          </button>
        </div>
      )}
      <div className="kt__adjust">
        <span>Name</span>
        <input
          className="kt__rename"
          type="text"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && rename()}
          aria-label="Name"
        />
        <button className="kt__btn2" disabled={!name.trim() || name.trim() === i.name} onClick={rename}>
          Rename
        </button>
      </div>
      <div className="kt__field">
        Counted as
        <div className="kt__chips">
          {(['servings', 'count', 'state'] as const).map((t) => (
            <button
              key={t}
              className={`kt__chip kt__chip--sm ${(to ?? i.tracking) === t ? 'kt__chip--on' : ''}`}
              onClick={() => setTo(t === i.tracking ? null : t)}
            >
              {TRACKING_WORDS[t]}
            </button>
          ))}
        </div>
      </div>
      {to && (
        <div className="kt__retrack">
          {to === 'state' ? (
            <>
              <span>What's in now?{i.tracking !== 'state' && ' Leave it and the number decides.'}</span>
              <div className="kt__chips">
                {(['in', 'low', 'out'] as const).map((s) => (
                  <button key={s} className={`kt__chip kt__chip--sm ${toState === s ? 'kt__chip--on' : ''}`} onClick={() => setToState(toState === s ? null : s)}>
                    {titleCase(s)}
                  </button>
                ))}
              </div>
              {i.tracking !== 'state' && <span className="kt__sub">Recipes stop asking for a set amount of it.</span>}
            </>
          ) : i.tracking === 'state' ? (
            <label className="kt__adjust">
              <span>How many {to === 'servings' ? 'servings' : ''} now?</span>
              <input type="number" min="0" step="0.5" value={toQty} onChange={(e) => setToQty(e.target.value)} aria-label="How many now" />
            </label>
          ) : (
            <span>Keeps the number ({qtyWords(i.quantity ?? 0)}).</span>
          )}
          <div className="kt__btns">
            <button className="kt__btn2" onClick={() => setTo(null)}>
              Cancel
            </button>
            <button className="kt__btn" onClick={retrack}>
              Change
            </button>
          </div>
        </div>
      )}
      <div className="kt__expand-links">
        {i.tracking !== 'state' && (
          <button className="kt__link" onClick={onPack}>
            + Add a pack size
          </button>
        )}
        <button className="kt__link kt__link--quiet" onClick={remove}>
          Take out of the pantry
        </button>
      </div>
    </div>
  );
}

// ── Shopping ─────────────────────────────────────────────────────────────────

function Shopping({ k, active, onToast }: { k: KitchenState; active: boolean; onToast: (text: string, bad: boolean) => void }) {
  const companion = useIdentity().companion_name;
  const [list, setList] = useState<ListState | null>(null);
  const [text, setText] = useState('');
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const seq = useReadSequence();
  const load = useCallback(async () => {
    const s = seq.begin();
    try {
      const d = await kitchenGet<ListState>('list');
      if (seq.isCurrent(s)) setList(d);
      return true;
    } catch (e) {
      if (seq.isCurrent(s)) setList((cur) => cur ?? { rows: k.list, ha_only: [], ha_ok: false, ha_error: (e as Error).message });
      return false;
    }
  }, [seq, k.list]);
  useVisiblePoll(load, 30_000, active);
  useEffect(() => {
    if (active) void load();
  }, [active, k, load]);

  const rows = list?.rows ?? k.list;
  const add = async () => {
    const label = text.trim();
    if (!label) return;
    setText('');
    try {
      const r = await kitchenPost('list/add', { label });
      const res = r.result as { already?: { label: string } | null; ha_ok: boolean; ha_error: string | null };
      if (res.already) onToast(`${res.already.label} is already on the list. For more than one, add it with the number, like “2 ${res.already.label.toLowerCase()}”.`, false);
      else if (!res.ha_ok) onToast(`Added here, but Home Assistant didn't take it: ${res.ha_error}`, true);
      await load();
    } catch (e) {
      onToast((e as Error).message, true);
    }
  };
  const tick = async (key: string, body: Record<string, unknown>) => {
    setTicked((t) => new Set(t).add(key));
    try {
      const r = await kitchenPost('list/tick', body);
      const res = r.result as { ha_ok: boolean; ha_error: string | null };
      if (!res.ha_ok) onToast(`Ticked here, but Home Assistant didn't: ${res.ha_error}`, true);
      await load();
    } catch (e) {
      onToast((e as Error).message, true);
    }
    setTicked((t) => {
      const n = new Set(t);
      n.delete(key);
      return n;
    });
  };

  const group = (title: string, cls: string, items: { key: string; label: string; sub: string; body: Record<string, unknown> }[]) =>
    items.length > 0 && (
      <>
        <h2 className={`kt__sec ${cls}`}>{title}</h2>
        <div className="kt__list">
          {items.map((x) => (
            <div className="kt__shop" key={x.key}>
              <button
                className={`kt__check ${ticked.has(x.key) ? 'kt__check--on' : ''}`}
                aria-label={`Tick ${x.label}`}
                onClick={() => tick(x.key, x.body)}
              >
                {ticked.has(x.key) && <i className="ti ti-check" aria-hidden="true" />}
              </button>
              <span className="kt__nm" style={{ fontSize: 16 }}>
                {x.label}
                {x.sub && <span className="kt__sub" style={{ fontSize: 13 }}>{x.sub}</span>}
              </span>
            </div>
          ))}
        </div>
      </>
    );

  const added = (iso: string) => `Added ${dayLong(dayOf(iso))}`;

  return (
    <div className="kt__body kt__body--tight">
      <div className={`kt__live ${haFailed(list) ? 'kt__live--bad' : ''}`}>
        <i className={`ti ${haFailed(list) ? 'ti-alert-triangle' : listAlone(list) ? 'ti-list-check' : 'ti-refresh'}`} aria-hidden="true" />
        {haFailed(list)
          ? `Not reaching Home Assistant: ${list!.ha_error}`
          : listAlone(list)
            ? "The Kitchen's own list."
            : 'Live. Same list as Home Assistant.'}
      </div>
      <form
        className="kt__add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add something" aria-label="Add something" />
        <button type="submit" aria-label="Add">
          <i className="ti ti-plus" aria-hidden="true" />
        </button>
      </form>
      {group(
        'For the plan',
        'kt__sec--plan',
        rows.filter((r) => r.reason === 'plan').map((r) => ({ key: r.id, label: r.label, sub: r.detail, body: { id: r.id } })),
      )}
      {group(
        'Staples running low',
        'kt__sec--low',
        rows.filter((r) => r.reason === 'staple').map((r) => ({ key: r.id, label: r.label, sub: r.detail, body: { id: r.id } })),
      )}
      {group('Added by hand', '', [
        ...rows.filter((r) => r.reason === 'hand').map((r) => ({ key: r.id, label: r.label, sub: added(r.created_at), body: { id: r.id } })),
        ...(list?.ha_only ?? []).map((l) => ({ key: `ha:${l}`, label: l, sub: 'In Home Assistant', body: { label: l } })),
      ])}
      {rows.length === 0 && !(list?.ha_only.length) && <div className="kt__empty">Nothing on the list. Everything's in.</div>}
      <div className="kt__card kt__receipt" style={{ marginTop: 12 }}>
        <b style={{ display: 'block', marginBottom: 4 }}>Back from the shop?</b>
        <span className="kt__muted" style={{ fontSize: 14 }}>
          Send {companion} a photo of the receipt and the Pantry updates itself.
        </span>
      </div>
    </div>
  );
}

/**
 * A button for an action that takes a moment (it writes, then the Kitchen
 * re-reads). While it works it is greyed out and says so, and a second tap
 * does nothing — Had it used to stay live, so two taps logged the meal twice
 * (audit 3.12, 10 Nov 2026). The lock is a ref as well as state because two
 * taps can land before React has re-rendered the disabled button.
 */
function WorkingButton({ className, onAct, children }: { className: string; onAct: () => unknown; children: ReactNode }) {
  const [working, setWorking] = useState(false);
  const lock = useRef(false);
  return (
    <button
      className={className}
      disabled={working}
      aria-busy={working}
      onClick={async () => {
        if (lock.current) return;
        lock.current = true;
        setWorking(true);
        try {
          await onAct();
        } finally {
          lock.current = false;
          setWorking(false);
        }
      }}
    >
      {working ? 'Working…' : children}
    </button>
  );
}
