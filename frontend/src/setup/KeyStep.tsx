/** One key at a time: what it's for, where to get it, and a test before moving on. */
import { useState } from 'react';
import { KEY_HELP } from './keyHelp';
import { Step } from './Step';
import { NO_WORDS, ask, type Answer, type Ask } from './shared';
import { isFor } from './words';

type Props = {
  a: Ask;
  place: number;
  of: number;
  onBack: () => void;
  /** On to the next. With what the house said, or with nothing when this one was done already. */
  onDone: (now?: Answer) => void;
};

export function KeyStep({ a, place, of, onBack, onDone }: Props) {
  const help = KEY_HELP[a.id];
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [works, setWorks] = useState<Answer | null>(null);
  // One that's in already can be swapped for another.
  const [changing, setChanging] = useState(false);

  async function send(path: 'keys' | 'later', body: object) {
    setBusy(true);
    setError(null);
    const said = await ask(path, { id: a.id, ...body });
    setBusy(false);
    if (!said.ok) return setError(said.error ?? NO_WORDS);
    if (path === 'later') return onDone(said);
    setValues({});
    setWorks(said);
  }

  return (
    <>
      <p className="wizard__count">
        Key {place} of {of}
      </p>
      <h1 className="wizard__title">{help.name}</h1>
      <p className="wizard__text">
        For {isFor(a)}. {help.what}
      </p>

      {works || (a.done && !changing) ? (
        <>
          <p className="wizard__ok" role="status">
            {works ? 'It works.' : "You've added this one, and it works."}
          </p>
          <div className="wizard__row">
            <button className="wizard__test" onClick={onBack}>
              Back
            </button>
            <button className="wizard__go" onClick={() => onDone(works ?? undefined)}>
              Next
            </button>
          </div>
          {!works && (
            <button className="wizard__other" onClick={() => setChanging(true)}>
              Use a different key
            </button>
          )}
        </>
      ) : (
        <>
          <p className="wizard__link">
            <a href={help.link.to} target="_blank" rel="noreferrer">
              Open {help.link.says}
            </a>
          </p>
          <ol className="wizard__steps">
            {help.steps.map((s) => (
              <li key={s}>
                <Step says={s} />
              </li>
            ))}
          </ol>
          <p className="wizard__text">{help.cost}</p>
          {help.fields.map((f) => (
            <label key={f.key} className="wizard__field">
              <span>{f.label}</span>
              <input
                type={f.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                placeholder={f.placeholder}
                value={values[f.key] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            </label>
          ))}
          <div className="wizard__row">
            <button className="wizard__test" disabled={busy} onClick={onBack}>
              Back
            </button>
            <button className="wizard__go" disabled={busy || help.fields.some((f) => !values[f.key]?.trim())} onClick={() => void send('keys', { values })}>
              {busy ? 'Testing…' : 'Test it'}
            </button>
          </div>
          {error && <p className="wizard__err">{error}</p>}
          {!a.must && (
            <button className="wizard__other" disabled={busy} onClick={() => void send('later', {})}>
              Skip this for now. You can add it later in the Fuse Box
            </button>
          )}
        </>
      )}
    </>
  );
}
