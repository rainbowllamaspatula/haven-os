/** The setup wizard's plain screens. The order they come in is SetupWizard.tsx's. */
import { Suspense, lazy, useState } from 'react';
import { HOUSE_ROOMS } from '../../../shared/house-rooms';
import { NO_WORDS, ask, type Answer, type Where } from './shared';
import { EXTRAS } from './words';

// The Fuse Box's own pages. They come in the Fuse Box's file, which phones don't keep (vite.config.ts).
const NotionChoices = lazy(() => import('../FuseBox').then((m) => ({ default: m.ForSetup.Notion })));
const FirstBrain = lazy(() => import('../FuseBox').then((m) => ({ default: m.ForSetup.Brain })));

export function Welcome({ shut, onGo }: { shut: boolean; onGo: () => void }) {
  return shut ? (
    <>
      <h1 className="wizard__title">Your house can&apos;t open its database</h1>
      <p className="wizard__text">
        Its SESSION_SECRET in Cloudflare isn&apos;t the one it was set up with, and that&apos;s what unlocks it. Everything you&apos;ve
        put in is still there. If you have the old secret, put it back in Cloudflare and reload this page. If not, go on: you can
        connect your database again here, then paste your keys again in the Fuse Box.
      </p>
      <button className="wizard__go" onClick={onGo}>
        Connect it again
      </button>
    </>
  ) : (
    <>
      <h1 className="wizard__title">Welcome home</h1>
      <p className="wizard__text">
        Your house is empty, so let&apos;s move you in, one small step at a time. Everything is saved as you go. You can stop whenever
        you like, and come back to the same place.
      </p>
      <button className="wizard__go" onClick={onGo}>
        Begin
      </button>
    </>
  );
}

