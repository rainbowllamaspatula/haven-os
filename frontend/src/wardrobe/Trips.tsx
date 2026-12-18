/**
 * The Dressing Room — stage 4, packing lists (7 Nov 2026). A trip with dates
 * and a place, and the list of what goes in the bag: pieces, whole outfits,
 * and extras that aren't clothes. Tick to pack.
 *
 * From the template's trips (trip-list.tsx, trip-form.tsx, trip-dates.ts and
 * composeCollage), ported with thanks: the grouped list, the progress line,
 * optimistic ticks, Unpack all, Copy trip, the collage cover. Ours: the
 * place and its forecast strip, an optional link to a calendar event, the
 * move as a trip with "Add everything Moving", and gone pieces greyed.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  addToTrip,
  copyTrip,
  createTrip,
  deleteEntry,
  deleteTrip,
  fileUrl,
  isGone,
  loadCalendarEvents,
  loadTripForecast,
  pieceBlob,
  sendTripCover,
  setPacked,
  shownKey,
  tripDates,
  tripRange,
  unpackTrip,
  updateTrip,
  type CalendarEvent,
  type DayWeather,
  type Entry,
  type ExtraKind,
  type Item,
  type Outfit,
  type Trip,
  type Basic,
} from './data';
import { composeCollage } from './image';
import { Sheet } from './Sheet';
import { fieldsKey } from '../closeGuard';
import { shapeOf, shapeOfTrip, TRIP_WORDS, valuesOfShape, wireOf, type TripShape } from './tripShape';
import { movedRecord, whatToSend, type Choice } from '../changedFields';
import { useClash } from '../useClash';
import { SaveClash } from '../SaveClash';
import { categories, categoryIcon } from './vocab';
import { BasicsPicker } from './Basics';
import { WARDROBE_WORDS } from '../this-house';

const EXTRA_KINDS: { value: ExtraKind; label: string }[] = [
  { value: 'toiletries', label: 'Toiletries' },
  { value: 'meds', label: 'Meds' },
  { value: 'electronics', label: 'Electronics' },
  { value: 'documents', label: 'Documents' },
  { value: 'clothing', label: 'Clothing (not in the catalogue)' },
  { value: 'other', label: 'Other' },
];

const packed = (t: Trip) => t.entries.filter((e) => e.packed).length;

// ── The card ─────────────────────────────────────────────────────────────────

export function TripTile({ trip, onOpen }: { trip: Trip; onOpen: () => void }) {
  const { starts, ends } = tripRange(trip);
  return (
    <button className="dr__tile" onClick={onOpen}>
      <span className="dr__tile-img">
        {trip.cover_key ? (
          <img src={fileUrl(trip.cover_key)} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="dr__ph">
            <i className={`ti ${trip.kind === 'move' ? 'ti-truck' : 'ti-luggage'}`} aria-hidden="true" />
            <span>{trip.entries.length ? `${trip.entries.length} on the list` : 'Nothing on the list yet'}</span>
          </span>
        )}
        {trip.kind === 'move' && <span className="dr__fate dr__fate--maybe">The move</span>}
      </span>
      <span className="dr__tile-name">{trip.name}</span>
      <span className="dr__muted dr__tile-sub">
        {[tripDates(starts, ends), trip.entries.length ? `${packed(trip)} of ${trip.entries.length} packed` : ''].filter(Boolean).join(' · ') || 'No dates yet'}
      </span>
    </button>
  );
}

// ── The cover ────────────────────────────────────────────────────────────────

/** The first six pieces with photos, as a collage, sent as the trip's cover. */
async function recompose(trip: Trip, byId: Map<string, Item>): Promise<Trip | null> {
  const keys = trip.entries
    .map((e) => (e.item_id ? byId.get(e.item_id) : undefined))
    .filter((i): i is Item => !!i && !isGone(i))
    .map((i) => i.thumb_key ?? shownKey(i).key)
    .filter((k): k is string => !!k)
    .slice(0, 6);
  if (!keys.length) return null;
  const blobs = (await Promise.all(keys.map((k) => pieceBlob(k).catch(() => null)))).filter((b): b is Blob => !!b);
  if (!blobs.length) return null;
  return sendTripCover(trip.id, await composeCollage(blobs));
}

