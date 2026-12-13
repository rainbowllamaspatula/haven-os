/**
 * A screen whose code is fetched the first time it's opened (Wave 6, item 5).
 *
 * The code for every room used to arrive with the app, so the phone fetched
 * and read all of it before showing the first one. Now a room's code comes
 * when the room is first opened. Installed, it comes from the app's own cache
 * on the device, so this works offline (all but the Fuse Box's, which is a
 * desktop panel and isn't kept on the phone).
 *
 * If the code can't be fetched, the room says so and offers Try again, and the
 * rest of the app carries on. There are two ways that happens: no signal and
 * nothing cached, or the app was updated while it was open, and the old code
 * isn't there any more. Trying again can't fix the second, so then it offers to
 * reload the app. It never reloads by itself: she may have something
 * half-written in another room.
 *
 * This is only for code that won't load. A room that crashes while it's open
 * is a different thing, and isn't caught here.
 */
import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import type { Loader } from './loadOnce.ts';

/** Has the app been updated since this page opened? The page the server sends now would start from a different file. */
async function updatedSince(): Promise<boolean> {
  const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
  if (!mine || !navigator.onLine) return false;
  try {
    const page = await fetch('/', { cache: 'no-store', headers: { Accept: 'text/html' } });
    return page.ok && !(await page.text()).includes(new URL(mine.src).pathname);
  } catch {
    return false;
  }
}

export function OnDemand<P>({
  name,
  loader,
  reloadTo,
  children,
}: {
  /** What to call it when it won't open: "The Kitchen". */
  name: string;
  loader: Loader<ComponentType<P>>;
  /** Where a reload should land: the room's `?room=` name, if it has one. */
  reloadTo?: string;
  children: (Screen: ComponentType<P>) => ReactNode;
}) {
  const [, redraw] = useState(0);
  const [failures, setFailures] = useState(0);
  const [updated, setUpdated] = useState(false);
  const [trying, setTrying] = useState(true);
  const [go, setGo] = useState(0);

  useEffect(() => {
    if (loader.ready()) return;
    let gone = false;
    loader.load().then(
      () => {
        if (!gone) redraw((n) => n + 1);
      },
      async (e) => {
        console.error(`${name} didn't load:`, e);
        const isNew = await updatedSince();
        if (gone) return;
        setUpdated(isNew);
        setFailures((n) => n + 1);
        setTrying(false);
      },
    );
    return () => {
      gone = true;
    };
  }, [loader, name, go]);

  const Screen = loader.ready();
  if (Screen) return <>{children(Screen)}</>;

  if (trying) {
    return (
      <div className="room-opening" role="status">
        Opening {name}…
      </div>
    );
  }

  const stuck = navigator.onLine && (updated || failures > 1);
  return (
    <div className="room-needs" role="alert">
      <i className="ti ti-plug-connected-x room-needs__icon" aria-hidden="true" />
      <div className="room-needs__title">{name} didn't load</div>
      <div className="room-needs__text">
        {!navigator.onLine
          ? "There's no signal, and this one isn't kept on this device. Everything else still works."
          : updated
            ? 'The app has been updated since you opened it, and this room needs the new one. If something is unsaved in another room, save that first, then reload.'
            : stuck
              ? "Still not loading. A reload might do it. If something is unsaved in another room, save that first."
              : 'Its code never arrived. Nothing is lost, and the other rooms still work.'}
      </div>
      <button
        className="room-needs__go"
        onClick={() => {
          setTrying(true);
          setGo((n) => n + 1);
        }}
      >
        <i className="ti ti-refresh" aria-hidden="true" /> Try again
      </button>
      {stuck && (
        <button className="room-needs__go" onClick={() => location.assign(reloadTo ? `/?room=${reloadTo}` : '/')}>
          <i className="ti ti-reload" aria-hidden="true" /> Reload the app
        </button>
      )}
    </div>
  );
}
