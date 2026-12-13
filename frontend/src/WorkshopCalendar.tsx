// The Workshop's Calendar tool, as a calendar (7 Nov 2026).
//
// Two views of the same mirror: a month grid (the default on the big monitor)
// and the day-by-day agenda (the default on the phone). A toggle swaps them
// either way. Lessons stay out — they live in the Classroom now (the route
// drops them). No Jay in here by design: a clean window, his calendar
// awareness lives in the Front Room.
//
// Adding an event, and opening one of her own, is a house's to bring
// (calendarWrites.ts): without it this only shows.
//
// Everything is house time: the formatters use the house's clock, so an all-day row
// stored at house-midnight lands on the right day whatever the browser's zone.

import { StaleRibbon } from './StaleRibbon';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import type { CalActions, CalendarWrites, EventView } from './calendarWrites';
import { dayOf, houseFormat, stamp } from '../../shared/place';

type CalendarEvent = {
  id: number;
  title: string;
  starts_at: string;
  ends_at: string | null;
  is_datetime: boolean;
  kind: string;
  source: string;
  course: string | null;
  url: string | null;
  recurs_annual: boolean | null;
};

// A rendered event line and a day-section of them.
// id + deletable: her own calendar's events (source gcal) can be deleted from
// here, except one occurrence of a repeat (the route refuses those too).
type AgendaItem = { key: string; id: number; title: string; meta: string; spine: string; deletable: boolean };
type AgendaSection = { key: string; label: string; isToday: boolean; items: AgendaItem[] };

type View = 'month' | 'agenda';

const DAY_MS = 24 * 60 * 60 * 1000;
// Today + the next few days each get their own header; everything beyond falls
// into one "Later" bucket. The route's horizon is ~30 days.
const AGENDA_NEAR_DAYS = 7;
const AGENDA_HORIZON_DAYS = 30;
// The month view is the default from this width up (the big monitor; a tablet
// in landscape too). Below it the agenda is.
const MONTH_DEFAULT_QUERY = '(min-width: 880px)';
// Events shown in a month cell before "+N more".
const CELL_MAX = 3;

const AGENDA_DAY_FMT = houseFormat({ weekday: 'short', day: 'numeric', month: 'short' }, 'en-GB');
const TIME_FMT = houseFormat({ hour: '2-digit', minute: '2-digit', hour12: false }, 'en-GB');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// Spine colour by type: teal for personal (gcal events + tasks), bronze for
// school (assessments + school events), sage for birthdays.
function spineOf(kind: string, source: string): string {
  if (kind === 'birthday') return 'agenda__spine--sage';
  if (kind === 'assessment') return 'agenda__spine--bronze';
  if (kind === 'task') return 'agenda__spine--teal';
  if (kind === 'event') return source === 'gcal' ? 'agenda__spine--teal' : 'agenda__spine--bronze';
  return 'agenda__spine--muted';
}

// Course without the trailing year, e.g. "9.1 - 2026" → "9.1".
function courseShort(course: string | null): string {
  return (course ?? '').split(' - ')[0].trim();
}

// All-day events sort to the end of their house day, so a timed event that day
// surfaces ahead of the all-day banner.
function sortAt(e: CalendarEvent): number {
  const t = new Date(e.starts_at).getTime();
  return e.is_datetime ? t : t + DAY_MS;
}

// ── Plain calendar-date maths on "YYYY-MM-DD" keys (no time zone involved) ──
function keyOf(y: number, m: number, d: number): string {
  return new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
}
function addDays(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}
function partsOf(key: string): { y: number; m: number; d: number } {
  const [y, m, d] = key.split('-').map(Number);
  return { y, m: m - 1, d };
}

// The month grid: Monday-first weeks covering the whole month.
function monthGrid(y: number, m: number): string[] {
  const first = keyOf(y, m, 1);
  const dow = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Mon = 0
  const start = addDays(first, -dow);
  const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const weeks = Math.ceil((dow + daysInMonth) / 7);
  return Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));
}

// Each house day an event covers: its start day through its last day (all-day
// rows store an inclusive last day), capped so a stray range can't run away.
function daysOf(e: CalendarEvent): string[] {
  const start = dayOf(new Date(e.starts_at));
  if (!e.ends_at) return [start];
  const end = dayOf(new Date(e.ends_at));
  const out = [start];
  for (let k = addDays(start, 1); k <= end && out.length < 62; k = addDays(k, 1)) out.push(k);
  return out;
}