// ── The trip view ────────────────────────────────────────────────────────────

const GROUP_OF: Record<string, string> = {
  tshirts: 'Tops', tops: 'Tops', polos: 'Tops', shirts: 'Tops',
  jeans: 'Bottoms', trousers: 'Bottoms', shorts: 'Bottoms', skirts: 'Bottoms',
  dresses: 'Dresses & playsuits', playsuits: 'Dresses & playsuits',
  jumpers: 'Layers', jackets: 'Layers', trainers: 'Shoes', sandals: 'Shoes', boots: 'Shoes',
  loungewear: 'Loungewear', swimwear: 'Swimwear',
  bags: 'Bags & accessories', accessories: 'Bags & accessories', jewellery: 'Bags & accessories', socks: 'Socks',
};
const GROUP_ORDER = ['Tops', 'Bottoms', 'Dresses & playsuits', 'Layers', 'Shoes', 'Loungewear', 'Swimwear', 'Socks', 'Basics', 'Bags & accessories'];
// A category Elle added groups with its kind.
const KIND_GROUP: Record<string, string> = {
  top: 'Tops', bottom: 'Bottoms', dress: 'Dresses & playsuits', layer: 'Layers', shoes: 'Shoes', loungewear: 'Loungewear', other: 'Other pieces',
};
const groupOf = (category: string) => GROUP_OF[category] ?? KIND_GROUP[categories().find((c) => c.value === category)?.kind ?? 'other'];

