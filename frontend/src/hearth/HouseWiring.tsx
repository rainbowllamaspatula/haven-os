/**
 * The Fuse Box's Hearth house circuit (HA overhaul phase 1, 7 Nov 2026).
 *
 * Every Home Assistant entity, by room, with a show/hide tick and a nickname,
 * plus the order the rooms come in. What's ticked is what the Hearth can see
 * AND the only things it may ever control (Jay's per-entity allowlist). HA's
 * noise (camera settings, updaters, voice-satellite knobs, the LED rings,
 * duplicate media twins) starts hidden; the reason is on every row.
 *
 * Phase 4 (7 Nov 2026): HA's own scenes and scripts get their own section,
 * Quick actions: tick the ones that become the Hearth's chips, nickname
 * them (Winding Down starts as "Bedtime"), and order them. Goodnight stays
 * Vale's own big button beside Everything off.
 *
 * Server side: GET /api/fusebox/hearth/house, POST …/save (backend/src/hearth-house.ts),
 * behind the Fuse Box lock. Only Elle's overrides are saved, so a new device
 * follows the defaults until she says otherwise.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { READ_ONLY } from '../this-house';
import { apiUrl } from '../api';
import { useRun } from '../hooks';
import './house.css';

type Row = {
  id: string;
  domain: string;
  name: string;
  deviceClass: string | null;
  state: string;
  area: string | null;
  shown: boolean;
  defaultShown: boolean;
  why: string;
  nickname: string | null;
  defaultNickname: string | null;
  /** A plug the room may switch, and what it would be with nothing saved (this house's own list). */
  tap?: boolean;
  defaultTap?: boolean;
};
type Answer = {
  ok: boolean;
  error?: string;
  locked?: boolean;
  rooms?: string[];
  entities?: Row[];
  /** Every HA scene and script id, in the chips' order (phase 4). */
  actions?: string[];
};
type Edit = { shown: boolean; nickname: string; tap: boolean };

const NO_ROOM = 'No room';
// Phase 4: these are the quick-action chips, listed on their own, not by room.
const isAction = (r: Pick<Row, 'domain'>) => r.domain === 'scene' || r.domain === 'script';
// Rows the room cares about first, then HA's long tail.
const DOMAIN_ORDER = [
  'light', 'media_player', 'vacuum', 'sensor', 'binary_sensor', 'switch', 'alarm_control_panel', 'camera',
];
const domainRank = (d: string) => {
  const i = DOMAIN_ORDER.indexOf(d);
  return i === -1 ? DOMAIN_ORDER.length : i;
};

