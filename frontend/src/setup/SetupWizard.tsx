/**
 * Setting a new house up, one screen at a time: it's yours, its database, a
 * password, the rooms, what the companion thinks with, a key at a time, and who
 * lives here.
 *
 * The house keeps each step as it's done (backend first-day.ts and moving-in.ts)
 * and says where it's got to, so this only shows that screen. Closing the page
 * loses nothing. Back is for looking again: it changes nothing by itself.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BuildDatabase } from './BuildDatabase';
import { KeyStep } from './KeyStep';
import { NameStep } from './NameStep';
import { KEY_HELP } from './keyHelp';
import { Brain, Done, Notion, Owner, Password, Rooms, Welcome } from './screens';
import { ask, type Answer, type At, type Where } from './shared';
import { isFor } from './words';

type Screen = 'welcome' | 'owner' | 'database' | At | 'done';
/** The dots along the top. Choosing Notion's databases is part of its key. */
const DOTS: Screen[] = ['welcome', 'owner', 'database', 'password', 'rooms', 'brain', 'keys', 'names', 'done'];

export function SetupWizard() {
  const [where, setWhere] = useState<Where>({});
  // What's on show. Not always where the house has got to: they may have gone back to look.
  const [screen, setScreen] = useState<Screen | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [secret, setSecret] = useState('');
  const [companion, setCompanion] = useState('');

  /** On to wherever the house says is next. */
  const goOn = useCallback((now: Where) => {
    setWhere(now);
    setKey(now.asks?.find((a) => !a.done && !a.later)?.id ?? null);
    setScreen(now.database ? 'database' : (now.at ?? 'password'));
  }, []);
  const hear = useCallback(
    (now: Answer) => {
      // A house that only had to find its database again is finished: to the front door.
      if (now.ok && now.setup_required === false) return location.reload();
      if (now.ok && now.owner) return goOn(now);
      setWhere(now);
      setScreen('welcome');
    },
    [goOn],
  );
  useEffect(() => {
    void ask('status').then(hear);
  }, [hear]);
  const askWhere = () => void ask('status').then(hear);

  const asks = where.asks ?? [];
  const at = Math.max(
    asks.findIndex((x) => x.id === key),
    0,
  );
  const showKey = (i: number) => {
    setKey(asks[i].id);
    setScreen('keys');
  };
  const beforeKey = (i: number) => (i > 0 ? showKey(i - 1) : setScreen('brain'));
  const afterKey = (now?: Answer) => {
    if (now) return goOn(now);
    // They'd gone back to look at one that's done. On through the rest the same way.
    if (at + 1 < asks.length) return showKey(at + 1);
    goOn(where);
  };

  /** Chosen: the house is asked again, and this stays on show so they can read that it works. */
  const chosen = () => void ask('status').then((now) => now.ok && setWhere(now));

  let body: ReactNode = null;
  if (screen === 'welcome') body = <Welcome shut={where.database === 'shut'} onGo={() => setScreen('owner')} />;
  else if (screen === 'owner') body = <Owner secret={secret} setSecret={setSecret} onYes={askWhere} />;
  else if (screen === 'database') body = <BuildDatabase secret={secret} onReady={askWhere} />;
  else if (screen === 'password') body = <Password had={!!where.password} onDone={goOn} onKeep={() => setScreen('rooms')} />;
  else if (screen === 'rooms') body = <Rooms where={where} onBack={() => setScreen('password')} onDone={goOn} />;
  else if (screen === 'brain') body = <Brain thinks={!!where.thinks} onBack={() => setScreen('rooms')} onChosen={chosen} onNext={() => goOn(where)} />;
  else if (screen === 'keys' && asks[at])
    body = <KeyStep key={asks[at].id} a={asks[at]} place={at + 1} of={asks.length} onBack={() => beforeKey(at)} onDone={afterKey} />;
  else if (screen === 'notion') body = <Notion onBack={() => showKey(Math.max(asks.findIndex((x) => x.id === 'NOTION_TOKEN'), 0))} onDone={goOn} />;
  else if (screen === 'names')
    body = (
      <NameStep
        voice={!!where.voice}
        onBack={() => beforeKey(asks.length)}
        onDone={(name) => {
          setCompanion(name);
          setScreen('done');
        }}
      />
    );
  else if (screen === 'done') body = <Done companion={companion} waiting={asks.filter((x) => x.later).map((x) => `${KEY_HELP[x.id].name}, for ${isFor(x)}`)} />;

  const dot = DOTS.indexOf(screen === 'notion' ? 'keys' : (screen ?? 'welcome'));
  return (
    <div className="wizard">
      <div className={`wizard__card ${screen === 'notion' || screen === 'brain' ? 'wizard__card--wide' : ''}`}>
        <div className="wizard__progress" aria-hidden="true">
          {DOTS.map((s, i) => (
            <span key={s} className={`wizard__dot ${i <= dot ? 'wizard__dot--on' : ''}`} />
          ))}
        </div>
        {body}
      </div>
    </div>
  );
}