export function TripView({
  trip,
  items,
  outfits,
  basics,
  onChanged,
  onEdit,
  onDeleted,
  onCopied,
  onOpenPiece,
}: {
  trip: Trip;
  items: Item[];
  outfits: Outfit[];
  basics: Basic[];
  onChanged: (t: Trip) => void;
  onEdit: () => void;
  onDeleted: () => void;
  onCopied: (t: Trip) => void;
  onOpenPiece: (id: string) => void;
}) {
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [adding, setAdding] = useState<'pieces' | 'outfit' | 'extra' | 'basics' | null>(null);
  const [confirm, setConfirm] = useState<'unpack' | 'delete' | null>(null);
  const [weather, setWeather] = useState<{ days: DayWeather[]; note: string | null } | 'loading' | null>(null);
  const triedCover = useRef(false);

  const packedOf = (e: Entry) => overrides[e.id] ?? e.packed;
  const done = trip.entries.filter(packedOf).length;
  const total = trip.entries.length;
  const { starts, ends } = tripRange(trip);

  // The forecast strip: the trip's days in range, or why not.
  useEffect(() => {
    let alive = true;
    loadTripForecast(trip.id)
      .then((w) => alive && setWeather(w))
      .catch(() => alive && setWeather({ days: [], note: 'The forecast did not answer.' }));
    return () => {
      alive = false;
    };
  }, [trip.id, trip.place_lat, trip.starts_on, trip.ends_on]);

  // A list with pieces but no cover yet (Jay filled it): compose one, once.
  useEffect(() => {
    if (trip.cover_key || triedCover.current || !trip.entries.some((e) => e.item_id)) return;
    triedCover.current = true;
    recompose(trip, byId)
      .then((t) => t && onChanged(t))
      .catch(() => {
        /* the card shows its placeholder; no cover is not an error */
      });
  }, [trip, byId, onChanged]);

  async function run(fn: () => Promise<Trip | null | void>, refreshCover = false) {
    setBusy(true);
    setError(null);
    try {
      let t = await fn();
      if (t && refreshCover) t = (await recompose(t, byId).catch(() => null)) ?? t;
      if (t) onChanged(t);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function tick(e: Entry) {
    const next = !packedOf(e);
    setOverrides((o) => ({ ...o, [e.id]: next }));
    try {
      await setPacked(e.id, next);
      onChanged({ ...trip, entries: trip.entries.map((x) => (x.id === e.id ? { ...x, packed: next } : x)) });
    } catch (err) {
      setOverrides((o) => ({ ...o, [e.id]: !next }));
      setError((err as Error).message);
    } finally {
      setOverrides((o) => {
        const rest = { ...o };
        delete rest[e.id];
        return rest;
      });
    }
  }

  // Lines by group: pieces by kind, extras by kind.
  const groups = useMemo(() => {
    const m = new Map<string, Entry[]>();
    for (const e of trip.entries) {
      const key = e.basic_id
        ? 'Basics'
        : e.item_id
          ? groupOf(byId.get(e.item_id)?.category ?? '')
          : `extra:${e.extra_kind ?? 'other'}`;
      m.set(key, [...(m.get(key) ?? []), e]);
    }
    const pieceGroups = [...m.entries()].filter(([k]) => !k.startsWith('extra:'));
    pieceGroups.sort((a, b) => (GROUP_ORDER.indexOf(a[0]) + 99) % 99 - (GROUP_ORDER.indexOf(b[0]) + 99) % 99);
    const extraGroups = EXTRA_KINDS.map((k) => [k.label, m.get(`extra:${k.value}`) ?? []] as [string, Entry[]]).filter(([, l]) => l.length);
    return [...pieceGroups, ...extraGroups];
  }, [trip.entries, byId]);

  const line = (e: Entry) => {
    const item = e.item_id ? byId.get(e.item_id) : undefined;
    const on = packedOf(e);
    const gone = item ? isGone(item) : false;
    return (
      <div key={e.id} className={`dr__line ${on ? 'dr__line--on' : ''} ${gone ? 'dr__line--gone' : ''}`}>
        <button className="dr__tick" role="checkbox" aria-checked={on} aria-label={on ? 'Packed' : 'Not packed'} onClick={() => void tick(e)}>
          <i className={`ti ${on ? 'ti-square-check' : 'ti-square'}`} aria-hidden="true" />
        </button>
        {item ? (
          <button className="dr__line-what" onClick={() => onOpenPiece(item.id)}>
            {item.thumb_key ? <img src={fileUrl(item.thumb_key)} alt="" loading="lazy" /> : <i className={`ti ${categoryIcon(item.category)}`} aria-hidden="true" />}
            <span>{item.name}</span>
            {gone && <span className="dr__fate dr__fate--bin">Gone</span>}
          </button>
        ) : (
          <span className="dr__line-what">
            <span>{e.label}</span>
            {e.qty > 1 && <span className="dr__muted">×{e.qty}</span>}
          </span>
        )}
        <button className="dr__iconbtn" aria-label="Take off the list" disabled={busy} onClick={() => void run(async () => {
          await deleteEntry(e.id);
          return { ...trip, entries: trip.entries.filter((x) => x.id !== e.id) };
        }, !!e.item_id)}>
          <i className="ti ti-x" aria-hidden="true" />
        </button>
      </div>
    );
  };

  return (
    <div className="dr__piece">
      <div className="dr__trip-head">
        <p className="dr__muted">
          {[trip.kind === 'move' ? 'The move' : null, tripDates(starts, ends) || 'No dates yet', trip.place].filter(Boolean).join(' · ')}
          {trip.linked_event && 'missing' in trip.linked_event && ' · its calendar event has gone'}
        </p>
        <div className="dr__progress-line" aria-label={`${done} of ${total} packed`}>
          <div className="dr__bar">
            <div className="dr__bar-fill" style={{ width: total ? `${(done / total) * 100}%` : 0 }} />
          </div>
          <span className="dr__muted">{total ? `${done} of ${total} packed` : 'empty'}</span>
        </div>
      </div>

      {weather && weather !== 'loading' && (weather.days.length > 0 || weather.note) && (
        <div className="dr__forecast" aria-label="The forecast">
          {weather.days.map((d) => (
            <span key={d.date} className="dr__forecast-day" title={d.forecast.condition}>
              <b>{Number(d.date.slice(8, 10))}</b>
              <span>{d.forecast.high}°</span>
              <span className="dr__muted">{d.band}</span>
            </span>
          ))}
          {weather.days.length === 0 && <span className="dr__muted">{weather.note}</span>}
        </div>
      )}

      {groups.map(([g, list]) => (
        <div key={g} className="dr__field">
          <span className="dr__flabel">{g}</span>
          <div className="dr__lines">{list.map(line)}</div>
        </div>
      ))}
      {total === 0 && <p className="dr__muted dr__center">Nothing on the list yet. Add pieces, an outfit, or an extra.</p>}

      <div className="dr__btns">
        <button className={`dr__btn2 ${adding === 'pieces' ? 'dr__btn2--on' : ''}`} onClick={() => setAdding(adding === 'pieces' ? null : 'pieces')}>
          <i className="ti ti-plus" aria-hidden="true" /> Pieces
        </button>
        <button className={`dr__btn2 ${adding === 'outfit' ? 'dr__btn2--on' : ''}`} onClick={() => setAdding(adding === 'outfit' ? null : 'outfit')}>
          <i className="ti ti-plus" aria-hidden="true" /> Outfit
        </button>
        <button className={`dr__btn2 ${adding === 'basics' ? 'dr__btn2--on' : ''}`} onClick={() => setAdding(adding === 'basics' ? null : 'basics')}>
          <i className="ti ti-plus" aria-hidden="true" /> Basics
        </button>
        <button className={`dr__btn2 ${adding === 'extra' ? 'dr__btn2--on' : ''}`} onClick={() => setAdding(adding === 'extra' ? null : 'extra')}>
          <i className="ti ti-plus" aria-hidden="true" /> Extra
        </button>
      </div>
      {trip.kind === 'move' && (
        <button
          className="dr__btn"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const r = await addToTrip(trip.id, { moving: true });
              setNote(r.added ? `Added ${r.added} from Moving and the Basics drawer.` : 'Everything in Moving is already on the list.');
              return r.trip;
            }, true)
          }
        >
          <i className="ti ti-truck" aria-hidden="true" /> Add everything Moving with me
        </button>
      )}

      {adding === 'pieces' && (
        <PiecePicker
          items={items}
          onList={new Set(trip.entries.filter((e) => e.item_id).map((e) => e.item_id!))}
          onAdd={(ids) =>
            void run(async () => {
              const r = await addToTrip(trip.id, { item_ids: ids });
              setNote(r.already.length ? `Already on the list: ${r.already.join(', ')}.` : null);
              setAdding(null);
              return r.trip;
            }, true)
          }
        />
      )}
      {adding === 'outfit' && (
        <div className="dr__field">
          <span className="dr__flabel">Add an outfit</span>
          {outfits.length === 0 && <p className="dr__muted">No outfits saved yet.</p>}
          <div className="dr__chips">
            {outfits.map((o) => (
              <button
                key={o.id}
                className="dr__chip"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const r = await addToTrip(trip.id, { outfit_id: o.id });
                    setNote(r.already.length ? `Added ${r.added}; already on the list: ${r.already.join(', ')}.` : `Added ${r.added} from ${o.name}.`);
                    setAdding(null);
                    return r.trip;
                  }, true)
                }
              >
                <i className="ti ti-layout-collage" aria-hidden="true" /> {o.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {adding === 'basics' && (
        <BasicsPicker
          basics={basics}
          onList={new Set(trip.entries.filter((e) => e.basic_id).map((e) => e.basic_id!))}
          days={starts ? Math.round((Date.parse(ends ?? starts) - Date.parse(starts)) / 86_400_000) + 1 : 1}
          busy={busy}
          onAdd={(picks) =>
            void run(async () => {
              const r = await addToTrip(trip.id, { basics: picks });
              setNote(r.already.length ? `Already on the list: ${r.already.join(', ')}.` : null);
              setAdding(null);
              return r.trip;
            })
          }
        />
      )}
      {adding === 'extra' && (
        <ExtraForm
          busy={busy}
          onAdd={(x) =>
            void run(async () => {
              const r = await addToTrip(trip.id, { extras: [x] });
              setAdding(null);
              return r.trip;
            })
          }
        />
      )}

      {note && <p className="dr__muted">{note}</p>}
      {error && (
        <p className="dr__error" role="alert">
          {error}
        </p>
      )}

      <div className="dr__btns">
        <button
          className={`dr__btn2 ${confirm === 'unpack' ? 'dr__btn2--danger' : ''}`}
          disabled={busy || done === 0}
          onClick={() => {
            if (confirm !== 'unpack') return setConfirm('unpack');
            setConfirm(null);
            void run(() => unpackTrip(trip.id));
          }}
        >
          <i className="ti ti-refresh" aria-hidden="true" /> {confirm === 'unpack' ? 'Tap again to unpack all' : 'Unpack all'}
        </button>
        <button className="dr__btn2" disabled={busy} onClick={() => void run(async () => {
          onCopied(await copyTrip(trip.id));
        })}>
          <i className="ti ti-copy" aria-hidden="true" /> Copy trip
        </button>
      </div>
      <div className="dr__btns">
        <button className="dr__btn2" onClick={onEdit} disabled={busy}>
          <i className="ti ti-pencil" aria-hidden="true" /> Edit
        </button>
        <button
          className={`dr__btn2 ${confirm === 'delete' ? 'dr__btn2--danger' : ''}`}
          disabled={busy}
          onClick={async () => {
            if (confirm !== 'delete') return setConfirm('delete');
            setBusy(true);
            try {
              await deleteTrip(trip.id);
              onDeleted();
            } catch (e) {
              setError((e as Error).message);
              setBusy(false);
            }
          }}
        >
          <i className="ti ti-trash" aria-hidden="true" /> {confirm === 'delete' ? 'Tap again' : 'Delete trip'}
        </button>
      </div>
      <p className="dr__muted dr__center">Deleting a trip never touches its pieces.</p>
    </div>
  );
}

function PiecePicker({ items, onList, onAdd }: { items: Item[]; onList: Set<string>; onAdd: (ids: string[]) => void }) {
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const q = query.trim().toLowerCase();
  const pickable = items
    .filter((i) => !isGone(i) && !onList.has(i.id))
    .filter((i) => !cat || i.category === cat)
    .filter((i) => !q || `${i.name} ${i.brand ?? ''}`.toLowerCase().includes(q));
  return (
    <div className="dr__field">
      <span className="dr__flabel">Add pieces</span>
      <div className="dr__bar-row dr__bar-row--flush">
        <label className="dr__search">
          <i className="ti ti-search" aria-hidden="true" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search pieces" />
        </label>
        <select className="dr__sort" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {categories().filter((c) => items.some((i) => i.category === c.value)).map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </div>
      <div className="dr__grid dr__grid--dense dr__picker">
        {pickable.map((i) => {
          const on = chosen.includes(i.id);
          return (
            <button key={i.id} className={`dr__tile ${on ? 'dr__tile--chosen' : ''}`} aria-pressed={on} onClick={() => setChosen(on ? chosen.filter((x) => x !== i.id) : [...chosen, i.id])}>
              <span className="dr__tile-img">
                {i.thumb_key ? <img src={fileUrl(i.thumb_key)} alt="" loading="lazy" /> : <span className="dr__ph"><i className={`ti ${categoryIcon(i.category)}`} aria-hidden="true" /></span>}
                {on && <span className="dr__fate dr__fate--keep">Adding</span>}
              </span>
              <span className="dr__tile-name">{i.name}</span>
            </button>
          );
        })}
      </div>
      {pickable.length === 0 && <p className="dr__muted">Nothing else to add.</p>}
      <button className="dr__btn" disabled={!chosen.length} onClick={() => onAdd(chosen)}>
        Add {chosen.length || ''} to the list
      </button>
    </div>
  );
}

function ExtraForm({ busy, onAdd }: { busy: boolean; onAdd: (x: { label: string; kind: ExtraKind; qty: number }) => void }) {
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<ExtraKind>('toiletries');
  const [qty, setQty] = useState(1);
  return (
    <div className="dr__field">
      <span className="dr__flabel">Add an extra</span>
      <input className="dr__input" value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Passport, phone charger" />
      <div className="dr__row">
        <select className="dr__input" value={kind} onChange={(e) => setKind(e.target.value as ExtraKind)} aria-label="Kind">
          {EXTRA_KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        <input className="dr__input dr__qty" type="number" min={1} max={99} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(99, Number(e.target.value) || 1)))} aria-label="How many" />
      </div>
      <button className="dr__btn" disabled={busy || !label.trim()} onClick={() => onAdd({ label: label.trim(), kind, qty })}>
        Add to the list
      </button>
    </div>
  );
}

// ── The trip form ────────────────────────────────────────────────────────────

export function TripForm({ trip, onClose, onSaved }: { trip: Trip | null; onClose: () => void; onSaved: (t: Trip) => void }) {
  const [name, setName] = useState(trip?.name ?? '');
  const [kind, setKind] = useState<'trip' | 'move'>(trip?.kind ?? 'trip');
  const [starts, setStarts] = useState(trip?.starts_on ?? '');
  const [ends, setEnds] = useState(trip?.ends_on ?? '');
  const [place, setPlace] = useState(trip?.place ?? '');
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(
    trip?.place_lat != null && trip?.place_lon != null ? { lat: trip.place_lat, lon: trip.place_lon } : null,
  );
  const [found, setFound] = useState<string | null>(null);
  const [link, setLink] = useState(trip?.calendar_source_id ? `${trip.calendar_source}:${trip.calendar_source_id}` : '');
  const [events, setEvents] = useState<CalendarEvent[] | null>(null);
  const [notes, setNotes] = useState(trip?.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What the trip held when the form opened: a save sends only what differs
  // from it, and asks if one of those changed underneath her (changedFields.ts).
  const clash = useClash<TripShape, Trip>(trip ? shapeOfTrip(trip) : null);

  useEffect(() => {
    loadCalendarEvents().then(setEvents).catch(() => setEvents([]));
  }, []);

  // The place, named back (Open-Meteo's keyless geocoder, as in the Fuse Box).
  async function find() {
    const q = place.trim();
    if (!q) return;
    setError(null);
    try {
      const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=en&format=json`);
      const d = await res.json();
      const r = d?.results?.[0];
      if (!r) {
        setFound(null);
        setCoords(null);
        return setError(`Couldn't find "${q}". Add the state or country (${WARDROBE_WORDS.placeExample}).`);
      }
      const label = [r.name, r.admin1 && r.admin1 !== r.name ? r.admin1 : null, r.country].filter(Boolean).join(', ');
      setCoords({ lat: r.latitude, lon: r.longitude });
      setFound(label);
      setPlace(label);
    } catch {
      setError('The place lookup is not answering.');
    }
  }

  function save() {
    if (!name.trim()) return setError('It needs a name.');
    if (starts && ends && ends < starts) return setError('It ends before it starts.');
    void send(shapeOf({ name, kind, starts, ends, place, coords, link, notes }), clash.from, null);
  }

  // The save itself. A new trip sends everything. An edit sends only what
  // changed since `from`, with what each of those held then; the Worker
  // refuses if one of them has changed underneath her. `latest` is the trip
  // as the house last sent it back, when it has.
  async function send(mine: TripShape, from: TripShape | null, latest: Trip | null) {
    const changed = from ? whatToSend(from, mine) : null;
    if (trip && !changed) return onSaved(latest ?? trip); // nothing changed: nothing to send
    setSaving(true);
    setError(null);
    clash.clear();
    try {
      onSaved(trip && changed ? await updateTrip(trip.id, { ...wireOf(changed.patch), _was: wireOf(changed.was) }) : await createTrip(wireOf(mine)));
    } catch (e) {
      // Refused because it changed while she had it open: ask, don't pick.
      const held = from ? movedRecord<Trip>(e, 'trip') : null;
      if (held) clash.refused(mine, shapeOfTrip(held), held);
      else setError((e as Error).message);
      setSaving(false);
    }
  }

  // She chose. The form takes what she chose, and saves again from the latest.
  function keep(kept: Choice) {
    const next = clash.settle(kept);
    if (!next) return;
    const v = valuesOfShape(next.form);
    setName(v.name);
    setKind(v.kind);
    setStarts(v.starts);
    setEnds(v.ends);
    setPlace(v.place);
    setCoords(v.coords);
    setLink(v.link);
    setNotes(v.notes);
    void send(next.form, next.opened, next.held);
  }

  // Changed since it opened?
  const fields = fieldsKey(name, kind, starts, ends, place, link, notes);
  const [opened] = useState(fields);

  return (
    <Sheet title={trip ? `Edit ${trip.name}` : 'New trip'} onClose={onClose} dirty={fields !== opened}>
      <div className="dr__form">
        <div className="dr__field">
          <span className="dr__flabel">Name</span>
          <input className="dr__input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={WARDROBE_WORDS.tripName} autoFocus={!trip} />
        </div>
        <div className="dr__field">
          <span className="dr__flabel">Kind</span>
          <div className="dr__chips">
            {(
              [
                ['trip', 'A trip'],
                ['move', 'The move'],
              ] as const
            ).map(([v, l]) => (
              <button key={v} className={`dr__chip ${kind === v ? 'dr__chip--on' : ''}`} aria-pressed={kind === v} onClick={() => setKind(v)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="dr__field">
          <span className="dr__flabel">Link to a calendar event (optional)</span>
          <select className="dr__input" value={link} onChange={(e) => setLink(e.target.value)}>
            <option value="">No link — use the dates below</option>
            {(events ?? []).map((ev) => (
              <option key={`${ev.source}:${ev.source_id}`} value={`${ev.source}:${ev.source_id}`}>
                {ev.title} · {tripDates(ev.starts_on, ev.ends_on)}
              </option>
            ))}
          </select>
          {link && <span className="dr__muted">The trip follows the event's dates.</span>}
        </div>
        {!link && (
          <div className="dr__row">
            <label className="dr__field">
              <span className="dr__flabel">From</span>
              <input className="dr__input" type="date" value={starts} onChange={(e) => setStarts(e.target.value)} />
            </label>
            <label className="dr__field">
              <span className="dr__flabel">To</span>
              <input className="dr__input" type="date" value={ends} onChange={(e) => setEnds(e.target.value)} />
            </label>
          </div>
        )}
        <div className="dr__field">
          <span className="dr__flabel">Place (for the forecast)</span>
          <div className="dr__addrow">
            <input
              className="dr__input"
              value={place}
              onChange={(e) => {
                setPlace(e.target.value);
                setFound(null);
                setCoords(null);
              }}
              placeholder={WARDROBE_WORDS.tripPlace}
            />
            <button className="dr__btn2" onClick={() => void find()} disabled={!place.trim()}>
              Find
            </button>
          </div>
          <span className="dr__muted">{found ? `Found ${found}.` : coords ? 'Found.' : WARDROBE_WORDS.placeHint}</span>
        </div>
        <div className="dr__field">
          <span className="dr__flabel">Notes</span>
          <textarea className="dr__input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        {clash.clash && <SaveClash what={clash.words(TRIP_WORDS)} busy={saving} onMine={() => keep('mine')} onLatest={() => keep('latest')} />}
        {error && (
          <p className="dr__error" role="alert">
            {error}
          </p>
        )}
        <div className="dr__btns">
          <button className="dr__btn2" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="dr__btn" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : trip ? 'Save' : 'Make the trip'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
