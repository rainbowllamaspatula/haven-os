/**
 * The Dressing Room — stage 1, the catalogue (4 Nov 2026). Everything Elle
 * owns, each piece photographed once with the background removed on her
 * phone, plus a declutter: every piece has a fate (keep, maybe,
 * donate, bin), and "Moving with me" shows only what's coming on the move.
 *
 * Built from the wardrobe template: her photo pipeline, vocab shape and
 * sorts, ported (image.ts, vocab.ts, data.ts). The plumbing is ours: one read
 * of GET /api/wardrobe/state, writes through /api/wardrobe/item, photos from
 * the private bucket through /api/wardrobe/file.
 *
 * Its own lane: frontend/src/wardrobe/ beside backend/src/wardrobe/. Elle
 * sees "The Dressing Room"; the code says wardrobe.
 *
 * Stage 3 (5 Nov 2026) adds the Outfits tab: the template's canvas, the outfit
 * pictures, and "In outfits" on a piece (Outfits.tsx). Stage 4 (7 Nov) adds
 * Trips — packing lists (Trips.tsx) — and the tabs take short labels:
 * Everything · Moving · Outfits · Trips (Elle's call; Moving goes after the move).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useVisiblePoll } from '../hooks';
import {
  SORTS,
  deleteItem,
  fileUrl,
  loadState,
  markWorn,
  outfitsWith,
  shownKey,
  sortItems,
  titleLine,
  updateItem,
  wornWords,
  type Fate,
  type Item,
  type Outfit,
  type Sort,
  type Trip,
  type Basic,
  sortTrips,
} from './data';
import { BasicsCard, BasicsSheet } from './Basics';
import { TripForm, TripTile, TripView } from './Trips';
import { OutfitEditor, OutfitTile, OutfitView } from './Outfits';
import { PieceForm } from './PieceForm';
import { Sheet } from './Sheet';
import {
  BANDS,
  COLOURS,
  FATES,
  FEEL_DEFAULTS,
  OCCASIONS,
  WEAR,
  categoryIcon,
  categories,
  setCategories,
  feelLabel,
  label,
  type Category,
  type Opt,
} from './vocab';
import './dressing.css';
import { useIdentity } from '../identity';
import { MOVING_TAB, WARDROBE_WORDS } from '../this-house';

type View = 'all' | 'moving' | 'outfits' | 'trips';
type FilterKey = 'category' | 'colours' | 'bands' | 'occasions' | 'feel' | 'fate' | 'wear' | 'photo';
type Filters = Record<FilterKey, string[]> & { archived: boolean };
const NO_FILTERS: Filters = { category: [], colours: [], bands: [], occasions: [], feel: [], fate: [], wear: [], photo: [], archived: false };

type SheetState =
  | { kind: 'piece'; id: string }
  | { kind: 'form'; id: string | null }
  | { kind: 'filters' }
  | { kind: 'outfit'; id: string }
  | { kind: 'outfitForm'; id: string | null }
  | { kind: 'trip'; id: string }
  | { kind: 'tripForm'; id: string | null }
  | { kind: 'basics' }
  | null;

// Per-device conveniences only (view, sort, density): wrapped, never load-bearing.
const PREFS_KEY = 'vale.dressing.prefs';
const POLL_MS = 120_000;
function readPrefs(): { view?: View; sort?: Sort; dense?: boolean } {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}
function writePrefs(p: { view: View; sort: Sort; dense: boolean }) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* private window: fine */
  }
}

