/**
 * The drawer's line when a newer Haven is out, under the Fuse Box
 * (this-house.ts hands it to the drawer). On a computer it opens the Updates
 * page; a phone is told where to go, since the Fuse Box is computer-only.
 * Its stylesheet comes in with this-house.ts, in the house's own place in the order.
 */
import { useCallback, useState } from 'react';
import { api } from './api';
import { useVisiblePoll } from './hooks';
import { drawerVersion, useGoing } from './updateState';

/** Half an hour: a release is news, not an alarm. The Worker asks GitHub at most every ten minutes. */
const EVERY_MS = 30 * 60_000;

export function UpdateNotice({ onOpen }: { onOpen: ((view: string) => void) | null }) {
  const [heard, setHeard] = useState<string | null>(null);
  const going = useGoing();
  const ready = drawerVersion(heard, going);
  const onItsWay = going.building === ready;
  const look = useCallback(async () => {
    try {
      const d = await (await api('/house/update')).json();
      setHeard(d?.ok && typeof d.ready === 'string' ? d.ready : null);
      return true;
    } catch {
      return false;
    }
  }, []);
  useVisiblePoll(look, EVERY_MS, true);

  if (!ready) return null;
  if (!onOpen) {
    return (
      <div className="drawer__update drawer__update--phone" role="status">
        <i className="ti ti-sparkles" aria-hidden="true" />
        <span>
          {onItsWay ? `Haven ${ready} is on its way.` : `Haven ${ready} is ready. Update it from the Fuse Box, on a computer.`}
        </span>
      </div>
    );
  }
  return (
    <button className="room room--live drawer__update" onClick={() => onOpen('updates')}>
      <i className="ti ti-sparkles" aria-hidden="true" />
      Haven {ready} is {onItsWay ? 'on its way' : 'ready'}
    </button>
  );
}
