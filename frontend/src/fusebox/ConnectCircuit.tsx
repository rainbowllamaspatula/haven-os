/**
 * The Connected apps page: the door Claude's app comes in by. It's shut until the owner
 * opens it, and shares only what's ticked here (backend/src/connect-door.ts).
 * Every switch is kept as soon as it's pressed.
 */
import { useState } from 'react';
import { copyText } from '../copyText';
import { useOnLeave, useRun } from '../hooks';
import { fbFetch, type CircuitProps } from './shared';

type Shareable = { id: string; name: string; icon: string; what: string; changes: string; shared: boolean };
type Topic = { id: string; what: string; shared: boolean };
type Door = { address: string; on: boolean; change: boolean; rooms: Shareable[]; topics: Topic[] };

const ticked = (list: { id: string; shared: boolean }[]) => list.filter((x) => x.shared).map((x) => x.id);
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export function ConnectCircuit({ open, ready, onBack }: CircuitProps) {
  const [door, setDoor] = useState<Door | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  /** Disconnecting asks to be pressed twice. */
  const [armed, setArmed] = useState(false);
  const [gone, setGone] = useState(false);

  /** Asks, and takes the answer: every one of these routes says how the door is now. */
  const ask = async (path: string, body?: unknown): Promise<boolean> => {
    setErr(null);
    setGone(false);
    setArmed(false);
    try {
      const init = body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
      const d = await (await fbFetch(path, init)).json();
      if (d.ok) {
        setDoor(d);
        return true;
      }
      setErr(d.error ?? 'The house is not answering.');
    } catch {
      setErr('The house is not answering.');
    }
    return false;
  };
  useRun(() => void ask('/fusebox/connect'), open && ready ? 'open' : null);
  useOnLeave(open, () => {
    setErr(null);
    setCopied(null);
    setArmed(false);
    setGone(false);
  });

  const save = async (next: Door) => {
    setBusy(true);
    await ask('/fusebox/connect/save', { on: next.on, change: next.change, rooms: ticked(next.rooms), topics: ticked(next.topics) });
    setBusy(false);
  };
  const disconnect = async () => {
    if (!armed) return setArmed(true);
    setBusy(true);
    if (await ask('/fusebox/connect/disconnect', {})) setGone(true);
    setBusy(false);
  };

  if (!open) return null;
  const nothing = door !== null && ![...door.rooms, ...door.topics].some((x) => x.shared);
  return (
    <div className="fusebox__house">
      <button className="fusebox__back" onClick={onBack}>
        <i className="ti ti-arrow-left" aria-hidden="true" /> board
      </button>

      {err && (
        <div className="fusebox__keyserr" role="alert">
          {err}
        </div>
      )}
      {!door && !err && <div className="fusebox__checking">Looking at the door…</div>}

      {door && (
        <>
          <p className="fusebox__housenote">
            Let the Claude app look things up in your house. Ask it what&apos;s for dinner, and it can check your Kitchen. It
            only sees what you tick here. It never sees your chats.
          </p>
          <label className="fusebox__switchrow">
            <input type="checkbox" checked={door.on} disabled={busy} onChange={(e) => void save({ ...door, on: e.target.checked })} />
            <span>
              <b>Let Claude in</b>
              <small>{door.on ? 'On. Switch it off and nothing can get in.' : 'Off. Nothing can get in.'}</small>
            </span>
          </label>

          <div className="fusebox__seclabel">What it can see</div>
          <p className="fusebox__housenote">What Claude looks up goes to Anthropic, the company that makes it, as part of your chat there.</p>
          {door.rooms.length === 0 && <p className="fusebox__housenote">None of the rooms you have can be shared yet.</p>}
          {door.rooms.map((room) => (
            <label key={room.id} className="fusebox__switchrow">
              <input
                type="checkbox"
                checked={room.shared}
                disabled={busy}
                onChange={(e) => void save({ ...door, rooms: door.rooms.map((r) => (r.id === room.id ? { ...r, shared: e.target.checked } : r)) })}
              />
              <span>
                <b>{room.name}</b>
                <small>{room.what}</small>
                {door.change && room.shared && <small>It can also: {room.changes.charAt(0).toLowerCase() + room.changes.slice(1)}</small>}
              </span>
            </label>
          ))}

          <div className="fusebox__seclabel">Your companion&apos;s memories</div>
          <p className="fusebox__housenote">
            Claude can read what your companion remembers, one topic at a time. The topics are the categories on your Memories
            page. It can never add, change or delete a memory.
          </p>
          <p className="fusebox__warn">
            <b>Memories can be very personal, and some are about other people.</b> What Claude reads goes to Anthropic and stays in
            your chat there. Unticking a topic stops it reading more, but can&apos;t take back what it has read.
          </p>
          <div className="fusebox__topics">
            {door.topics.map((topic) => (
              <label key={topic.id} className="fusebox__switchrow">
                <input
                  type="checkbox"
                  checked={topic.shared}
                  disabled={busy}
                  onChange={(e) => void save({ ...door, topics: door.topics.map((t) => (t.id === topic.id ? { ...t, shared: e.target.checked } : t)) })}
                />
                <span>
                  <b>{capital(topic.id)}</b>
                  <small>{topic.what}</small>
                </span>
              </label>
            ))}
          </div>
          <p className="fusebox__housenote">Archived, resolved and roleplay memories always stay home, whatever you tick.</p>

          <div className="fusebox__seclabel">What it can do</div>
          <label className="fusebox__switchrow">
            <input type="checkbox" checked={door.change} disabled={busy} onChange={(e) => void save({ ...door, change: e.target.checked })} />
            <span>
              <b>Let it change things too</b>
              <small>
                {door.change
                  ? 'On. It can add and change things in the rooms you ticked. Memories it can only read.'
                  : 'Off. It can look, but it can’t change anything.'}
              </small>
            </span>
          </label>

          {door.on && (
            <>
              <div className="fusebox__seclabel">Connect Claude</div>
              {nothing && <p className="fusebox__housenote">Tick at least one thing first, so there&apos;s something to see.</p>}
              <div className="fusebox__houserow">
                <code className="fusebox__address">{door.address}</code>
                <button
                  className="fusebox__keybtn fusebox__keybtn--primary"
                  onClick={() => void copyText(door.address).then((ok) => setCopied(ok ? 'copied' : 'failed'))}
                >
                  <span aria-live="polite">{copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Couldn’t copy' : 'Copy'}</span>
                </button>
              </div>
              <div className="fusebox__needs">
                <ol>
                  <li>Copy your house&apos;s address, above.</li>
                  <li>
                    Open{' '}
                    <a href="https://claude.ai/customize/connectors" target="_blank" rel="noreferrer">
                      Connectors in Claude
                    </a>
                    .
                  </li>
                  <li>
                    Press <b>Add</b>, then <b>Add custom connector</b>. Paste the address, and follow the steps.
                  </li>
                  <li>
                    Press <b>Connect</b>. Your house asks for its password. Type the one you use to open Haven.
                  </li>
                </ol>
                <p className="fusebox__small">
                  After that it works in the Claude app on your phone too. Claude&apos;s free plan allows one connector of your own.
                </p>
              </div>
            </>
          )}

          <div className="fusebox__seclabel">Disconnect</div>
          <p className="fusebox__housenote">
            This disconnects every app at once. To come back, an app needs your house password again. Switching the door off only
            pauses them.
          </p>
          {gone && (
            <p className="fusebox__housenote" role="status">
              Done. Every app is disconnected.
            </p>
          )}
          <button className={`fusebox__housebtn fusebox__disconnect ${armed ? 'fusebox__keybtn--armed' : 'fusebox__housebtn--quiet'}`} disabled={busy} onClick={() => void disconnect()}>
            {armed ? 'Press again to disconnect' : 'Disconnect everything'}
          </button>
        </>
      )}
    </div>
  );
}
