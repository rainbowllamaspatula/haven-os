/**
 * Identity's "What they think with": the service, its model, and trying one for
 * real before it's kept (backend brain-picker.ts). Nothing changes until the
 * test has passed, so a wrong key or model can't leave the companion silent.
 *
 * The setup wizard has it too, at an address of its own. There it's the first
 * time of asking, so nothing is in use yet, and Anthropic only needs a key.
 */
import { createContext, useCallback, useContext, useState, type FormEvent, type ReactNode } from 'react';
import { houseFormat } from '../../../shared/place';
import { useIdentity } from '../identity';
import { useOnLeave, useRun } from '../hooks';
import { Step } from '../setup/Step';
import { KEY_HELP, OPENROUTER_TO_THINK } from '../setup/keyHelp';
import { inWords } from '../this-house';
import { costWords, find, type ModelChoice } from './brainModels';
import { fbFetch, type CircuitProps } from './shared';
import '../brainPicker.css';

type Service = 'anthropic' | 'openrouter' | 'other';
type Thinking = {
  service: Service;
  model: string;
  label?: string;
  name?: string;
  base?: string;
  sees?: boolean;
  picks: { anthropic?: { model: string }; openrouter?: { model: string }; other?: { model: string; name: string; base: string } };
  keys: Record<Service, boolean>;
};
type Room = { left: number; limit: number; resets: string | null } | null;
type Tried = { sees: boolean };

const NOT_ANSWERING = 'The house is not answering. Try again in a minute.';

