/**
 * The Noticeboard (17 Oct 2026) — today at a glance, where the house opens
 * for now. One read (GET /api/noticeboard) brings the whole board: Jay's
 * pinned note, today's events and tasks, lunch and dinner, the shopping
 * count and the latest Journal entry. Each section stands on its own, so
 * one source being down never blanks the rest.
 *
 * A doorway, not a second copy: every card taps through to its own room.
 * Read-only, apart from tapping the note to mark it seen and the Kitchen's
 * quick button (18 Oct 2026), which posts to the Kitchen's own
 * /api/kitchen/pepsi so the pantry count stays the one source of truth.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { kitchenPost } from './kitchen/data';
import { agoLabel, useReadSequence, useVisiblePoll } from './hooks';
import './noticeboard.css';
import { KITCHEN_WORDS, NOTICEBOARD_WORDS } from './this-house';
import { useIdentity } from './identity';

// Mirrors backend/src/noticeboard.ts getNoticeboard().
type Note = { id: string; body: string; author: 'chatjay' | 'vosjay'; pinned_at: string; seen: boolean };
type BoardTask = { id: string; title: string; due_date: string | null; due_time: string | null; overdue: boolean; tags: string[] };
type BoardEvent = { id: number; title: string; time: string | null; kind: string; source: string; course: string | null };
type Idea = { recipe_id: string; name: string; pace_words: string; why: string };
type Meal = {
  planned: { name: string; pace_words: string; ready: boolean; note: string; extras: string[] } | null;
  eaten: string[];
  ideas: Idea[];
};
type Board = {
  today: string;
  today_words: string;
  note: Note | null;
  note_ok: boolean;
  /** null in a house where no room keeps tasks; the same for the journal. */
  tasks: { ok: boolean; items: BoardTask[]; counts: { today: number; overdue: number } } | null;
  events: { ok: boolean; items: BoardEvent[] };
  /** null in a house with no Kitchen; the same for the shopping list. */
  meals: { ok: boolean; lunch: Meal | null; dinner: Meal | null; next: 'lunch' | 'dinner' | null } | null;
  pepsi: { name: string; quantity: number | null } | null;
  shopping: { ok: boolean; count: number | null } | null;
  journal: {
    ok: boolean;
    stale: boolean;
    latest: { id: string; title: string; dayLabel: string | null; date: string; excerpt: string; author: string } | null;
  } | null;
};

/** Where a card leads: a room, and in the Workshop, which tool. */
export type OpenRoom = (room: string, tool?: string, journalId?: string) => void;

const POLL_MS = 60_000;
// The companion's hand is the same face at any length (1 Dec 2026); a
// longer note just sits a size smaller so a paragraph still fits the card.
const SHORT_NOTE = 60;
const isShortNote = (body: string) => body.length <= SHORT_NOTE && !body.includes('\n');

const SOURCE_WORDS: Record<string, string> = {
  gcal: 'Calendar',
  lessons: 'Lesson',
  assessments: 'Assessment',
  events: 'School',
  birthdays: 'Birthday',
  tasks_school: 'School task',
};

function eventSource(e: BoardEvent): string {
  const src = SOURCE_WORDS[e.source] ?? e.source;
  return e.course && (e.kind === 'lesson' || e.kind === 'assessment') ? `${src} · ${e.course}` : src;
}

function taskWhen(t: BoardTask): string {
  const time = t.due_time ? t.due_time.slice(0, 5) : null;
  if (t.overdue && t.due_date) {
    const [y, m, d] = t.due_date.split('-').map(Number);
    const day = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    return `was due ${day}`;
  }
  return time ?? 'today';
}

/** A tappable block that holds block content (lists, paragraphs) — which a <button> can't. */
function Tap({ className, onTap, label, children }: { className: string; onTap: () => void; label?: string; children: ReactNode }) {
  return (
    <div
      className={className}
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={onTap}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onTap();
        }
      }}
    >
      {children}
    </div>
  );
}

function Unavailable({ what }: { what: string }) {
  return <p className="nb__quiet">{what} isn't answering just now.</p>;
}

