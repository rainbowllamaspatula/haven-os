/**
 * The Fuse Box — admin & config panel (Phase 1: the gate and the shell).
 *
 * Not a room: a panel on the wall you open when something needs rewiring,
 * then close. Desktop-only — App gates the render below `lg` (1024px) — and
 * that gate is ergonomics, not security. The security is the side gate:
 * the same house key, re-asked, minting a 15-minute server-side token
 * (fusebox.ts). Every /api/fusebox/* route checks it; this component's
 * prompt is presentation over that lock, never the lock itself.
 *
 * Deliberately more utilitarian than the rooms — same tokens, colder
 * weight. Mono labels, sharp corners, no warmth spent where none is due.
 *
 * Phase 1 ships the board with all six circuits visible but unwired; each
 * later phase turns one live. The re-lock countdown is honest: it mirrors
 * the server TTL, and any locked 401 from a panel route re-prompts.
 */

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useCircuits } from './fusebox/circuits';
import { fbFetch } from './fusebox/shared';

/** A page the setup wizard shows too, handed out from here so that this stays the one file the panel's code is in. */
export { ForSetup } from './fusebox/forSetup';

type Gate = 'checking' | 'locked' | 'unlocked';

/** The board itself: every circuit, before one is opened. */
const BOARD = { title: 'The Fuse Box', sub: 'Service panel — configure the house without a terminal.' };

export function FuseBox({ active, openAt = null }: { active: boolean; openAt?: { view: string } | null }) {
  const [gate, setGate] = useState<Gate>('checking');
  // One stable lock handler for the wiring panels: a fresh arrow each render
  // re-ran their load effects and wiped unsaved edits (Hearth house, 7 Nov).
  const lockGate = useCallback(() => setGate('locked'), []);
  // Once the panel has been opened it stays mounted behind the lock screen
  // (hidden, not torn down), so a form that is open when the 15-minute lock
  // fires is still there, as she left it, when she unlocks.
  const [boardKept, setBoardKept] = useState(false);
  // How many times the panel has been unlocked: the wiring panels use it to
  // ask again if the lock caught their first load.
  const [unlocks, setUnlocks] = useState(0);
  const [remaining, setRemaining] = useState(0); // seconds until re-lock
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const pwRef = useRef<HTMLInputElement>(null);
  // Which circuit is open; null = the board.
  // Sent here to one circuit (App.tsx), it opens at that one. A new ask each
  // time, so the same one twice works. One this house hasn't got shows the board.
  const [view, setView] = useState<string | null>(openAt?.view ?? null);
  const [askedAt, setAskedAt] = useState(openAt);
  if (openAt !== askedAt) {
    setAskedAt(openAt);
    if (openAt) setView(openAt.view);
  }
  const circuits = useCircuits();

  // Ask the doorbell on every entry: the token may have lapsed since the
  // last visit, and status answers 200 whether locked or not.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    fbFetch('/fusebox/status')
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        setGate(data.unlocked ? 'unlocked' : 'locked');
        if (data.unlocked) setBoardKept(true);
        setRemaining(data.remaining_seconds ?? 0);
      })
      .catch(() => {
        if (!cancelled) setGate('locked');
      });
    return () => {
      cancelled = true;
    };
  }, [active]);

  // The re-lock countdown. Client-side mirror of the server TTL — cosmetic
  // (the server enforces regardless), but honest: at zero the panel locks
  // itself rather than pretending the next click would work.
  useEffect(() => {
    if (gate !== 'unlocked' || !active) return;
    const tick = setInterval(() => {
      setRemaining((s) => {
        if (s <= 1) {
          setGate('locked');
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(tick);
  }, [gate, active]);

  const unlock = useCallback(async () => {
    if (busy || !pw) return;
    setBusy(true);
    setErr('');
    try {
      const res = await fbFetch('/fusebox/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pw }),
      });
      if (res.ok) {
        const data = await res.json();
        setGate('unlocked');
        setBoardKept(true);
        setUnlocks((n) => n + 1);
        setRemaining(data.ttl_seconds ?? 15 * 60);
        setPw('');
        return;
      }
      // Too many wrong ones says how long to wait (wrong-passwords.ts).
      const said = res.status === 429 ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
      setErr(said ?? 'Wrong key.');
      setPw('');
      pwRef.current?.focus();
    } catch {
      setErr('The panel is not answering.');
    } finally {
      setBusy(false);
    }
  }, [busy, pw]);

  const mm = Math.floor(remaining / 60);
  const ss = String(remaining % 60).padStart(2, '0');
  const shown = circuits.find((c) => c.view === view) ?? BOARD;

  return (
    <div className="fusebox">
      {gate === 'checking' && <div className="fusebox__checking">Checking the lock…</div>}

      {gate === 'locked' && (
        <div className="fusebox__gate">
          <div className="fusebox__gatecard">
            <i className="ti ti-bolt fusebox__gateicon" aria-hidden="true" />
            <div className="fusebox__gatetitle">The Fuse Box</div>
            <div className="fusebox__gatehint">
              Same key as the house. The panel asks again.
            </div>
            <input
              ref={pwRef}
              type="password"
              className="fusebox__pw"
              placeholder="Password"
              autoComplete="current-password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') unlock();
              }}
            />
            <button className="fusebox__open" onClick={unlock} disabled={busy || !pw}>
              {busy ? 'Checking…' : 'Open the panel'}
            </button>
            <div className="fusebox__err">{err}</div>
          </div>
        </div>
      )}

      {/* Kept mounted behind the lock screen once opened, so nothing she has
          typed is torn down when the lock fires. Hidden, not removed. */}
      {/* Kept mounted behind the lock screen once opened, so nothing she has
          typed is torn down when the lock fires. Hidden, not removed. */}
      {boardKept && (
        <div className="fusebox__board" hidden={gate !== 'unlocked'}>
          <div className="fusebox__head">
            <div>
              <div className="fusebox__title">{shown.title}</div>
              <div className="fusebox__sub">{shown.sub}</div>
            </div>
            <div className="fusebox__ttl" title="The side gate re-locks; the server enforces it either way.">
              <i className="ti ti-lock" aria-hidden="true" /> re-locks in {mm}:{ss}
            </div>
          </div>

          {view === null && (
            <>
              <div className="fusebox__grid">
                {circuits.map((c) => (
                  <div key={c.view} className="fusebox__circuit fusebox__circuit--live" onClick={() => setView(c.view)} role="button">
                    <div className="fusebox__circuithead">
                      <i className={`ti ${c.icon}`} aria-hidden="true" />
                      <span className="fusebox__circuitname">{c.name}</span>
                    </div>
                    <div className="fusebox__circuitblurb">{c.blurb}</div>
                  </div>
                ))}
              </div>

              <div className="fusebox__foot">
                Circuits go live in build order. Dashed means not wired yet.
              </div>
            </>
          )}

          {/* Every circuit is here all the time, and only the open one shows:
              that is what keeps an unsaved edit through the lock, the board and
              a room hop (fusebox/shared.ts). */}
          {circuits.map((c) => (
            <Fragment key={c.view}>
              {c.show({
                open: view === c.view,
                ready: gate === 'unlocked' && active,
                onBack: () => setView(null),
                onLocked: lockGate,
                unlocks,
              })}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