// One event as a line: title + "09:30 · 9.1" style meta.
function itemOf(e: CalendarEvent, day: string, withDate: boolean): AgendaItem {
  const when = new Date(e.starts_at);
  const startDay = dayOf(when);
  const course = e.kind === 'assessment' ? courseShort(e.course) : '';
  const time = e.is_datetime && startDay === day ? TIME_FMT.format(when) : 'all day';
  let meta = withDate
    ? e.is_datetime
      ? `${AGENDA_DAY_FMT.format(when)} · ${TIME_FMT.format(when)}`
      : AGENDA_DAY_FMT.format(when)
    : time;
  if (course) meta += ` · ${course}`;
  return { key: `${e.id}-${day}`, id: e.id, title: e.title, meta, spine: spineOf(e.kind, e.source), deletable: e.source === 'gcal' };
}

// The agenda: today and the next six days under their own headers, the rest of
// the month under "Later". Today always shows, even when nothing's on.
function groupAgenda(events: CalendarEvent[], now: Date): AgendaSection[] {
  const todayKey = dayOf(now);
  const horizonKey = addDays(todayKey, AGENDA_HORIZON_DAYS);
  const nearKeys = Array.from({ length: AGENDA_NEAR_DAYS }, (_, i) => addDays(todayKey, i));
  const sections = new Map<string, AgendaSection>();

  for (const e of [...events].sort((a, b) => sortAt(a) - sortAt(b))) {
    const when = new Date(e.starts_at);
    const dayKey = dayOf(when);
    if (dayKey < todayKey || dayKey > horizonKey) continue;
    const isLater = !nearKeys.includes(dayKey);
    const sectionKey = isLater ? 'later' : dayKey;
    if (!sections.has(sectionKey)) {
      const label = isLater
        ? 'Later'
        : dayKey === todayKey
          ? `Today · ${AGENDA_DAY_FMT.format(when)}`
          : AGENDA_DAY_FMT.format(when);
      sections.set(sectionKey, { key: sectionKey, label, isToday: dayKey === todayKey, items: [] });
    }
    sections.get(sectionKey)!.items.push(itemOf(e, dayKey, isLater));
  }

  if (!sections.has(todayKey)) {
    sections.set(todayKey, { key: todayKey, label: `Today · ${AGENDA_DAY_FMT.format(now)}`, isToday: true, items: [] });
  }
  const result: AgendaSection[] = [];
  for (const k of nearKeys) if (sections.has(k)) result.push(sections.get(k)!);
  if (sections.has('later')) result.push(sections.get('later')!);
  return result;
}

