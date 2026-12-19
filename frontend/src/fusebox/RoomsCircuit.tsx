/** The Rooms page: every room Haven has, and which of them this house does. */
import { useState } from 'react';
import { HOUSE_ROOMS } from '../../../shared/house-rooms';
import { KEY_HELP } from '../setup/keyHelp';
import { useOnLeave, useRun } from '../hooks';
import { HouseNeeds } from './HouseNeeds';
import { loadWaiting, setHouseRooms, type Needs } from './house';
import { fbFetch, type CircuitProps } from './shared';

export function RoomsCircuit({ open, ready, onBack }: CircuitProps) {
  const [here, setHere] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [needs, setNeeds] = useState<Needs | null>(null);
  /** What's been done since the page was loaded. The drawer is the app's, and catches up on a reload. */
  const [done, setDone] = useState<string | null>(null);

  /** Asks, and takes the answer: every one of these routes says which rooms are in. */
  const ask = async (path: string, init?: RequestInit): Promise<boolean> => {
    setErr(null);
    setNeeds(null);
    try {
      const d = await (await fbFetch(path, init)).json();
      if (d.ok) {
        setHere(d.here);
        if (init) setHouseRooms(['front_room', ...d.here]);
        return true;
      }
      if (d.needs) setNeeds(d.needs);
      else setErr(d.error ?? 'The house is not answering.');
    } catch {
      setErr('The house is not answering.');
    }
    return false;
  };
  useRun(() => void ask('/fusebox/rooms'), open && ready ? 'open' : null);
  useOnLeave(open, () => {
    setErr(null);
    setNeeds(null);
  });

  const change = async (room: (typeof HOUSE_ROOMS)[number], what: 'add' | 'remove') => {
    setBusy(room.id);
    setDone(null);
    if (await ask(`/fusebox/rooms/${room.id}/${what}`, { method: 'POST' })) {
      const key = (await loadWaiting()).find((a) => a.rooms.includes(room.id) && KEY_HELP[a.id]);
      const needsKey = key ? ` Its ${KEY_HELP[key.id].name} key is waiting for you on the Keys page.` : '';
      setDone(what === 'add' ? `${room.name} is in.${needsKey}` : `${room.name} is out. Everything in it is kept, for if you add it back.`);
    }
    setBusy(null);
  };

  if (!open) return null;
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
      {needs === 'paste' && <HouseNeeds />}
      {done && (
        <div className="fusebox__houserow" role="status">
          <p>{done} Reload and your drawer will match.</p>
          <button className="fusebox__keybtn fusebox__keybtn--primary" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      )}
      {!here && !err && <div className="fusebox__checking">Looking round the house…</div>}

      {here && (
        <>
          <p className="fusebox__housenote">
            The Front Room is always here. The rest are up to you. Taking a room out of the drawer keeps everything in it.
          </p>
          <ul className="fusebox__rooms">
            {HOUSE_ROOMS.map((room) => {
              const isIn = here.includes(room.id);
              return (
                <li key={room.id} className={isIn ? 'fusebox__room fusebox__room--in' : 'fusebox__room'}>
                  <i className={`ti ${room.icon}`} aria-hidden="true" />
                  <div>
                    <div className="fusebox__roomname">{room.name}</div>
                    <p>{room.what}</p>
                    <p className="fusebox__roomneeds">{room.needs}</p>
                  </div>
                  <button
                    className={`fusebox__housebtn ${isIn ? 'fusebox__housebtn--quiet' : ''}`}
                    disabled={busy !== null}
                    aria-label={`${isIn ? 'Remove' : 'Add'} ${room.name}`}
                    onClick={() => void change(room, isIn ? 'remove' : 'add')}
                  >
                    {busy === room.id ? (isIn ? 'Removing…' : 'Adding…') : isIn ? 'Remove' : 'Add'}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
