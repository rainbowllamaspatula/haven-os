/**
 * The Updates page: which version of Haven this house is on, what's new, and the
 * button that takes it. Nothing happens until it's pressed.
 */
import { useEffect, useState } from 'react';
import { useOnLeave, useOnShow, useRun } from '../hooks';
import { BuildAddress } from './BuildAddress';
import { HouseNeeds } from './HouseNeeds';
import { loadUpdates, useUpdates, type Needs } from './house';
import { fbFetch, type CircuitProps } from './shared';

const ASK_AGAIN_MS = 10_000;

/** The version the page was opened on: once the house is on another, it wants reloading. */
let openedOn: string | null = null;

/** The line on the board: the one place that says so without being asked. */
export function UpdatesBlurb() {
  const u = useUpdates();
  useRun(() => void loadUpdates(), 'once');
  if (u?.now?.state === 'building') return <>Haven {u.now.to} is being built.</>;
  if (u?.waiting) return <b className="fusebox__waiting">Haven {u.newest} is ready.</b>;
  return <>Which version this house is on, and what&apos;s new.</>;
}

export function UpdatesCircuit({ open, ready, onBack }: CircuitProps) {
  const u = useUpdates();
  const [err, setErr] = useState<string | null>(null);
  const [needs, setNeeds] = useState<Needs | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => setErr(await loadUpdates());
  // And again on coming back from Supabase or Cloudflare, so a thing that's been put right shows.
  useOnShow(open && ready, () => void load());
  useOnLeave(open, () => {
    setErr(null);
    setNeeds(null);
  });

  const building = u?.now?.state === 'building';
  useEffect(() => {
    if (!open || !ready || !building) return;
    const again = setInterval(() => void loadUpdates(), ASK_AGAIN_MS);
    return () => clearInterval(again);
  }, [open, ready, building]);

  useEffect(() => {
    openedOn ??= u?.running ?? null;
  }, [u?.running]);

  const start = async (address?: string) => {
    setBusy(true);
    setErr(null);
    try {
      const init = address === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address }) };
      const d = await (await fbFetch('/fusebox/updates/start', { method: 'POST', ...init })).json();
      setNeeds(d.needs ?? null);
      if (d.ok) await loadUpdates();
      // The address it was given is no good: say why, above the box for a new one.
      else if (d.again) setErr(d.error);
      else if (d.needs) return;
      else setErr(d.error ?? "The update didn't start.");
    } catch {
      setErr("The update didn't start. The house is not answering.");
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;
  const changed = !!(openedOn && u?.running && u.running !== openedOn);
  const wants = needs ?? u?.needs ?? null;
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
      {!u && !err && <div className="fusebox__checking">Looking for a newer Haven…</div>}

      {u && (
        <>
          <div className="fusebox__version" aria-live="polite">
            {u.running ? `Haven ${u.running}` : 'Haven, in the sandbox'}
            <span>
              {building
                ? `Haven ${u.now!.to} is being built.`
                : u.waiting
                  ? `Haven ${u.newest} is ready.`
                  : u.problem
                    ? "Couldn't look for a newer one."
                    : u.newest
                      ? "That's the newest."
                      : 'There are no releases yet.'}
            </span>
          </div>
          {u.problem && <p className="fusebox__housenote">{u.problem}</p>}

          {building && (
            <p className="fusebox__housenote">
              Your house carries on as it is until the new version is ready, then changes over by itself. You can leave this
              page.
            </p>
          )}
          {changed && (
            <div className="fusebox__houserow">
              <p>Your house has been updated. Reload to see the new version.</p>
              <button className="fusebox__keybtn fusebox__keybtn--primary" onClick={() => location.reload()}>
                Reload
              </button>
            </div>
          )}
          {u.now?.state === 'failed' && u.waiting && (
            <div className="fusebox__keyserr" role="alert">
              The update to {u.now.to} didn&apos;t finish: {u.now.why} Your house is still on {u.running}, and working as it
              was.
            </div>
          )}

          {wants === 'paste' && <HouseNeeds />}
          {wants === 'address' && u.waiting && !building && <BuildAddress busy={busy} onGive={(address) => void start(address)} />}

          {u.waiting && !building && (
            <>
              {u.news.map((r) => (
                <section key={r.version}>
                  <div className="fusebox__seclabel">New in {r.version}</div>
                  <ul className="fusebox__news">
                    {r.new.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </section>
              ))}
              {wants !== 'address' && (
                <button
                  className="fusebox__housebtn"
                  disabled={busy || (wants === 'paste' && !needs)}
                  onClick={() => void start()}
                >
                  {busy ? 'Starting…' : u.now?.state === 'failed' || needs ? 'Try again' : `Update to ${u.newest}`}
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