async function askAt<T>(base: string, path: string, body?: object): Promise<{ ok: true } & T> {
  let d: ({ ok: true } & T) | { ok: false; error?: string };
  try {
    const res = await fbFetch(`${base}${path}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    d = await res.json();
  } catch {
    throw new Error(NOT_ANSWERING);
  }
  if (!d.ok) throw new Error(d.error ?? NOT_ANSWERING);
  return d;
}

/** Where it asks: the Fuse Box's address, or the wizard's. */
const Base = createContext('/fusebox/brain');
function useAsk() {
  const base = useContext(Base);
  return useCallback(<T,>(path: string, body?: object) => askAt<T>(base, path, body), [base]);
}

const SERVICES: { id: Service; name: string; line: string }[] = [
  { id: 'anthropic', name: 'Anthropic', line: 'Claude, from the people who make it. Haven was written for it.' },
  { id: 'openrouter', name: 'OpenRouter', line: 'One key, hundreds of models, at many prices.' },
  { id: 'other', name: 'Another service', line: "For people who already have one. You'll need its address, a key and a model." },
];

export const BrainPicker = ({ open, ready }: Pick<CircuitProps, 'open' | 'ready'>) => <Picker open={open} ready={ready} />;

/** The wizard's. `onKept` is told once there's something to think with. */
export const FirstBrain = ({ onKept }: { onKept: () => void }) => (
  <Base value="/setup/brain">
    <Picker open ready first={onKept} />
  </Base>
);

function Picker({ open, ready, first }: Pick<CircuitProps, 'open' | 'ready'> & { first?: () => void }) {
  const ask = useAsk();
  const identity = useIdentity();
  const name = first ? 'your companion' : inWords(identity.companion_name).he;
  const Name = name.charAt(0).toUpperCase() + name.slice(1);
  const [now, setNow] = useState<Thinking | null>(null);
  const [at, setAt] = useState<Service | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      setNow(await ask<Thinking>(''));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [ask]);
  useRun(() => void load(), open && ready ? 'open' : null);
  useOnLeave(open, () => {
    setAt(null);
    setDone('');
  });

  const kept = (tried: Tried, what: string) => {
    setAt(null);
    setDone(`It works. ${first ? `${Name} will think with ${what}.` : `${Name}'s next answer comes from ${what}.`}${tried.sees ? '' : ` It can't see pictures, so ${name} can't either.`}`);
    void load();
    first?.();
  };
  const props = now && { now, name, Name, first: !!first, onKept: kept, reload: load };
  /** On the first day, nothing's in use until its key is in. */
  const inUse = (s: Service) => !!now && now.service === s && (!first || now.keys[s]);

  return (
    <section className="brain">
      {!first && <div className="fusebox__seclabel">What {name} thinks with</div>}
      {now && inUse(now.service) && (!first || !done) && (
        <p className="brain__now">
          {first ? 'You chose' : 'Now'}: <b>{now.label ?? (now.model || 'nothing chosen')}</b>
          {now.service === 'anthropic' ? ', with your Anthropic key.' : now.service === 'openrouter' ? ', through OpenRouter.' : `, at ${now.name || 'another service'}.`}
          {now.sees === false && " It can't see pictures."}
        </p>
      )}
      <Trouble says={error} />
      {done && (
        <p className="brain__works" role="status">
          {done}
        </p>
      )}
      {now && (
        <div className="brain__services">
          {SERVICES.map((s) => (
            <div key={s.id} className={`brain__service ${at === s.id ? 'brain__service--open' : ''}`}>
              <div className="brain__head">
                <div>
                  <div className="brain__name">
                    {s.name}
                    {inUse(s.id) && <span className="brain__tag">{first ? 'chosen' : 'in use'}</span>}
                  </div>
                  <p>{s.line}</p>
                </div>
                <button
                  type="button"
                  className={`fusebox__housebtn ${at === s.id ? 'fusebox__housebtn--quiet' : ''}`}
                  aria-expanded={at === s.id}
                  aria-label={`${at === s.id ? 'Close' : inUse(s.id) ? 'Change the model at' : 'Choose'} ${s.name}`}
                  onClick={() => {
                    setDone('');
                    setAt(at === s.id ? null : s.id);
                  }}
                >
                  {at === s.id ? 'Close' : inUse(s.id) ? 'Change' : 'Choose'}
                </button>
              </div>
              {at === s.id && props && (s.id === 'anthropic' ? <WithAnthropic {...props} /> : s.id === 'openrouter' ? <WithOpenRouter {...props} /> : <WithAnother {...props} />)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

type PanelProps = { now: Thinking; name: string; Name: string; first: boolean; onKept: (tried: Tried, what: string) => void; reload: () => Promise<void> };

/** Sends the choice, and says how it went. One at a time. */
function useChoose(onKept: PanelProps['onKept']) {
  const ask = useAsk();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choose = async (body: object, what: string) => {
    setBusy(true);
    setError('');
    try {
      const tried = await ask<Tried>('/choose', body);
      return onKept(tried, what);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return { busy, error, choose };
}

const Trouble = ({ says }: { says: string }) =>
  says ? (
    <div className="fusebox__keyserr" role="alert">
      {says}
    </div>
  ) : null;

/** Something the house has to fetch first. */
function useFetched<T>(path: string) {
  const ask = useAsk();
  const [got, setGot] = useState<T | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try {
      setGot(await ask<T & object>(path));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [ask, path]);
  useRun(() => void load(), 'once');
  return { got, error, load };
}

function WithAnthropic(props: PanelProps) {
  const { now, first, onKept, reload } = props;
  const send = useChoose(onKept);
  if (now.keys.anthropic) return <ClaudeModels {...props} />;
  return (
    <KeyFirst service="anthropic" error={send.error} busy={send.busy} onIn={() => (first ? send.choose({ service: 'anthropic' }, 'Claude') : reload())}>
      {!first && <p>First, a key.</p>}
    </KeyFirst>
  );
}

function ClaudeModels({ now, onKept }: PanelProps) {
  const { got, error } = useFetched<{ models: { id: string; name: string }[] }>('/anthropic');
  const [model, setModel] = useState(now.service === 'anthropic' ? now.model : (now.picks.anthropic?.model ?? ''));
  const send = useChoose(onKept);
  const models = got?.models ?? [];
  return (
    <div className="fusebox__needs">
      <Trouble says={error} />
      {!got && !error && <p>Asking Anthropic which models your key can use…</p>}
      {got && (
        <>
          <label className="fusebox__waitfield">
            <span>Model</span>
            <select className="fusebox__select" value={model} onChange={(e) => setModel(e.target.value)}>
              {!models.some((m) => m.id === model) && <option value={model}>{model ? `${model} (not on your key's list)` : 'Choose one'}</option>}
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <p className="fusebox__small">Voice scripts, picture prompts and checking memories use smaller Claude models of their own, as before.</p>
          <Trouble says={send.error} />
          <button className="fusebox__housebtn" disabled={send.busy || !models.some((m) => m.id === model)} onClick={() => void send.choose({ service: 'anthropic', model }, models.find((m) => m.id === model)?.name ?? model)}>
            {send.busy ? 'Saving…' : 'Use it'}
          </button>
        </>
      )}
    </div>
  );
}

/** What a real test is, said before it's pressed. */
const RealTest = ({ busy }: { busy: boolean }) => (
  <p className="fusebox__small">
    {busy ? "It's being asked a few small things. This can take a minute or two." : 'The test is real: the model has to use a tool and fill in a form. It usually costs less than a cent. Nothing changes unless it passes.'}
  </p>
);

function WithOpenRouter(props: PanelProps) {
  if (props.now.keys.openrouter) return <OpenRouterModels {...props} />;
  return (
    <KeyFirst service="openrouter" onIn={props.reload}>
      <p>First, a key. It does two jobs: {props.name} thinks with it, and keeps memories with it.</p>
    </KeyFirst>
  );
}