export function HouseWiring({ onLocked, unlocks }: { onLocked: () => void; unlocks: number }) {
  const [rooms, setRooms] = useState<string[] | null>(null);
  const [savedRooms, setSavedRooms] = useState<string[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [savedActions, setSavedActions] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState('');
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // The Fuse Box hands a fresh onLocked arrow on every render. Held in a ref
  // so call/load stay stable: depending on it re-ran the load effect on each
  // parent render and wiped unsaved edits before Save (Elle, 7 Nov).
  const onLockedRef = useRef(onLocked);
  useEffect(() => {
    onLockedRef.current = onLocked;
  }, [onLocked]);

  const call = useCallback(async (init?: RequestInit): Promise<Answer> => {
    // No init is the load (GET); with one, it is the save.
    const res = await fetch(apiUrl(init ? '/fusebox/hearth/house/save' : '/fusebox/hearth/house'), init);
    const data = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as Answer;
    if (res.status === 401) {
      if (data.locked) onLockedRef.current();
      else if (import.meta.env.PROD) location.reload();
    }
    return data;
  }, []);

  const load = useCallback(async () => {
    setMsg({ ok: true, text: 'Asking the house what it has…' });
    try {
      const d = await call();
      if (!d.ok || !d.entities || !d.rooms) {
        setMsg({ ok: false, text: d.error ?? 'Home Assistant did not answer.' });
        return;
      }
      setRooms(d.rooms);
      setSavedRooms(d.rooms);
      setActions(d.actions ?? []);
      setSavedActions(d.actions ?? []);
      setRows(d.entities);
      setEdits(
        Object.fromEntries(d.entities.map((r) => [r.id, { shown: r.shown, nickname: r.nickname ?? '', tap: !!r.tap }])),
      );
      setMsg(null);
    } catch {
      setMsg({ ok: false, text: 'Home Assistant did not answer.' });
    }
  }, [call]);

  // The Fuse Box keeps this panel mounted behind its lock screen, so unsaved
  // edits survive the lock. The cost: if the lock caught the first load,
  // nothing would ask again. So load on opening, and ask again after an unlock,
  // but only while nothing has loaded, so her edits are never replaced.
  useRun(() => {
    if (rooms === null) void load();
  }, unlocks);

  const dirty =
    (rooms !== null && rooms.join('|') !== savedRooms.join('|')) ||
    actions.join('|') !== savedActions.join('|') ||
    rows.some((r) => {
      const e = edits[r.id];
      return e && (e.shown !== r.shown || e.nickname.trim() !== (r.nickname ?? '') || e.tap !== !!r.tap);
    });

  const save = useCallback(async () => {
    if (!rooms || busy) return;
    setBusy(true);
    setMsg(null);
    // Only what differs from the defaults is stored.
    const entities: Record<string, { shown?: boolean; nickname?: string; tap?: boolean }> = {};
    for (const r of rows) {
      const e = edits[r.id];
      if (!e) continue;
      const out: { shown?: boolean; nickname?: string; tap?: boolean } = {};
      if (e.shown !== r.defaultShown) out.shown = e.shown;
      const nick = e.nickname.trim();
      if (nick && nick !== (r.defaultNickname ?? r.name)) out.nickname = nick;
      if (r.domain === 'switch' && e.tap !== !!r.defaultTap) out.tap = e.tap;
      if (out.shown !== undefined || out.nickname !== undefined || out.tap !== undefined) entities[r.id] = out;
    }
    try {
      const d = await call({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rooms, entities, actions }),
      });
      if (d.ok) {
        await load();
        setMsg({ ok: true, text: 'Saved. The Hearth shows it in a moment.' });
      } else setMsg({ ok: false, text: d.error ?? 'Save failed.' });
    } catch {
      setMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setBusy(false);
    }
  }, [rooms, rows, edits, actions, busy, call, load]);

  const move = (i: number, by: -1 | 1) =>
    setRooms((rs) => {
      if (!rs) return rs;
      const j = i + by;
      if (j < 0 || j >= rs.length) return rs;
      const next = [...rs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  // The chips in order: the saved chips first (the row the Hearth shows;
  // by the SAVED tick so a row doesn't jump mid-edit), then the rest.
  const actionRows = useMemo(() => {
    const byId = new Map(rows.filter(isAction).map((r) => [r.id, r]));
    const ordered = actions.map((id) => byId.get(id)).filter((r): r is Row => !!r);
    return [...ordered.filter((r) => r.shown), ...ordered.filter((r) => !r.shown)];
  }, [rows, actions]);
  // Ticked right now, in chip order: what the arrows move between.
  const chipIds = actions.filter((id) => edits[id]?.shown && rows.some((r) => r.id === id));

  // Swap a chip with the ticked chip before or after it (unticked ones in
  // between don't count: they aren't in the Hearth's row).
  const moveAction = (id: string, by: -1 | 1) => {
    const k = chipIds.indexOf(id);
    const other = chipIds[k + by];
    if (k < 0 || !other) return;
    setActions((as) => {
      const i = as.indexOf(id);
      const j = as.indexOf(other);
      const next = [...as];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };

  const edit = (id: string, patch: Partial<Edit>) =>
    setEdits((all) => ({ ...all, [id]: { ...all[id], ...patch } }));

  // Rows grouped by room, in the room order; rooms with nothing land last.
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (r: Row) =>
      !q ||
      r.name.toLowerCase().includes(q) ||
      r.id.includes(q) ||
      (edits[r.id]?.nickname ?? '').toLowerCase().includes(q);
    const order = [...(rooms ?? []), NO_ROOM];
    return order.map((room) => {
      const all = rows
        .filter((r) => !isAction(r) && (r.area ?? NO_ROOM) === room)
        .sort(
          (a, b) =>
            // By the SAVED state, so a row doesn't jump away mid-tick.
            Number(b.shown) - Number(a.shown) ||
            domainRank(a.domain) - domainRank(b.domain) ||
            a.name.localeCompare(b.name),
        );
      const shownCount = all.filter((r) => edits[r.id]?.shown).length;
      const visible = all.filter((r) => (showHidden || edits[r.id]?.shown) && match(r));
      return { room, all, shownCount, visible };
    });
  }, [rows, rooms, edits, showHidden, query]);

  const totalShown = rows.filter((r) => edits[r.id]?.shown).length;

  return (
    <div className="hw">
      {rooms && (
        <section className="hw__section">
          <h3 className="hw__h">Room order</h3>
          <p className="hw__note">
            Home Assistant's rooms, in the order the Hearth shows them. A new room joins at the end.
          </p>
          <ul className="hw__list">
            {rooms.map((r, i) => (
              <li className="hw__room" key={r}>
                <span className="hw__roomname">{r}</span>
                <button
                  className="fusebox__keybtn hw__arrow"
                  aria-label={`Move ${r} up`}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <i className="ti ti-arrow-up" aria-hidden="true" />
                </button>
                <button
                  className="fusebox__keybtn hw__arrow"
                  aria-label={`Move ${r} down`}
                  disabled={i === rooms.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <i className="ti ti-arrow-down" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {actionRows.length > 0 && (
        <section className="hw__section">
          <h3 className="hw__h">Quick actions</h3>
          <p className="hw__note">
            Home Assistant's own scenes and scripts. Tick the ones you want as buttons in the Hearth, in
            this order. Only a ticked one can be run from there. A nickname changes the button, not Home
            Assistant. Goodnight keeps its own big button.
          </p>
          {actionRows.map((r) => {
            const e = edits[r.id] ?? { shown: r.shown, nickname: '', tap: !!r.tap };
            const label = e.nickname.trim() || r.defaultNickname || r.name;
            const changed = e.shown !== r.shown || e.nickname.trim() !== (r.nickname ?? '');
            const pos = chipIds.indexOf(r.id);
            return (
              <div className={`hw__ent ${e.shown ? '' : 'hw__ent--hidden'}`} key={r.id}>
                <input
                  type="checkbox"
                  className="hw__check"
                  aria-label={`Show ${label} as a button`}
                  checked={e.shown}
                  onChange={(ev) => edit(r.id, { shown: ev.target.checked })}
                />
                <div className="hw__entname">
                  {label}
                  {label !== r.name ? <span className="hw__entmeta"> ({r.name})</span> : null}
                  {changed ? <span className="hw__changed"> · unsaved</span> : null}
                </div>
                <div className="hw__entmeta">
                  {r.domain === 'scene' ? 'Scene' : 'Script'} · {r.id} · {r.defaultShown ? 'a button' : 'hidden'} by
                  default{r.defaultShown ? '' : `: ${r.why}`}
                </div>
                {e.shown && (
                  <div className="hw__row">
                    <input
                      className="fusebox__keyinput hw__nick"
                      placeholder={`Nickname (${r.defaultNickname ?? r.name})`}
                      maxLength={40}
                      value={e.nickname}
                      onChange={(ev) => edit(r.id, { nickname: ev.target.value })}
                    />
                    <button
                      className="fusebox__keybtn hw__arrow"
                      aria-label={`Move ${label} earlier`}
                      disabled={pos <= 0}
                      onClick={() => moveAction(r.id, -1)}
                    >
                      <i className="ti ti-arrow-up" aria-hidden="true" />
                    </button>
                    <button
                      className="fusebox__keybtn hw__arrow"
                      aria-label={`Move ${label} later`}
                      disabled={pos === -1 || pos === chipIds.length - 1}
                      onClick={() => moveAction(r.id, 1)}
                    >
                      <i className="ti ti-arrow-down" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {rows.length > 0 && (
        <section className="hw__section">
          <h3 className="hw__h">What the Hearth sees</h3>
          <p className="hw__note">
            {totalShown} of {rows.length} shown. Tick what you want to see in the Hearth. Only a ticked light, speaker or
            vacuum can be controlled from there. {READ_ONLY} can be seen but not controlled, unless you allow a plug below.
            A nickname is only used in the Hearth.
          </p>
          <div className="hw__row">
            <input
              className="fusebox__keyinput"
              placeholder="Find a device"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <label className="hw__row">
              <input
                type="checkbox"
                className="hw__check"
                checked={showHidden}
                onChange={(e) => setShowHidden(e.target.checked)}
              />
              Show the hidden ones too
            </label>
          </div>
        </section>
      )}

      {groups
        .filter((g) => g.all.length > 0)
        .map((g) => {
          const isFolded = folded[g.room] === true;
          return (
            <div className="hw__group" key={g.room}>
              <button
                className="hw__grouphead"
                aria-expanded={!isFolded}
                onClick={() => setFolded((f) => ({ ...f, [g.room]: !isFolded }))}
              >
                <span>{g.room}</span>
                <span className="hw__groupmeta">
                  {g.shownCount} shown · {g.all.length - g.shownCount} hidden{' '}
                  <i className={`ti ${isFolded ? 'ti-chevron-right' : 'ti-chevron-down'}`} aria-hidden="true" />
                </span>
              </button>
              {!isFolded &&
                g.visible.map((r) => {
                  const e = edits[r.id] ?? { shown: r.shown, nickname: '', tap: !!r.tap };
                  const label = e.nickname.trim() || r.defaultNickname || r.name;
                  const changed = e.shown !== r.shown || e.nickname.trim() !== (r.nickname ?? '') || e.tap !== !!r.tap;
                  return (
                    <div className={`hw__ent ${e.shown ? '' : 'hw__ent--hidden'}`} key={r.id}>
                      <input
                        type="checkbox"
                        className="hw__check"
                        aria-label={`Show ${label}`}
                        checked={e.shown}
                        onChange={(ev) => edit(r.id, { shown: ev.target.checked })}
                      />
                      <div className="hw__entname">
                        {label}
                        {label !== r.name ? <span className="hw__entmeta"> ({r.name})</span> : null}
                        {changed ? <span className="hw__changed"> · unsaved</span> : null}
                      </div>
                      <div className="hw__entmeta">
                        {r.id} · {r.state} · {r.defaultShown ? 'shown' : 'hidden'} by default: {r.why}
                      </div>
                      {e.shown && (
                        <input
                          className="fusebox__keyinput hw__nick"
                          placeholder={`Nickname (${r.defaultNickname ?? r.name})`}
                          maxLength={40}
                          value={e.nickname}
                          onChange={(ev) => edit(r.id, { nickname: ev.target.value })}
                        />
                      )}
                      {e.shown && r.domain === 'switch' && (
                        <label className="hw__tap">
                          <input type="checkbox" checked={e.tap} onChange={(ev) => edit(r.id, { tap: ev.target.checked })} /> The room may switch it on and off
                        </label>
                      )}
                    </div>
                  );
                })}
            </div>
          );
        })}

      {(rooms || msg) && (
        <div className="hw__save">
          {rooms && (
            <button className="fusebox__keybtn fusebox__keybtn--primary" disabled={busy || !dirty} onClick={() => void save()}>
              {busy ? 'Saving…' : dirty ? 'Save the house' : 'Saved'}
            </button>
          )}
          {!rooms && msg && !msg.ok && (
            <button className="fusebox__keybtn" onClick={() => void load()}>
              Try again
            </button>
          )}
          {msg && <div className={`fusebox__keynote ${msg.ok ? '' : 'fusebox__keynote--bad'}`}>{msg.text}</div>}
        </div>
      )}
    </div>
  );
}