/** Does a piece pass every filter? Within a key it's any-of; across keys, all. */
function passes(i: Item, f: Filters, q: string): boolean {
  if (i.archived && !f.archived) return false;
  const any = (want: string[], have: string[]) => want.length === 0 || want.some((w) => have.includes(w));
  if (!any(f.category, [i.category])) return false;
  if (!any(f.colours, i.colours)) return false;
  if (!any(f.bands, i.bands)) return false;
  if (!any(f.occasions, i.occasions)) return false;
  if (!any(f.feel, i.feel)) return false;
  if (!any(f.fate, [i.fate])) return false;
  if (!any(f.wear, i.wear ? [i.wear] : [])) return false;
  if (!any(f.photo, [i.photo_key ? 'yes' : 'no'])) return false;
  if (q) {
    const hay = `${i.name} ${i.brand ?? ''} ${i.notes ?? ''}`.toLowerCase();
    if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

function Tile({ item, onOpen }: { item: Item; onOpen: () => void }) {
  return (
    <button className={`dr__tile ${item.archived ? 'dr__tile--archived' : ''}`} onClick={onOpen}>
      <span className="dr__tile-img">
        {item.thumb_key ? (
          <img src={fileUrl(item.thumb_key)} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="dr__ph">
            <i className={`ti ${categoryIcon(item.category)}`} aria-hidden="true" />
            <span>{item.name}</span>
          </span>
        )}
        {item.fate !== 'keep' && <span className={`dr__fate dr__fate--${item.fate}`}>{label(FATES, item.fate)}</span>}
      </span>
      <span className="dr__tile-name">{item.name}</span>
    </button>
  );
}

function PieceView({
  item,
  today,
  inOutfits,
  onOpenOutfit,
  onEdit,
  onChanged,
  onDeleted,
}: {
  item: Item;
  today: string;
  inOutfits: Outfit[];
  onOpenOutfit: (id: string) => void;
  onEdit: () => void;
  onChanged: (i: Item) => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // A mis-tap on Wore this: what last_worn was before, while this view is open.
  const [undoWorn, setUndoWorn] = useState<{ prev: string | null } | null>(null);
  const shown = shownKey(item);

  async function act(run: () => Promise<Item | null>) {
    setBusy(true);
    setError(null);
    try {
      const next = await run();
      if (next) onChanged(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const facts: [string, string][] = [
    ['Category', label(categories(), item.category)],
    ['Colours', item.colours.map((c) => label(COLOURS, c)).join(', ')],
    ['Temperature', item.bands.map((b) => label(BANDS, b)).join(', ')],
    ['Feel', item.feel.map(feelLabel).join(', ')],
    ['Occasions', item.occasions.map((o) => label(OCCASIONS, o)).join(', ')],
    ['How often', label(WEAR, item.wear)],
    ['Brand', item.brand ?? ''],
    ['Size', item.size ?? ''],
    ['Material', item.material ?? ''],
  ];
  const worn = wornWords(item.last_worn, today);

  return (
    <div className="dr__piece">
      <div className={`dr__hero ${shown.cutout ? 'dr__hero--cutout' : ''}`}>
        {shown.key ? (
          <img src={fileUrl(shown.key)} alt={item.name} />
        ) : (
          <button className="dr__ph dr__ph--big" onClick={onEdit}>
            <i className={`ti ${categoryIcon(item.category)}`} aria-hidden="true" />
            <span>
              <i className="ti ti-camera" aria-hidden="true" /> Add photo
            </span>
          </button>
        )}
      </div>

      {item.palette && item.palette.length > 0 && (
        <div className="dr__palette" aria-label="Colours read from the photo">
          {item.palette.map((s) => (
            <span key={s.hex} className="dr__palette-sw" style={{ background: s.hex, flexGrow: Math.max(s.share, 0.05) }} title={s.hex} />
          ))}
        </div>
      )}

      <div className="dr__row">
        <button
          className="dr__btn"
          disabled={busy || item.last_worn === today}
          onClick={() => {
            const prev = item.last_worn;
            act(async () => {
              const next = await markWorn(item.id);
              setUndoWorn({ prev });
              return next;
            });
          }}
        >
          <i className="ti ti-check" aria-hidden="true" /> Wore this
        </button>
        {worn && <span className="dr__muted">{worn}</span>}
        {undoWorn && item.last_worn === today && (
          <button
            className="dr__link"
            disabled={busy}
            onClick={() =>
              act(async () => {
                const next = await updateItem(item.id, { last_worn: undoWorn.prev }, null);
                setUndoWorn(null);
                return next;
              })
            }
          >
            Undo
          </button>
        )}
      </div>

      <div className="dr__field">
        <span className="dr__flabel">Fate</span>
        <div className="dr__chips">
          {FATES.map((f) => (
            <button
              key={f.value}
              className={`dr__chip ${item.fate === f.value ? 'dr__chip--on' : ''}`}
              aria-pressed={item.fate === f.value}
              disabled={busy}
              onClick={() => item.fate !== f.value && act(() => updateItem(item.id, { fate: f.value as Fate }, null))}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <dl className="dr__facts">
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      {item.notes && <p className="dr__notes">{item.notes}</p>}

      {inOutfits.length > 0 && (
        <div className="dr__field">
          <span className="dr__flabel">In outfits</span>
          <div className="dr__chips">
            {inOutfits.map((o) => (
              <button key={o.id} className="dr__chip" onClick={() => onOpenOutfit(o.id)}>
                <i className="ti ti-layout-collage" aria-hidden="true" /> {o.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <p className="dr__error" role="alert">
          {error}
        </p>
      )}

      <div className="dr__btns">
        <button className="dr__btn2" onClick={onEdit} disabled={busy}>
          <i className="ti ti-pencil" aria-hidden="true" /> Edit
        </button>
        <button className="dr__btn2" disabled={busy} onClick={() => act(() => updateItem(item.id, { archived: !item.archived }, null))}>
          <i className={`ti ${item.archived ? 'ti-archive-off' : 'ti-archive'}`} aria-hidden="true" /> {item.archived ? 'Bring back' : 'Archive'}
        </button>
        <button
          className={`dr__btn2 ${confirmDelete ? 'dr__btn2--danger' : ''}`}
          disabled={busy}
          onClick={async () => {
            if (!confirmDelete) return setConfirmDelete(true);
            setBusy(true);
            try {
              await deleteItem(item.id);
              onDeleted();
            } catch (e) {
              setError((e as Error).message);
              setBusy(false);
            }
          }}
        >
          <i className="ti ti-trash" aria-hidden="true" /> {confirmDelete ? 'Tap again' : 'Delete'}
        </button>
      </div>
      <p className="dr__muted dr__center">
        {inOutfits.length
          ? "It's in an outfit, so it can be archived but not deleted."
          : 'Archive keeps it in the list for later. Delete removes the piece and its photos.'}
      </p>
    </div>
  );
}

function FilterSheet({
  filters,
  setFilters,
  feelOptions,
  onClose,
  count,
}: {
  filters: Filters;
  setFilters: (f: Filters) => void;
  feelOptions: Opt[];
  onClose: () => void;
  count: number;
}) {
  const group = (key: FilterKey, title: string, options: readonly Opt[]) => (
    <div className="dr__field" key={key}>
      <span className="dr__flabel">{title}</span>
      <div className="dr__chips">
        {options.map((o) => {
          const on = filters[key].includes(o.value);
          return (
            <button
              key={o.value}
              className={`dr__chip ${on ? 'dr__chip--on' : ''}`}
              aria-pressed={on}
              onClick={() =>
                setFilters({ ...filters, [key]: on ? filters[key].filter((v) => v !== o.value) : [...filters[key], o.value] })
              }
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
  return (
    <Sheet title="Filter" onClose={onClose}>
      <div className="dr__form">
        {group('category', 'Category', categories())}
        {group('colours', 'Colour', COLOURS)}
        {group('bands', 'Temperature', BANDS)}
        {group('feel', 'Feel', feelOptions)}
        {group('occasions', 'Occasion', OCCASIONS)}
        {group('fate', 'Fate', FATES)}
        {group('wear', 'How often', WEAR)}
        {group('photo', 'Photo', [
          { value: 'yes', label: 'Has a photo' },
          { value: 'no', label: 'No photo yet' },
        ])}
        <label className="dr__check">
          <input type="checkbox" checked={filters.archived} onChange={(e) => setFilters({ ...filters, archived: e.target.checked })} /> Show
          archived pieces
        </label>
        <div className="dr__btns">
          <button className="dr__btn2" onClick={() => setFilters(NO_FILTERS)}>
            Clear
          </button>
          <button className="dr__btn" onClick={onClose}>
            Show {count}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

export function DressingRoom({ active }: { active: boolean }) {
  const house = useIdentity().house_name;
  const [prefs] = useState(readPrefs);
  const [items, setItems] = useState<Item[] | null>(null);
  const [outfits, setOutfits] = useState<Outfit[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [basics, setBasics] = useState<Basic[]>([]);
  const [today, setToday] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<View>(prefs.view === 'moving' && !MOVING_TAB ? 'all' : (prefs.view ?? 'all'));
  const [sort, setSort] = useState<Sort>(prefs.sort ?? 'newest');
  const [dense, setDense] = useState(!!prefs.dense);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState<SheetState>(null);
  // Elle's categories (vocab.ts holds the live list; this re-renders on a change).
  const [, setCats] = useState<Category[]>(categories);

  const load = useCallback(async () => {
    try {
      const s = await loadState();
      setCategories(s.categories);
      setCats(s.categories);
      setItems(s.items);
      setOutfits(s.outfits);
      setTrips(s.trips);
      setBasics(s.basics);
      setToday(s.today);
      setLoadError(null);
      return true;
    } catch (e) {
      setLoadError((e as Error).message);
      return false;
    }
  }, []);

  // Read on open, then now and then while it's showing (another device, or a
  // Jay tool in stage 2, may have changed something).
  useVisiblePoll(load, POLL_MS, active);

  useEffect(() => writePrefs({ view, sort, dense }), [view, sort, dense]);

  const feelOptions: Opt[] = useMemo(() => {
    const words = new Set<string>(FEEL_DEFAULTS.map((f) => f.value));
    for (const i of items ?? []) for (const f of i.feel) words.add(f);
    return [...words].map((v) => ({ value: v, label: feelLabel(v) }));
  }, [items]);

  const shown = useMemo(() => {
    if (!items) return [];
    const q = query.trim().toLowerCase();
    const inView = items.filter((i) => view === 'all' || i.fate === 'keep' || i.fate === 'maybe');
    return sortItems(
      inView.filter((i) => passes(i, filters, q)),
      sort,
    );
  }, [items, view, filters, query, sort]);
  // Moving with me, empty because nothing's keep or maybe yet — not a filter miss.
  const nothingMoving =
    view === 'moving' && !!items && !items.some((i) => !i.archived && (i.fate === 'keep' || i.fate === 'maybe'));

  const filterCount = (Object.keys(NO_FILTERS) as (keyof Filters)[]).reduce(
    (n, k) => n + (k === 'archived' ? (filters.archived ? 1 : 0) : (filters[k] as string[]).length),
    0,
  );

  const replace = (next: Item) => setItems((list) => (list ? list.map((i) => (i.id === next.id ? next : i)) : list));
  const byId = useMemo(() => new Map((items ?? []).map((i) => [i.id, i])), [items]);
  const replaceOutfit = useCallback((next: Outfit, nextItems?: Item[]) => {
    setOutfits((list) => (list.some((o) => o.id === next.id) ? list.map((o) => (o.id === next.id ? next : o)) : [next, ...list]));
    if (nextItems) setItems(nextItems);
  }, []);
  const replaceTrip = useCallback((next: Trip) => {
    setTrips((list) => (list.some((t) => t.id === next.id) ? list.map((t) => (t.id === next.id ? next : t)) : [next, ...list]));
  }, []);
  const currentTrip = sheet && (sheet.kind === 'trip' || sheet.kind === 'tripForm') && sheet.id ? trips.find((t) => t.id === sheet.id) ?? null : null;
  const tripsShown = useMemo(() => sortTrips(trips, today), [trips, today]);
  const currentOutfit =
    sheet && (sheet.kind === 'outfit' || sheet.kind === 'outfitForm') && sheet.id ? outfits.find((o) => o.id === sheet.id) ?? null : null;
  const outfitsShown = useMemo(() => {
    const list = [...outfits];
    if (sort === 'worn') list.sort((a, b) => (b.last_worn ?? '').localeCompare(a.last_worn ?? ''));
    const q = query.trim().toLowerCase();
    return list.filter((o) => {
      if (q && !o.name.toLowerCase().includes(q)) return false;
      return filters.occasions.length === 0 || filters.occasions.some((x) => o.occasions.includes(x));
    });
  }, [outfits, sort, query, filters.occasions]);
  const current = sheet && (sheet.kind === 'piece' || sheet.kind === 'form') && sheet.id ? items?.find((i) => i.id === sheet.id) ?? null : null;

  return (
    <div className="dr">
      <header className="dr__head">
        <p className="dr__cap">{WARDROBE_WORDS.caption(house)}</p>
        <h1 className="dr__title">The Dressing Room</h1>
        {items && <p className="dr__line">{titleLine(items, today)}</p>}
      </header>

      <div className="dr__tabs" role="tablist">
        {(
          [
            ['all', 'Everything'],
            ...(MOVING_TAB ? ([['moving', 'Moving']] as const) : []),
            ['outfits', 'Outfits'],
            ['trips', 'Trips'],
          ] as const
        ).map(([id, text]) => (
          <button key={id} role="tab" aria-selected={view === id} className={`dr__tab ${view === id ? 'dr__tab--on' : ''}`} onClick={() => setView(id)}>
            {text}
          </button>
        ))}
      </div>

      <div className="dr__bar-row">
        <label className="dr__search">
          <i className="ti ti-search" aria-hidden="true" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search name, brand or notes" />
        </label>
        <button className={`dr__iconbtn dr__iconbtn--boxed ${filterCount ? 'dr__iconbtn--on' : ''}`} aria-label="Filter" onClick={() => setSheet({ kind: 'filters' })}>
          <i className="ti ti-adjustments-horizontal" aria-hidden="true" />
          {filterCount > 0 && <span className="dr__badge">{filterCount}</span>}
        </button>
        <select className="dr__sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
          {SORTS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <button className="dr__iconbtn dr__iconbtn--boxed" aria-label={dense ? 'Bigger tiles' : 'Smaller tiles'} onClick={() => setDense(!dense)}>
          <i className={`ti ${dense ? 'ti-layout-grid' : 'ti-grid-dots'}`} aria-hidden="true" />
        </button>
      </div>

      <div className="dr__body">
        {loadError && (
          <div className="dr__card">
            <p className="dr__error">{loadError}</p>
            <button className="dr__btn2" onClick={load}>
              Try again
            </button>
          </div>
        )}
        {items && items.length === 0 && (
          <div className="dr__empty">
            <i className="ti ti-hanger" aria-hidden="true" />
            <p>Nothing hanging up yet. Add the first piece, photo or not.</p>
            <button className="dr__btn" onClick={() => setSheet({ kind: 'form', id: null })}>
              Add a piece
            </button>
          </div>
        )}
        {view === 'outfits' && items && (
          <>
            {outfits.length === 0 ? (
              <div className="dr__empty">
                <i className="ti ti-layout-collage" aria-hidden="true" />
                <p>No outfits yet. Put a few pieces together on the canvas.</p>
                <button className="dr__btn" onClick={() => setSheet({ kind: 'outfitForm', id: null })}>
                  New outfit
                </button>
              </div>
            ) : outfitsShown.length === 0 ? (
              <p className="dr__muted dr__center">No outfit matches.</p>
            ) : null}
            <div className={`dr__grid ${dense ? 'dr__grid--dense' : ''}`}>
              {outfitsShown.map((o) => (
                <OutfitTile key={o.id} outfit={o} byId={byId} onOpen={() => setSheet({ kind: 'outfit', id: o.id })} />
              ))}
            </div>
          </>
        )}
        {view === 'trips' && items && (
          <>
            {trips.length === 0 && (
              <div className="dr__empty">
                <i className="ti ti-luggage" aria-hidden="true" />
                <p>No trips yet. Make one, then pack it piece by piece — or make the move.</p>
                <button className="dr__btn" onClick={() => setSheet({ kind: 'tripForm', id: null })}>
                  New trip
                </button>
              </div>
            )}
            <div className={`dr__grid ${dense ? 'dr__grid--dense' : ''}`}>
              {tripsShown.map((t) => (
                <TripTile key={t.id} trip={t} onOpen={() => setSheet({ kind: 'trip', id: t.id })} />
              ))}
            </div>
          </>
        )}
        {view !== 'outfits' && view !== 'trips' && items && items.length > 0 && shown.length === 0 && nothingMoving && (
          <p className="dr__muted dr__center">Nothing&apos;s marked to come with you yet.</p>
        )}
        {view !== 'outfits' && view !== 'trips' && items && items.length > 0 && shown.length === 0 && !nothingMoving && (
          <p className="dr__muted dr__center">Nothing matches. {filterCount > 0 && <button className="dr__link" onClick={() => setFilters(NO_FILTERS)}>Clear the filters</button>}</p>
        )}
        {view === 'all' && items && items.length > 0 && <BasicsCard basics={basics} onOpen={() => setSheet({ kind: 'basics' })} />}
        {/* Not `hidden`: the grid's display: grid would win over the attribute. */}
        {view !== 'outfits' && view !== 'trips' && (
          <div className={`dr__grid ${dense ? 'dr__grid--dense' : ''}`}>
            {shown.map((i) => (
              <Tile key={i.id} item={i} onOpen={() => setSheet({ kind: 'piece', id: i.id })} />
            ))}
          </div>
        )}
      </div>

      {items && items.length > 0 && (
        <button
          className="dr__fab"
          aria-label={view === 'outfits' ? 'New outfit' : view === 'trips' ? 'New trip' : 'Add a piece'}
          onClick={() =>
            setSheet(
              view === 'outfits' ? { kind: 'outfitForm', id: null } : view === 'trips' ? { kind: 'tripForm', id: null } : { kind: 'form', id: null },
            )
          }
        >
          <i className="ti ti-plus" aria-hidden="true" />
        </button>
      )}

      {sheet?.kind === 'filters' && (
        <FilterSheet filters={filters} setFilters={setFilters} feelOptions={feelOptions} onClose={() => setSheet(null)} count={shown.length} />
      )}
      {sheet?.kind === 'piece' && current && (
        <Sheet title={current.name} onClose={() => setSheet(null)} wide>
          <PieceView
            item={current}
            today={today}
            inOutfits={outfitsWith(outfits, current.id)}
            onOpenOutfit={(id) => setSheet({ kind: 'outfit', id })}
            onEdit={() => setSheet({ kind: 'form', id: current.id })}
            onChanged={replace}
            onDeleted={() => {
              setItems((list) => list?.filter((i) => i.id !== current.id) ?? null);
              setSheet(null);
            }}
          />
        </Sheet>
      )}
      {sheet?.kind === 'outfit' && currentOutfit && (
        <Sheet title={currentOutfit.name} onClose={() => setSheet(null)} wide>
          <OutfitView
            outfit={currentOutfit}
            byId={byId}
            today={today}
            onOpenPiece={(id) => setSheet({ kind: 'piece', id })}
            onEdit={() => setSheet({ kind: 'outfitForm', id: currentOutfit.id })}
            onChanged={replaceOutfit}
            onDeleted={() => {
              setOutfits((list) => list.filter((o) => o.id !== currentOutfit.id));
              setSheet(null);
            }}
          />
        </Sheet>
      )}
      {sheet?.kind === 'trip' && currentTrip && items && (
        <Sheet title={currentTrip.name} onClose={() => setSheet(null)} wide>
          <TripView
            trip={currentTrip}
            items={items}
            outfits={outfits}
            basics={basics}
            onChanged={replaceTrip}
            onEdit={() => setSheet({ kind: 'tripForm', id: currentTrip.id })}
            onDeleted={() => {
              setTrips((list) => list.filter((t) => t.id !== currentTrip.id));
              setSheet(null);
            }}
            onCopied={(copy) => {
              replaceTrip(copy);
              setSheet({ kind: 'trip', id: copy.id });
            }}
            onOpenPiece={(id) => setSheet({ kind: 'piece', id })}
          />
        </Sheet>
      )}
      {sheet?.kind === 'tripForm' && (
        <TripForm
          trip={sheet.id ? currentTrip : null}
          onClose={() => setSheet(sheet.id ? { kind: 'trip', id: sheet.id } : null)}
          onSaved={(saved) => {
            replaceTrip(saved);
            setSheet({ kind: 'trip', id: saved.id });
          }}
        />
      )}
      {sheet?.kind === 'outfitForm' && items && (
        <OutfitEditor
          outfit={sheet.id ? currentOutfit : null}
          items={items}
          onClose={() => setSheet(sheet.id ? { kind: 'outfit', id: sheet.id } : null)}
          onSaved={(saved) => {
            replaceOutfit(saved);
            setSheet({ kind: 'outfit', id: saved.id });
          }}
        />
      )}
      {sheet?.kind === 'basics' && <BasicsSheet basics={basics} onClose={() => setSheet(null)} onChange={setBasics} />}
      {sheet?.kind === 'form' && (
        <PieceForm
          item={sheet.id ? current : null}
          items={items ?? []}
          onCategoriesChanged={(list, moved) => {
            setCategories(list);
            setCats(list);
            if (moved) setItems(moved);
          }}
          feelWords={feelOptions.map((f) => f.value)}
          onClose={() => setSheet(sheet.id ? { kind: 'piece', id: sheet.id } : null)}
          onSaved={(saved) => {
            setItems((list) => (list ? (list.some((i) => i.id === saved.id) ? list.map((i) => (i.id === saved.id ? saved : i)) : [saved, ...list]) : [saved]));
            setSheet({ kind: 'piece', id: saved.id });
          }}
        />
      )}
    </div>
  );
}