const KEYS = {
  anthropic: { help: KEY_HELP.ANTHROPIC_API_KEY, steps: KEY_HELP.ANTHROPIC_API_KEY.steps, cost: KEY_HELP.ANTHROPIC_API_KEY.cost },
  openrouter: { help: KEY_HELP.OPENROUTER_API_KEY, steps: OPENROUTER_TO_THINK.steps, cost: OPENROUTER_TO_THINK.cost },
};

/** Getting a key and pasting it, before there's anything to choose. It's kept only if it works. */
function KeyFirst({ service, onIn, children, busy: more = false, error: theirs = '' }: { service: 'anthropic' | 'openrouter'; onIn: () => Promise<unknown>; children?: ReactNode; busy?: boolean; error?: string }) {
  const ask = useAsk();
  const { help, steps, cost } = KEYS[service];
  const [field] = help.fields;
  const [key, setKey] = useState('');
  const [trying, setTrying] = useState(false);
  const [error, setError] = useState('');
  const busy = trying || more;
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setTrying(true);
    setError('');
    try {
      await ask('/key', { service, key });
      await onIn();
    } catch (err) {
      setError((err as Error).message);
    }
    setTrying(false);
  };
  return (
    <form className="fusebox__needs" onSubmit={(e) => void send(e)}>
      {children}
      <p>
        <a href={help.link.to} target="_blank" rel="noreferrer">
          Open {help.link.says}
        </a>
      </p>
      <ol>
        {steps.map((s) => (
          <li key={s}>
            <Step says={s} />
          </li>
        ))}
      </ol>
      <p className="fusebox__small">{cost}</p>
      <Field label={field.label} value={key} onChange={setKey} placeholder={field.placeholder} secret />
      <Trouble says={error || theirs} />
      <button type="submit" className="fusebox__housebtn" disabled={busy || !key.trim()}>
        {busy ? 'Testing…' : 'Test the key'}
      </button>
    </form>
  );
}

/** When a key's limit starts again, as OpenRouter says it. One that never does needs raising by hand. */
const UNTIL: Record<string, string> = { daily: ' until the next day', weekly: ' until the next week', monthly: ' until the next month' };

function OpenRouterModels({ now, name, Name, first, onKept }: PanelProps) {
  const { got, error } = useFetched<{ models: ModelChoice[]; room: Room }>('/openrouter');
  const [model, setModel] = useState(now.service === 'openrouter' ? now.model : (now.picks.openrouter?.model ?? ''));
  const [search, setSearch] = useState('');
  const send = useChoose(onKept);
  const identity = useIdentity();
  if (!got) return <div className="fusebox__needs">{error ? <Trouble says={error} /> : <p>Asking OpenRouter for its models…</p>}</div>;

  const picked = got.models.find((m) => m.id === model);
  const found = find(got.models, search);
  const inUse = now.service === 'openrouter' ? got.models.find((m) => m.id === now.model) : undefined;
  return (
    <div className="fusebox__needs">
      {now.service === 'openrouter' && !inUse && <Warn>{now.model} isn't on OpenRouter's list any more. Choose another.</Warn>}
      {inUse?.leaves && (
        <Warn>
          OpenRouter is taking {inUse.name} away on {day(inUse.leaves)}. Choose another before then, or {name} will go quiet.
        </Warn>
      )}
      <p>
        {(!first && identity.house_name) || 'Your house'} only uses companies there that say they don't keep your messages. That's their promise, and the house can't check it.
      </p>
      {got.room && (
        <p>
          Your key has ${got.room.left.toFixed(2)} left of its ${got.room.limit.toFixed(0)} {got.room.resets ? `${got.room.resets} ` : ''}limit. When that runs out, {name} goes quiet{UNTIL[got.room.resets ?? ''] ?? ''}, so you may want a{' '}
          <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer">
            higher limit
          </a>
          .
        </p>
      )}
      <fieldset className="brain__models">
        <legend>We've tried these in a Haven house, and they did well</legend>
        {got.models
          .filter((m) => m.tried)
          .map((m) => (
            <Model key={m.id} m={m} on={m.id === model} pick={setModel} busy={send.busy} />
          ))}
      </fieldset>
      <label className="fusebox__waitfield">
        <span>Or search the other {got.models.filter((m) => !m.tried).length}</span>
        <input className="fusebox__keyinput" type="search" value={search} placeholder="A name, like Qwen" onChange={(e) => setSearch(e.target.value)} />
      </label>
      {(search.trim() || (picked && !picked.tried)) && (
        <fieldset className="brain__models">
          <legend>The rest. We haven't tried most of these</legend>
          {picked && !picked.tried && !found.some((m) => m.id === picked.id) && <Model m={picked} on pick={setModel} busy={send.busy} />}
          {found.map((m) => (
            <Model key={m.id} m={m} on={m.id === model} pick={setModel} busy={send.busy} />
          ))}
          {search.trim() && !found.length && <p>Nothing there by that name that can use tools.</p>}
        </fieldset>
      )}
      <p className="fusebox__small">The cost is a guess at one ordinary message, in US dollars. {Name} will sound a little different with each one.</p>
      <RealTest busy={send.busy} />
      <Trouble says={send.error} />
      <button className="fusebox__housebtn" disabled={send.busy || !picked} onClick={() => picked && void send.choose({ service: 'openrouter', model: picked.id }, picked.name)}>
        {send.busy ? 'Testing…' : picked ? `Test ${picked.name}, and use it` : 'Choose a model first'}
      </button>
    </div>
  );
}