// Load one calendar window and keep it fresh on return to the app. A failed
// refresh keeps the last-good events rather than blanking them.
function useCalendar(path: string | null, reload = 0): { events: CalendarEvent[] | null; failed: boolean; loadedAt: number | null } {
  // Each window's events, and when they were read (for the stale ribbon).
  const cache = useRef(new Map<string, { events: CalendarEvent[]; at: number }>());
  const [state, setState] = useState<{ path: string | null; events: CalendarEvent[] | null; failed: boolean; loadedAt: number | null }>({
    path: null,
    events: null,
    failed: false,
    loadedAt: null,
  });

  useEffect(() => {
    if (path === null) return;
    let cancelled = false;
    const cached = cache.current.get(path) ?? null;
    setState({ path, events: cached?.events ?? null, failed: false, loadedAt: cached?.at ?? null });
    function load() {
      api(path!)
        .then((res) => res.json())
        .then((data) => {
          if (cancelled) return;
          if (data.ok && Array.isArray(data.events)) {
            const at = Date.now();
            cache.current.set(path!, { events: data.events, at });
            setState({ path, events: data.events, failed: false, loadedAt: at });
          } else {
            setState((s) => ({ ...s, failed: true }));
          }
        })
        .catch((err) => {
          if (cancelled) return;
          console.error('Failed to load the calendar:', err);
          setState((s) => ({ ...s, failed: true }));
        });
    }
    load();
    function refreshIfVisible() {
      if (document.visibilityState === 'visible') load();
    }
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [path, reload]);

  return state.path === path ? { events: state.events, failed: state.failed, loadedAt: state.loadedAt } : { events: null, failed: false, loadedAt: null };
}

type Writes = { writes?: CalendarWrites } & CalActions;

function EventLines({ items, writes, onDeleted, onEdit }: { items: AgendaItem[] } & Writes) {
  const [open, setOpen] = useState<string | null>(null);

  return (
    <>
      {items.map((ev) => {
        const body = (
          <>
            <span className={`agenda__spine ${ev.spine}`} />
            <div className="agenda__body">
              <div className="agenda__title">{ev.title}</div>
              <div className="agenda__meta">{ev.meta}</div>
            </div>
          </>
        );
        if (!ev.deletable || !writes) {
          return (
            <div className="agenda__event" key={ev.key}>
              {body}
            </div>
          );
        }
        const isOpen = open === ev.key;
        return (
          <div className={`cal-evline ${isOpen ? 'cal-evline--open' : ''}`} key={ev.key}>
            <button
              type="button"
              className="agenda__event cal-evline__tap"
              onClick={() => setOpen((k) => (k === ev.key ? null : ev.key))}
              aria-expanded={isOpen}
            >
              {body}
            </button>
            {isOpen && (
              <writes.Details
                item={ev}
                onEdit={onEdit}
                onDeleted={(t) => {
                  setOpen(null);
                  onDeleted(t);
                }}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

function AgendaView({ reload, writes, onDeleted, onEdit }: { reload: number } & Writes) {
  const { events, failed, loadedAt } = useCalendar('/calendar/agenda', reload);
  const sections = useMemo(() => groupAgenda(events ?? [], new Date()), [events]);
  if (events === null) {
    return <div className="agenda__state">{failed ? "Couldn't load the agenda" : 'Loading…'}</div>;
  }
  return (
    <>
      {/* Old events kept on screen after a failed refresh now say so. */}
      <StaleRibbon lastSuccessAt={loadedAt} failing={failed} staleMs={Infinity} />
      {sections.map((section) => (
        <div className="agenda__day" key={section.key}>
          <div className={`agenda__head ${section.isToday ? 'agenda__head--today' : ''}`}>
            <span>{section.label}</span>
            <span className="agenda__rule" />
          </div>
          {section.items.length === 0 ? <div className="agenda__empty">Nothing on</div> : <EventLines items={section.items} writes={writes} onDeleted={onDeleted} onEdit={onEdit} />}
        </div>
      ))}
    </>
  );
}

function MonthView({
  reload,
  picked,
  setPicked,
  writes,
  onDeleted,
  onEdit,
}: {
  reload: number;
  picked: string;
  setPicked: (k: string) => void;
} & Writes) {
  const todayKey = dayOf(new Date());
  const today = partsOf(todayKey);
  const [cursor, setCursor] = useState(() => {
    const p = partsOf(picked);
    return { y: p.y, m: p.m };
  });

  const grid = useMemo(() => monthGrid(cursor.y, cursor.m), [cursor]);
  const path = `/calendar/agenda?from=${grid[0]}&to=${grid[grid.length - 1]}`;
  const { events, failed, loadedAt } = useCalendar(path, reload);

  // Every event under each house day it covers, in day order.
  const byDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const e of [...(events ?? [])].sort((a, b) => sortAt(a) - sortAt(b))) {
      for (const k of daysOf(e)) {
        if (!map.has(k)) map.set(k, []);
        map.get(k)!.push(e);
      }
    }
    return map;
  }, [events]);

  function shift(by: number) {
    const next = new Date(Date.UTC(cursor.y, cursor.m + by, 1));
    const y = next.getUTCFullYear();
    const m = next.getUTCMonth();
    setCursor({ y, m });
    // The picked day follows: today if it's that month, otherwise the 1st.
    setPicked(y === today.y && m === today.m ? todayKey : keyOf(y, m, 1));
  }
  function goToday() {
    setCursor({ y: today.y, m: today.m });
    setPicked(todayKey);
  }

  const pickedEvents = byDay.get(picked) ?? [];
  const pickedLabel = picked === todayKey
    ? `Today · ${AGENDA_DAY_FMT.format(new Date(stamp(picked, '12:00')))}`
    : AGENDA_DAY_FMT.format(new Date(stamp(picked, '12:00')));
  const isThisMonth = cursor.y === today.y && cursor.m === today.m;

  return (
    <div className="cal-month">
      <div className="cal-month__main">
        <StaleRibbon lastSuccessAt={loadedAt} failing={failed} staleMs={Infinity} />
        <div className="cal-month__bar">
          <button className="cal-month__nav" onClick={() => shift(-1)} aria-label="Previous month">
            <i className="ti ti-chevron-left" aria-hidden="true" />
          </button>
          <span className="cal-month__title">
            {MONTHS[cursor.m]} {cursor.y}
          </span>
          <button className="cal-month__nav" onClick={() => shift(1)} aria-label="Next month">
            <i className="ti ti-chevron-right" aria-hidden="true" />
          </button>
          {!isThisMonth && (
            <button className="cal-month__today" onClick={goToday}>
              Today
            </button>
          )}
          {events === null && <span className="cal-month__state">{failed ? "Couldn't load" : 'Loading…'}</span>}
        </div>
        <div className="cal-grid" role="grid" aria-label={`${MONTHS[cursor.m]} ${cursor.y}`}>
          {WEEKDAYS.map((w) => (
            <div className="cal-grid__dow" key={w} role="columnheader">
              {w}
            </div>
          ))}
          {grid.map((k) => {
            const { m, d } = partsOf(k);
            const list = byDay.get(k) ?? [];
            const cls = [
              'cal-cell',
              m !== cursor.m ? 'cal-cell--out' : '',
              k === todayKey ? 'cal-cell--today' : '',
              k === picked ? 'cal-cell--on' : '',
              k < todayKey ? 'cal-cell--past' : '',
            ].join(' ');
            return (
              <button key={k} className={cls} role="gridcell" onClick={() => setPicked(k)} aria-label={`${d} ${MONTHS[m]}, ${list.length} on`}>
                <span className="cal-cell__num">{d}</span>
                <span className="cal-cell__evs">
                  {list.slice(0, CELL_MAX).map((e) => (
                    <span className="cal-ev" key={`${e.id}-${k}`}>
                      <span className={`cal-ev__dot ${spineOf(e.kind, e.source)}`} />
                      <span className="cal-ev__t">
                        {e.is_datetime && dayOf(new Date(e.starts_at)) === k && (
                          <span className="cal-ev__time">{TIME_FMT.format(new Date(e.starts_at))} </span>
                        )}
                        {e.title}
                      </span>
                    </span>
                  ))}
                  {list.length > CELL_MAX && <span className="cal-ev__more">+{list.length - CELL_MAX} more</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="cal-month__day">
        <div className={`agenda__head ${picked === todayKey ? 'agenda__head--today' : ''}`}>
          <span>{pickedLabel}</span>
          <span className="agenda__rule" />
        </div>
        {pickedEvents.length === 0 ? (
          <div className="agenda__empty">Nothing on</div>
        ) : (
          <EventLines items={pickedEvents.map((e) => itemOf(e, picked, false))} writes={writes} onDeleted={onDeleted} onEdit={onEdit} />
        )}
      </div>
    </div>
  );
}

export function WorkshopCalendar({ writes }: { writes?: CalendarWrites }) {
  const [view, setView] = useState<View>(() =>
    window.matchMedia(MONTH_DEFAULT_QUERY).matches ? 'month' : 'agenda',
  );
  const todayKey = dayOf(new Date());
  // The month view's picked day lives here so a new event starts on it.
  const [picked, setPicked] = useState<string>(todayKey);
  const [adding, setAdding] = useState(false);
  const [reload, setReload] = useState(0);
  const [added, setAdded] = useState<string | null>(null);
  const deleted = (title: string) => {
    setAdded(null);
    setNote(`Deleted “${title}” from your calendar.`);
    setReload((n) => n + 1);
  };
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<EventView | null>(null);

  if (editing && writes) {
    return (
      <div className="agenda">
        <writes.Form
          day={editing.date}
          editing={editing}
          onCancel={() => setEditing(null)}
          onDone={(title) => {
            setEditing(null);
            setAdded(null);
            setNote(`Saved “${title}”.`);
            setReload((n) => n + 1);
          }}
        />
      </div>
    );
  }

  if (adding && writes) {
    return (
      <div className="agenda">
        <writes.Form
          day={view === 'month' && picked >= todayKey ? picked : todayKey}
          onCancel={() => setAdding(false)}
          onDone={(title) => {
            setAdding(false);
            setAdded(title);
            setNote(null);
            setReload((n) => n + 1);
          }}
        />
      </div>
    );
  }

  return (
    <div className="agenda">
      <div className="cal-top">
        <div className="cal-switch" role="tablist" aria-label="Calendar view">
          <button role="tab" aria-selected={view === 'month'} className={view === 'month' ? 'on' : ''} onClick={() => setView('month')}>
            <i className="ti ti-calendar-month" aria-hidden="true" /> Month
          </button>
          <button role="tab" aria-selected={view === 'agenda'} className={view === 'agenda' ? 'on' : ''} onClick={() => setView('agenda')}>
            <i className="ti ti-list" aria-hidden="true" /> Agenda
          </button>
        </div>
        {writes && (
          <button
            className="cal-add"
            onClick={() => {
              setAdded(null);
              setNote(null);
              setAdding(true);
            }}
          >
            <i className="ti ti-plus" aria-hidden="true" /> New event
          </button>
        )}
      </div>
      {added && <div className="cal-added">Added “{added}” to your calendar.</div>}
      {note && <div className="cal-added">{note}</div>}
      {view === 'month' ? (
        <MonthView reload={reload} writes={writes} picked={picked} setPicked={setPicked} onDeleted={deleted} onEdit={setEditing} />
      ) : (
        <AgendaView reload={reload} writes={writes} onDeleted={deleted} onEdit={setEditing} />
      )}
    </div>
  );
}