export function Owner({ secret, setSecret, onYes }: { secret: string; setSecret: (s: string) => void; onYes: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function check() {
    setBusy(true);
    setError(null);
    const said = await ask('owner', { session_secret: secret });
    setBusy(false);
    if (said.ok) onYes();
    else setError(said.error ?? NO_WORDS);
  }
  return (
    <>
      <h1 className="wizard__title">Is it your house?</h1>
      <p className="wizard__text">
        Paste your session secret: the long string you made up and gave Cloudflare when you pressed Deploy. Only you have it, so nobody
        else can move in first.
      </p>
      <label className="wizard__field">
        <span>Session secret</span>
        <input type="password" value={secret} autoComplete="off" onChange={(e) => setSecret(e.target.value)} />
      </label>
      <button className="wizard__go" disabled={busy || !secret.trim()} onClick={() => void check()}>
        {busy ? 'Checking…' : 'Next'}
      </button>
      {error && <p className="wizard__err">{error}</p>}
    </>
  );
}

export function Password({ had, onDone, onKeep }: { had: boolean; onDone: (now: Answer) => void; onKeep: () => void }) {
  const [one, setOne] = useState('');
  const [two, setTwo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keeping = had && !one && !two;
  async function save() {
    if (keeping) return onKeep();
    setBusy(true);
    setError(null);
    const said = await ask('password', { password: one });
    setBusy(false);
    if (said.ok) onDone(said);
    else setError(said.error ?? NO_WORDS);
  }
  return (
    <>
      <h1 className="wizard__title">The front-door key</h1>
      <p className="wizard__text">
        One password unlocks the whole house. It needs at least 8 characters, and one your password manager suggests is perfect. If you
        lose it, the only way back is to set the house up again from scratch, so keep it somewhere safe.
      </p>
      {had && <p className="wizard__text">You&apos;ve already chosen one. Leave these empty to keep it.</p>}
      <label className="wizard__field">
        <span>Password</span>
        <input type="password" value={one} autoComplete="new-password" onChange={(e) => setOne(e.target.value)} />
      </label>
      <label className="wizard__field">
        <span>Again, to be sure</span>
        <input type="password" value={two} autoComplete="new-password" onChange={(e) => setTwo(e.target.value)} />
      </label>
      <button className="wizard__go" disabled={busy || (!keeping && (one.length < 8 || one !== two))} onClick={() => void save()}>
        {busy ? 'Saving…' : one && two && one !== two ? "They don't match yet" : 'Next'}
      </button>
      {error && <p className="wizard__err">{error}</p>}
    </>
  );
}

export function Rooms({ where, onBack, onDone }: { where: Where; onBack: () => void; onDone: (now: Answer) => void }) {
  const [picked, setPicked] = useState<string[]>([...(where.rooms ?? []), ...(where.extras ?? [])]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const everything = [...HOUSE_ROOMS, ...EXTRAS];
  const all = everything.every((x) => picked.includes(x.id));
  async function save() {
    setBusy(true);
    setError(null);
    const said = await ask('rooms', { rooms: picked, extras: picked });
    setBusy(false);
    if (said.ok) onDone(said);
    else setError(said.error ?? NO_WORDS);
  }
  const choice = (x: { id: string; name: string; what: string; needs: string }) => (
    <label key={x.id} className="wizard__room">
      <input
        type="checkbox"
        checked={picked.includes(x.id)}
        disabled={busy}
        onChange={() => setPicked((was) => (was.includes(x.id) ? was.filter((id) => id !== x.id) : [...was, x.id]))}
      />
      <span>
        <b>{x.name}</b> {x.what}
        <small>{x.needs}</small>
      </span>
    </label>
  );
  return (
    <>
      <h1 className="wizard__title">Which rooms?</h1>
      <p className="wizard__text">
        The Front Room, where you talk to your companion, is always here. Choose any others you&apos;d like. You can add or take out a
        room whenever you want.
      </p>
      <button className="wizard__test wizard__all" disabled={busy} onClick={() => setPicked(all ? [] : everything.map((x) => x.id))}>
        {all ? 'Clear them all' : 'Choose all of them'}
      </button>
      {HOUSE_ROOMS.map(choice)}
      <h2 className="wizard__sub">For your companion</h2>
      {EXTRAS.map(choice)}
      <div className="wizard__row">
        <button className="wizard__test" disabled={busy} onClick={onBack}>
          Back
        </button>
        <button className="wizard__go" disabled={busy} onClick={() => void save()}>
          {busy ? 'Building your rooms…' : 'Next'}
        </button>
      </div>
      {error && <p className="wizard__err">{error}</p>}
    </>
  );
}

export function Brain({ thinks, onBack, onChosen, onNext }: { thinks: boolean; onBack: () => void; onChosen: () => void; onNext: () => void }) {
  return (
    <>
      <h1 className="wizard__title">How will your companion think?</h1>
      <p className="wizard__text">
        Your companion thinks at an AI service, with a key of your own. Choose one to begin with. You can change it whenever you like, in
        the Fuse Box. Not sure? Choose Anthropic.
      </p>
      <Suspense fallback={<p className="wizard__doing">One moment…</p>}>
        <FirstBrain onKept={onChosen} />
      </Suspense>
      <div className="wizard__row">
        <button className="wizard__test" onClick={onBack}>
          Back
        </button>
        <button className="wizard__go" disabled={!thinks} onClick={onNext}>
          {thinks ? 'Next' : 'Choose one first'}
        </button>
      </div>
    </>
  );
}

export function Notion({ onBack, onDone }: { onBack: () => void; onDone: (now: Answer) => void }) {
  const [error, setError] = useState<string | null>(null);
  async function next() {
    const said = await ask('notion/done', {});
    if (said.ok) onDone(said);
    else setError(said.error ?? NO_WORDS);
  }
  return (
    <>
      <h1 className="wizard__title">Your Notion</h1>
      <p className="wizard__text">
        Choose where your tasks, your projects and your companion&apos;s journal are. Haven fills in the columns it recognises, so
        check them, and choose any it missed. Leave out anything you don&apos;t have. You can change it later in the Fuse Box.
      </p>
      <Suspense fallback={<p className="wizard__doing">Asking Notion…</p>}>
        <NotionChoices
          base="/setup/notion"
          on
          foot={({ changed, busy, save }) => (
            <div className="wizard__row">
              <button className="wizard__test" disabled={busy} onClick={onBack}>
                Back
              </button>
              <button className="wizard__go" disabled={busy} onClick={() => void (async () => (!changed || (await save())) && next())()}>
                {busy ? 'Saving…' : changed ? 'Save and go on' : 'Leave this for later'}
              </button>
            </div>
          )}
        />
      </Suspense>
      {error && <p className="wizard__err">{error}</p>}
    </>
  );
}

export function Done({ companion, waiting }: { companion: string; waiting: string[] }) {
  return (
    <>
      <h1 className="wizard__title">The lights are on</h1>
      <p className="wizard__text">{companion || 'Your companion'} is home, and waiting for you in the Front Room.</p>
      {waiting.length > 0 && (
        <>
          <p className="wizard__text">These keys are waiting in the Fuse Box, for whenever you want them:</p>
          <ul className="wizard__steps">
            {waiting.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </>
      )}
      <button className="wizard__go" onClick={() => location.reload()}>
        Open the front door
      </button>
    </>
  );
}