const day = (iso: string) => houseFormat({ day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
const Warn = ({ children }: { children: ReactNode }) => (
  <p className="brain__warn" role="alert">
    {children}
  </p>
);

function Model({ m, on, pick, busy }: { m: ModelChoice; on: boolean; pick: (id: string) => void; busy: boolean }) {
  return (
    <label className={`brain__model ${on ? 'brain__model--on' : ''}`}>
      <input type="radio" name="brain-model" checked={on} disabled={busy} onChange={() => pick(m.id)} />
      <span className="brain__modelname">{m.name}</span>
      <span className="brain__modelmore">
        {costWords(m.message)}
        {!m.sees && " · can't see pictures"}
        {m.leaves && ` · goes on ${day(m.leaves)}`}
      </span>
    </label>
  );
}

function Field({ label, value, onChange, placeholder, secret, list }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; secret?: boolean; list?: string }) {
  return (
    <label className="fusebox__waitfield">
      <span>{label}</span>
      <input type={secret ? 'password' : 'text'} className="fusebox__keyinput" autoComplete="off" spellCheck={false} placeholder={placeholder} list={list} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function WithAnother({ now, name, onKept }: PanelProps) {
  const ask = useAsk();
  const had = now.picks.other;
  const [called, setCalled] = useState(had?.name ?? '');
  const [base, setBase] = useState(had?.base ?? '');
  const [key, setKey] = useState('');
  const [model, setModel] = useState(had?.model ?? '');
  const [models, setModels] = useState<string[]>([]);
  const [looking, setLooking] = useState(false);
  const [listSays, setListSays] = useState('');
  const send = useChoose(onKept);
  // The key is kept for one address. Another address always needs its own.
  const hasKey = now.keys.other && !!had && base.trim() === had.base;
  const look = async () => {
    setLooking(true);
    setListSays('');
    try {
      const d = await ask<{ models: string[] }>('/models', { base, key });
      setModels(d.models);
      setListSays(`${d.models.length} models. Press the Model box to see them.`);
    } catch (e) {
      setListSays((e as Error).message);
    }
    setLooking(false);
  };
  const able = !!base.trim() && (!!key.trim() || hasKey);
  return (
    <form
      className="fusebox__needs"
      onSubmit={(e) => {
        e.preventDefault();
        void send.choose({ service: 'other', name: called, base, key, model }, `${model.trim()}${called.trim() ? `, at ${called.trim()}` : ''}`);
      }}
    >
      <Warn>The house can't ask this service not to keep your messages. Read what its website says about privacy first.</Warn>
      <p>It has to be a service that works "like OpenAI". If all you have is an OpenAI key, use OpenRouter instead: OpenAI's newest models can't use your house's tools this way, and they can there.</p>
      <Field label="What you call it" value={called} onChange={setCalled} placeholder="DeepSeek" />
      <Field label="Its address" value={base} onChange={setBase} placeholder="https://api.example.com/v1" />
      <p className="fusebox__small">Its website calls this the base URL. It starts with https://. A computer at home can't be reached from here.</p>
      <Field label={hasKey ? 'Key (leave it empty to keep the one you have)' : 'Key'} value={key} onChange={setKey} secret />
      <Field label="Model" value={model} onChange={setModel} placeholder="Its name, as their website writes it" list="brain-service-models" />
      <datalist id="brain-service-models">
        {models.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <button type="button" className="brain__look" disabled={!able || looking} onClick={() => void look()}>
        {looking ? 'Asking…' : 'Ask it which models it has'}
      </button>
      {listSays && (
        <p className="fusebox__small" role="status">
          {listSays}
        </p>
      )}
      <p className="fusebox__small">If {name} stops answering one day, the Front Room says why.</p>
      <RealTest busy={send.busy} />
      <Trouble says={send.error} />
      <button type="submit" className="fusebox__housebtn" disabled={send.busy || !able || !model.trim()}>
        {send.busy ? 'Testing…' : 'Test it, and use it'}
      </button>
    </form>
  );
}