function MealRow({ slot, meal, next }: { slot: 'lunch' | 'dinner'; meal: Meal; next: boolean }) {
  const label = slot === 'lunch' ? 'Lunch' : 'Dinner';
  return (
    <div className={`nb__meal ${next ? 'nb__meal--next' : ''}`}>
      <div className="nb__mealhead">
        <span className="nb__label">{label}</span>
        {next && <span className="nb__pill">Up next</span>}
      </div>
      {meal.eaten.length > 0 ? (
        <p className="nb__mealname">
          <span className="nb__quietinline">Had </span>
          {meal.eaten.join(', ')}
        </p>
      ) : meal.planned ? (
        <>
          <p className="nb__mealname">
            {meal.planned.name}
            {meal.planned.extras.length > 0 && <span className="nb__quietinline"> + {meal.planned.extras.join(' + ')}</span>}
          </p>
          <p className="nb__sub">
            {meal.planned.pace_words}
            {!meal.planned.ready && ' · something is missing'}
          </p>
        </>
      ) : (
        <>
          <p className="nb__mealname nb__mealname--none">Nothing planned</p>
          {meal.ideas.length > 0 && (
            <ul className="nb__ideas">
              {meal.ideas.map((i) => (
                <li key={i.recipe_id}>
                  {i.name} <span className="nb__quietinline">· {i.pace_words}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export function Noticeboard({ active, onOpen }: { active: boolean; onOpen: OpenRoom }) {
  const companion = useIdentity().companion_name;
  const [board, setBoard] = useState<Board | null>(null);
  const [failed, setFailed] = useState(false);
  const seq = useReadSequence();

  const load = useCallback(async () => {
    const s = seq.begin();
    try {
      const res = await api('/noticeboard');
      const data = await res.json();
      if (!seq.isCurrent(s)) return true;
      if (!data?.ok) throw new Error(data?.error ?? 'The board did not load.');
      setBoard(data as Board);
      setFailed(false);
      return true;
    } catch {
      if (seq.isCurrent(s)) setFailed(true);
      return false;
    }
  }, [seq]);

  const { lastSuccessAt } = useVisiblePoll(load, POLL_MS, active);

  // Tapping the note marks it seen; it stays up, quieter, until a new one.
  const seeNote = useCallback(() => {
    const note = board?.note;
    if (!note || note.seen) return;
    setBoard((b) => (b && b.note ? { ...b, note: { ...b.note, seen: true } } : b));
    api('/noticeboard/note/seen', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: note.id }),
    }).catch((err) => console.error('Failed to mark the note seen:', err));
  }, [board]);

  // The Kitchen's quick button, here too. One tap, one down, and a
  // second tap waits until the first has landed.
  const [pepsiBusy, setPepsiBusy] = useState(false);
  const [pepsiSaid, setPepsiSaid] = useState<string | null>(null);
  const drankPepsi = useCallback(async () => {
    if (pepsiBusy || !board?.pepsi) return;
    setPepsiBusy(true);
    try {
      await kitchenPost('pepsi', {});
      setPepsiSaid(`One down. ${Math.max(0, (board.pepsi.quantity ?? 0) - 1)} left.`);
      await load();
    } catch (e) {
      setPepsiSaid((e as Error).message);
    } finally {
      setPepsiBusy(false);
    }
  }, [board, pepsiBusy, load]);

  useEffect(() => {
    if (!pepsiSaid) return;
    const t = window.setTimeout(() => setPepsiSaid(null), 4000);
    return () => window.clearTimeout(t);
  }, [pepsiSaid]);

  if (!board) {
    return (
      <div className="nb">
        <div className="nb__body">
          {failed ? (
            <div className="nb__quiet" role="status">
              <p>The Noticeboard isn't answering just now.</p>
              <button className="lr-retry" onClick={() => void load()}>
                Try again
              </button>
            </div>
          ) : (
            <p className="nb__quiet">Reading the board…</p>
          )}
        </div>
      </div>
    );
  }

  const { note, tasks, events, meals, shopping, journal } = board;
  const overdue = tasks?.items.filter((t) => t.overdue) ?? [];
  const dueToday = tasks?.items.filter((t) => !t.overdue) ?? [];
  const taskCount = [
    tasks?.counts.overdue ? `${tasks.counts.overdue} overdue` : null,
    tasks?.counts.today ? `${tasks.counts.today} today` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="nb">
      <div className="nb__body">
        {failed && (
          <div className="room-stale" role="status">
            <i className="ti ti-cloud-off" aria-hidden="true" />
            The board isn't refreshing — this is the copy from {lastSuccessAt ? agoLabel(lastSuccessAt) : 'earlier'}.
          </div>
        )}

        <header className="nb__head">
          <div className="nb__headtext">
            <p className="nb__cap">{board.today_words}</p>
            <h1 className="nb__title">Today</h1>
          </div>
          {board.pepsi && (
            <button
              className="kt__pepsi nb__pepsi"
              onClick={() => void drankPepsi()}
              disabled={pepsiBusy}
              title={`Takes one ${board.pepsi.name} out of the pantry`}
            >
              <i className="ti ti-bottle" aria-hidden="true" /> {KITCHEN_WORDS.quickButton(board.pepsi.name)} <small>{board.pepsi.quantity ?? 0}</small>
            </button>
          )}
        </header>
        {pepsiSaid && (
          <p className="nb__said" role="status">
            {pepsiSaid}
          </p>
        )}

        <div className="nb__grid">
          {note && (
            <Tap
              className={`nb__note ${note.seen ? 'nb__note--seen' : ''}`}
              onTap={seeNote}
              label={note.seen ? undefined : `A new note from ${companion}. Tap to mark it seen.`}
            >
              <i className="ti ti-pin nb__pin" aria-hidden="true" />
              <p data-writer="jay" data-hand="text" className={`nb__notebody ${isShortNote(note.body) ? '' : 'nb__notebody--long'}`}>{note.body}</p>
              <p className="nb__notesign">
                {companion} · {agoLabel(Date.parse(note.pinned_at))}
                {!note.seen && <span className="nb__new">new</span>}
              </p>
            </Tap>
          )}

          {/* Today: events, then tasks. */}
          <section className="nb__card nb__card--today">
            <button className="nb__cardhead" onClick={() => onOpen('workshop', 'Calendar')}>
              <span className="nb__h">
                <i className="ti ti-calendar" aria-hidden="true" /> On today
              </span>
              <i className="ti ti-chevron-right nb__chev" aria-hidden="true" />
            </button>
            {!events.ok ? (
              <Unavailable what="The calendar" />
            ) : events.items.length === 0 ? (
              <p className="nb__quiet">Nothing on the calendar.</p>
            ) : (
              <ul className="nb__list">
                {events.items.map((e) => (
                  <li key={e.id}>
                    <button className="nb__row" onClick={() => onOpen('workshop', 'Calendar')}>
                      <span className="nb__time">{e.time ?? 'all day'}</span>
                      <span className="nb__rowtext">
                        <span className="nb__rowtitle">{e.title}</span>
                        <span className="nb__sub">{eventSource(e)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {tasks && (
              <>
                <button className="nb__cardhead nb__cardhead--sub" onClick={() => onOpen('workshop', NOTICEBOARD_WORDS.tasksTool)}>
                  <span className="nb__h">
                    <i className="ti ti-checkbox" aria-hidden="true" /> Tasks
                    {taskCount && <span className={`nb__count ${tasks.counts.overdue ? 'nb__count--late' : ''}`}>{taskCount}</span>}
                  </span>
                  <i className="ti ti-chevron-right nb__chev" aria-hidden="true" />
                </button>
                {!tasks.ok ? (
                  <Unavailable what="The task list" />
                ) : tasks.items.length === 0 ? (
                  <p className="nb__quiet">No tasks due today.</p>
                ) : (
                  <ul className="nb__list">
                    {[...overdue, ...dueToday].map((t) => (
                      <li key={t.id}>
                        <button className="nb__row" onClick={() => onOpen('workshop', NOTICEBOARD_WORDS.tasksTool)}>
                          <span className={`nb__time ${t.overdue ? 'nb__time--late' : ''}`}>{t.overdue ? 'overdue' : taskWhen(t)}</span>
                          <span className="nb__rowtext">
                            <span className="nb__rowtitle">{t.title}</span>
                            {t.overdue && <span className="nb__sub">{taskWhen(t)}</span>}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>

          <div className="nb__stack">
            {/* Meals: lunch and dinner, the upcoming one lifted. */}
            {meals && (
            <section className="nb__card">
              <button className="nb__cardhead" onClick={() => onOpen('kitchen')}>
                <span className="nb__h">
                  <i className="ti ti-tools-kitchen-2" aria-hidden="true" /> Meals
                </span>
                <i className="ti ti-chevron-right nb__chev" aria-hidden="true" />
              </button>
              {!meals.ok || !meals.lunch || !meals.dinner ? (
                <Unavailable what="The Kitchen" />
              ) : (
                <Tap className="nb__meals" onTap={() => onOpen('kitchen')}>
                  <MealRow slot="lunch" meal={meals.lunch} next={meals.next === 'lunch'} />
                  <MealRow slot="dinner" meal={meals.dinner} next={meals.next === 'dinner'} />
                </Tap>
              )}
            </section>
            )}

            {/* Shopping: only the count. */}
            {shopping && (
            <button className="nb__card nb__card--tap nb__shop" onClick={() => onOpen('kitchen')}>
              <span className="nb__h">
                <i className="ti ti-shopping-cart" aria-hidden="true" />
                {!shopping.ok || shopping.count === null
                  ? 'The shopping list isn’t answering'
                  : shopping.count === 0
                    ? 'Nothing on the list'
                    : `${shopping.count} on the list`}
              </span>
              <i className="ti ti-chevron-right nb__chev" aria-hidden="true" />
            </button>
            )}

            {/* The latest Journal entry. */}
            {journal && (
              <section className="nb__card">
                <button
                  className="nb__cardhead"
                  onClick={() => onOpen('workshop', NOTICEBOARD_WORDS.journalTool, journal.latest?.id)}
                >
                  <span className="nb__h">
                    <i className="ti ti-notebook" aria-hidden="true" /> Latest in the Journal
                  </span>
                  <i className="ti ti-chevron-right nb__chev" aria-hidden="true" />
                </button>
                {!journal.ok ? (
                  <Unavailable what={NOTICEBOARD_WORDS.journalSource} />
                ) : !journal.latest ? (
                  <p className="nb__quiet">No entries yet.</p>
                ) : (
                  <button className="nb__journal" onClick={() => onOpen('workshop', NOTICEBOARD_WORDS.journalTool, journal.latest!.id)}>
                    {journal.stale && <span className="nb__sub">From the last copy — {NOTICEBOARD_WORDS.journalSource.replace(/^The /, 'the ')} isn't answering.</span>}
                    <span className="nb__rowtitle">{journal.latest.title}</span>
                    {journal.latest.dayLabel && <span className="nb__sub">Day {journal.latest.dayLabel}</span>}
                    {journal.latest.excerpt && <span className="nb__excerpt">{journal.latest.excerpt}</span>}
                  </button>
                )}
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
