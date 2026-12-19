/**
 * Keys the house could use and hasn't got, at the top of the Keys page: one
 * skipped on the first day, one a room added since needs, or one a new version
 * brought. Asked for in the setup wizard's own words, and kept only if it works.
 */
import { useState } from 'react';
import { KEY_HELP } from '../setup/keyHelp';
import { Step } from '../setup/Step';
import { isFor } from '../setup/words';
import { useRun } from '../hooks';
import { KeysCircuit } from './KeysCircuit';
import { loadWaiting, setWaiting, useWaiting, type WaitingKey } from './house';
import { fbFetch, type CircuitProps } from './shared';

/** Ones this version can explain. A key the next version brings waits for that version to say what it's for. */
const explained = (waiting: WaitingKey[] | null) => (waiting ?? []).filter((a) => KEY_HELP[a.id]);

/** The line on the board. */
export function KeysBlurb() {
  const waiting = explained(useWaiting());
  useRun(() => void loadWaiting(), 'once');
  if (waiting.length) return <b className="fusebox__waiting">{waiting.length === 1 ? 'One key is waiting to be added.' : `${waiting.length} keys are waiting to be added.`}</b>;
  return <>API keys — status and rotation. Values go in, never come out.</>;
}

/** The Keys page: what's waiting, then the rest. Each key is in one place or the other. */
export function HouseKeys(props: CircuitProps) {
  const waiting = explained(useWaiting());
  return (
    <KeysCircuit
      {...props}
      elsewhere={waiting.flatMap((a) => a.keys)}
      first={(reload) => <WaitingKeys open={props.open} ready={props.ready} onAdded={reload} />}
    />
  );
}

function WaitingKeys({ open, ready, onAdded }: Pick<CircuitProps, 'open' | 'ready'> & { onAdded: () => void }) {
  const waiting = explained(useWaiting());
  const [adding, setAdding] = useState<string | null>(null);
  const [works, setWorks] = useState<string | null>(null);
  useRun(() => void loadWaiting(), open && ready ? 'open' : null);

  if (!waiting.length && !works) return null;
  return (
    <section className="fusebox__waitlist">
      {works && (
        <p className="fusebox__works" role="status">
          {works} is in, and it works.
        </p>
      )}
      {waiting.length > 0 && <div className="fusebox__seclabel">Waiting to be added</div>}
      {waiting.map((a) => (
        <div key={a.id} className="fusebox__waitkey">
          <div className="fusebox__keymain">
            <div>
              <div className="fusebox__roomname">{KEY_HELP[a.id].name}</div>
              <p>For {isFor(a)}. {KEY_HELP[a.id].what}</p>
            </div>
            <button
              className={`fusebox__housebtn ${adding === a.id ? 'fusebox__housebtn--quiet' : ''}`}
              aria-expanded={adding === a.id}
              aria-label={`${adding === a.id ? 'Close' : 'Add'} ${KEY_HELP[a.id].name}`}
              onClick={() => {
                setWorks(null);
                setAdding(adding === a.id ? null : a.id);
              }}
            >
              {adding === a.id ? 'Close' : 'Add'}
            </button>
          </div>
          {adding === a.id && (
            <AddKey
              a={a}
              onIn={(left) => {
                setAdding(null);
                setWorks(KEY_HELP[a.id].name);
                setWaiting(left);
                onAdded();
              }}
            />
          )}
        </div>
      ))}
    </section>
  );
}

function AddKey({ a, onIn }: { a: WaitingKey; onIn: (left: WaitingKey[]) => void }) {
  const help = KEY_HELP[a.id];
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const d = await (
        await fbFetch('/fusebox/waiting', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: a.id, values }) })
      ).json();
      if (d.ok) return onIn(d.waiting);
      setError(d.error ?? "That didn't work. Try again in a moment.");
    } catch {
      setError('The house is not answering.');
    }
    setBusy(false);
  }

  return (
    <form
      className="fusebox__needs"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <p>
        <a href={help.link.to} target="_blank" rel="noreferrer">
          Open {help.link.says}
        </a>
      </p>
      <ol>
        {help.steps.map((s) => (
          <li key={s}>
            <Step says={s} />
          </li>
        ))}
      </ol>
      <p className="fusebox__small">{help.cost}</p>
      {help.fields.map((f) => (
        <label key={f.key} className="fusebox__waitfield">
          <span>{f.label}</span>
          <input
            type={f.secret ? 'password' : 'text'}
            className="fusebox__keyinput"
            autoComplete="off"
            spellCheck={false}
            placeholder={f.placeholder}
            value={values[f.key] ?? ''}
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
          />
        </label>
      ))}
      {error && (
        <div className="fusebox__keyserr" role="alert">
          {error}
        </div>
      )}
      <button type="submit" className="fusebox__housebtn" disabled={busy || help.fields.some((f) => !values[f.key]?.trim())}>
        {busy ? 'Testing…' : 'Test it'}
      </button>
    </form>
  );
}
