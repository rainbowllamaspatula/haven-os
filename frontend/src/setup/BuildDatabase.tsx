/**
 * The setup wizard's Supabase step: the owner gives permission, picks a city, and the
 * house builds its own database (backend supabase-door.ts).
 *
 * Permission comes from the Connect button, which goes to Supabase and back
 * (backend supabase-connect.ts). If that isn't working there's a token to paste: it
 * stays on this page until the database answers, and is never kept.
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';

/** What Supabase's answer left in the address, taken out of it at once. Null: they haven't just been there. */
function justBack(): { code: string; nonce: string } | 'no' | null {
  const said = new URLSearchParams(location.hash.slice(1));
  const code = said.get('connect');
  if (!code) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return code === 'no' ? 'no' : { code, nonce: said.get('nonce') ?? '' };
}

/** Where a database can live, and whose clock is near it. Supabase's names for the places, and people's. */
const CITIES: [code: string, name: string, near: RegExp][] = [
  ['ap-southeast-2', 'Sydney', /^(Australia|Antarctica)\/|^Pacific\/(Auckland|Fiji|Noumea|Guam|Port_Moresby)/],
  ['ap-southeast-1', 'Singapore', /^Asia\/(Singapore|Kuala|Jakarta|Bangkok|Manila|Ho_Chi|Saigon|Makassar|Brunei)/],
  ['ap-northeast-1', 'Tokyo', /^Asia\/(Tokyo|Vladivostok)/],
  ['ap-northeast-2', 'Seoul', /^Asia\/(Seoul|Pyongyang)/],
  ['ap-east-1', 'Hong Kong', /^Asia\/(Hong_Kong|Shanghai|Taipei|Macau|Ulaanbaatar)/],
  ['ap-south-1', 'Mumbai', /^Asia\/|^Indian\//],
  ['eu-west-2', 'London', /^Europe\/(London|Jersey|Guernsey|Isle_of_Man)|^Africa\//],
  ['eu-west-1', 'Ireland', /^Europe\/Dublin|^Atlantic\//],
  ['eu-west-3', 'Paris', /^Europe\/(Paris|Madrid|Lisbon|Brussels|Monaco|Andorra)/],
  ['eu-central-2', 'Zurich', /^Europe\/(Zurich|Vaduz)/],
  ['eu-north-1', 'Stockholm', /^Europe\/(Stockholm|Oslo|Helsinki|Copenhagen|Tallinn|Riga|Vilnius)/],
  ['eu-central-1', 'Frankfurt', /^Europe\//],
  ['ca-central-1', 'Canada (Montreal)', /^America\/(Toronto|Montreal|Halifax|Regina|St_Johns|Moncton)/],
  ['us-west-1', 'California', /^America\/(Los_Angeles|Tijuana)|^Pacific\//],
  ['us-west-2', 'Oregon', /^America\/(Vancouver|Edmonton|Denver|Boise|Phoenix|Anchorage|Whitehorse)/],
  ['us-east-2', 'Ohio', /^America\/(Chicago|Detroit|Indiana|Menominee|Mexico_City)/],
  ['sa-east-1', 'São Paulo', /^America\/(Sao_Paulo|Argentina|Buenos|Santiago|Bogota|Lima|La_Paz|Montevideo|Asuncion|Caracas|Bahia|Fortaleza|Recife|Manaus)/],
  ['us-east-1', 'Virginia', /^America\//],
];
const nearest = (): string => {
  let zone = '';
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    // No clock to go by: the first one, and they can change it.
  }
  return (CITIES.find(([, , near]) => near.test(zone)) ?? CITIES[0])[0];
};

const TOKENS = 'https://supabase.com/dashboard/account/tokens';
/** In the order of Supabase's own page, under the headings it folds them away in (its Generate token page, December 2026). */
const PERMISSIONS: [section: string, inIt: [what: string, how: string][]][] = [
  ['Project', [['Project settings', 'Read only']]],
  ['Database', [['Database', 'Read and write']]],
  ['Application services', [['API keys', 'Read only'], ['API key secrets', 'Read only']]],
  ['Account and organization', [['Organizations', 'Read only'], ['Organization projects', 'Read and write']]],
];

const SAYS = {
  project: 'Supabase is getting your project ready…',
  tables: 'Building your database…',
  key: 'Checking that it opens…',
};
const PAUSE_MS = 3000;
const LONG_MS = 5 * 60_000;

type Said = {
  ok: boolean;
  error?: string;
  /** Where Connect goes. Null: the connect service isn't there. */
  to?: string | null;
  /** The permission's gone, so it has to be given again. */
  reconnect?: boolean;
  database?: 'none' | 'made' | 'shut' | 'ready';
  organisations?: { slug: string; name: string }[];
  built?: { is: 'ready' } | { is: 'waiting'; for: keyof typeof SAYS; why?: string };
};

export function BuildDatabase({ secret, onReady }: { secret: string; onReady: () => void }) {
  const [token, setToken] = useState('');
  // The other way in: a token, pasted.
  const [pasting, setPasting] = useState(false);
  const [found, setFound] = useState<Said | null>(null);
  const [organisation, setOrganisation] = useState('');
  const [city, setCity] = useState(nearest);
  const [doing, setDoing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  async function ask(what: string, more: Record<string, string> = {}): Promise<Said> {
    try {
      const res = await api(`/setup/${what}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_secret: secret, ...(pasting ? { token } : {}), ...more }),
      });
      return (await res.json()) as Said;
    } catch {
      return { ok: false, error: "Couldn't reach your house. Check you're online, then try again." };
    }
  }

  function stop(said: Said) {
    setDoing(null);
    if (said.reconnect) setFound(null);
    setError(said.error ?? 'Something went wrong. Try again in a moment.');
  }

  async function connect() {
    setError(null);
    setDoing('Going to Supabase…');
    const said = await ask('connect/start');
    if (!said.ok) return stop(said);
    if (said.to) return location.assign(said.to);
    setPasting(true);
    stop({ ok: false, error: "Haven's connect service isn't answering just now. You can use a token instead." });
  }

  // Once, when the page opens: they may have just come back from Supabase, or be carrying on.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const back = justBack();
    // Typed the secret a moment ago: they've only now got here, so there's nothing to carry on with.
    if (back === null && secret) return;
    void (async () => {
      if (back === null) {
        // The page was closed, or loaded again. If there's still permission, go on from where it was.
        const said = await ask('database/look');
        return said.ok ? goOn(said) : undefined;
      }
      if (back === 'no') return setError("Supabase didn't get your permission, so nothing was made. Press the button to try again.");
      setDoing('Checking the permission…');
      const said = await ask('connect/finish', back);
      if (said.ok) await look();
      else stop(said);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on purpose: a code can only be used one time
  }, []);

  async function look() {
    setError(null);
    setDoing('Looking…');
    const said = await ask('database/look');
    if (!said.ok) return stop(said);
    await goOn(said);
  }

  async function goOn(said: Said) {
    setDoing(null);
    setFound(said);
    setOrganisation(said.organisations?.[0]?.slug ?? '');
    // One that's been started, or that only lost its key, has nothing more to ask.
    if (said.database !== 'none') await build();
  }

  async function make() {
    setError(null);
    setDoing('Asking Supabase for a project…');
    const said = await ask('database/make', { organisation, city });
    if (!said.ok) return stop(said);
    await build();
  }

  async function build() {
    setError(null);
    setDoing(SAYS.project);
    const started = Date.now();
    while (here.current) {
      const said = await ask('database/build');
      if (!here.current) return;
      if (!said.ok) {
        // What there is may have changed (a project deleted in Supabase, say), so ask afresh.
        const now = said.reconnect ? null : await ask('database/look');
        setFound(now?.ok ? now : null);
        return stop(said);
      }
      if (said.built?.is !== 'waiting') {
        setToken('');
        setDoing('Your database is ready.');
        return onReady();
      }
      if (Date.now() - started > LONG_MS) {
        return stop({
          ok: false,
          error: `It's taking longer than it should${said.built.why ? ` (Supabase says: ${said.built.why})` : ''}. Nothing is lost. Press the button to carry on.`,
        });
      }
      setDoing(SAYS[said.built.for]);
      await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
  }

  const pick = found?.database === 'none';
  const nowhere = pick && !found.organisations?.length;
  return (
    <>
      <h1 className="wizard__title">Your own database</h1>
      {!found && !pasting && (
        <>
          <p className="wizard__text">
            Everything in your house is kept in your own Supabase account. Press the button, sign in to Supabase and give Haven
            permission. Your house then makes its database by itself.
          </p>
          <p className="wizard__text">
            <b>No account yet?</b> Make a free one on the way. Supabase will ask you for an <b>organization</b>, which is only a
            folder for your projects. Give it any name, and press <b>Create organization</b>.
          </p>
          <p className="wizard__text">
            The permission goes through Haven&apos;s own connect service, which keeps nothing. Your house gives it back when the
            database is ready.
          </p>
        </>
      )}
      {!found && pasting && (
        <>
          <p className="wizard__text">
            Everything in your house is kept in your own Supabase account. Give the house permission to build there, once, and it
            does the rest.
          </p>
          <ol className="wizard__steps">
            <li>
              Open{' '}
              <a href={TOKENS} target="_blank" rel="noreferrer">
                your Supabase access tokens
              </a>{' '}
              and press <b>Generate new token</b>. Name it <b>Haven</b>. For <b>Expires in</b>, choose the shortest time. It&apos;s
              only needed for a few minutes.
            </li>
            <li>
              Under <b>Resource access</b>, choose <b>Organization</b>, then pick yours from the list.
            </li>
            <li>
              Under <b>Permissions</b>, open these four sections and set only these:
              <dl className="wizard__sections">
                {PERMISSIONS.map(([section, inIt]) => (
                  <div key={section}>
                    <dt>{section}</dt>
                    {inIt.map(([what, how]) => (
                      <dd key={what}>
                        {what}: <b>{how}</b>
                      </dd>
                    ))}
                  </div>
                ))}
              </dl>
            </li>
            <li>
              Press <b>Review access</b>. Supabase marks the token <b>High risk</b>, because it can make a project and build in it.
              That&apos;s expected. Press <b>Create token</b>, copy it, and paste it here. Your house uses it now and doesn&apos;t keep
              it, and you can delete it in Supabase when your database is ready.
            </li>
          </ol>
          <label className="wizard__field">
            <span>Supabase access token</span>
            <input type="password" value={token} autoComplete="off" placeholder="sbp_…" onChange={(e) => setToken(e.target.value)} />
          </label>
        </>
      )}

      {nowhere && !doing && (
        <p className="wizard__text">
          Your Supabase account has nowhere to put a project yet. Make an organisation at{' '}
          <a href="https://supabase.com/dashboard/new" target="_blank" rel="noreferrer">
            supabase.com/dashboard/new
          </a>{' '}
          (the free plan is fine), then come back and look again.
        </p>
      )}
      {pick && !doing && !!found.organisations?.length && (
        <>
          <p className="wizard__text">That works. One thing to choose: where your database lives. The nearest city to you is quickest.</p>
          <label className="wizard__field">
            <span>City</span>
            <select value={city} onChange={(e) => setCity(e.target.value)}>
              {CITIES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {found.organisations.length > 1 && (
            <label className="wizard__field">
              <span>Supabase organisation</span>
              <select value={organisation} onChange={(e) => setOrganisation(e.target.value)}>
                {found.organisations.map((o) => (
                  <option key={o.slug} value={o.slug}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}

      {doing && (
        <p className="wizard__doing" role="status">
          {doing}
        </p>
      )}
      {!doing && !found && !pasting && (
        <button className="wizard__go" onClick={() => void connect()}>
          Connect Supabase
        </button>
      )}
      {!doing && (found || pasting) && (
        <button className="wizard__go" disabled={pasting && !token.trim()} onClick={() => void (!found || nowhere ? look() : pick ? make() : build())}>
          {!found ? 'Next' : nowhere ? 'Look again' : pick ? 'Build my database' : 'Carry on'}
        </button>
      )}
      {error && <p className="wizard__err">{error}</p>}
      {!doing && !found && (
        <button
          className="wizard__other"
          onClick={() => {
            setError(null);
            setPasting(!pasting);
          }}
        >
          {pasting ? 'Use the Connect button instead' : "Connect isn't working? Use a token instead"}
        </button>
      )}
    </>
  );
}
