/**
 * The Notion page (Wave 7b, item 3): which of the owner's databases are their
 * tasks, their projects and the companion's journal, and which column in each
 * is which. Everything is picked from their real Notion; nothing is typed but
 * the two optional pages. A column left on "not used" is never touched. Each
 * says which kinds of column it can be, because only those are offered.
 */
import { useCallback, useState, type ReactNode } from 'react';
import { useOnLeave, useRun } from '../hooks';
import { kindsOf, likely, type Column, type Role } from './notionColumns';
import { notionIdIn } from './notionIds';
import { fbFetch, type CircuitProps } from './shared';

type Kind = 'tasks' | 'projects' | 'journal';
type Source = { id: string; title: string; columns: Record<string, string> };
type Choices = Record<Kind, Source[]> & { roots: { companion: string; workspace: string } };

const KINDS: { kind: Kind; name: string; what: string }[] = [
  { kind: 'tasks', name: 'Tasks', what: 'Where your tasks live. New ones the companion adds go in the first.' },
  { kind: 'projects', name: 'Projects', what: "Your projects, for the Workshop's Projects tool." },
  { kind: 'journal', name: "The companion's journal", what: 'Where the companion writes its journal. New entries go in the first.' },
];

export function NotionCircuit({ open, ready, onBack }: CircuitProps) {
  return (
    <NotionChoices base="/fusebox/notion" on={open && ready} shown={open}>
      <button className="fusebox__back" onClick={onBack}>
        <i className="ti ti-arrow-left" aria-hidden="true" /> board
      </button>
    </NotionChoices>
  );
}

type ChoicesProps = {
  /** Where it asks. The setup wizard has this page too, at an address of its own. */
  base: string;
  /** It may ask now. */
  on: boolean;
  shown?: boolean;
  /**
   * The wizard's own buttons, in place of Save. It leaves out the optional
   * pages too: there's enough to choose that day.
   */
  foot?: (s: { changed: boolean; busy: boolean; save: () => Promise<boolean> }) => ReactNode;
  children?: ReactNode;
};

/** The page itself. */
export function NotionChoices({ base, on, shown = true, foot, children }: ChoicesProps) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const [roles, setRoles] = useState<Record<Kind, Role[]> | null>(null);
  const [columns, setColumns] = useState<Record<string, Column[] | 'loading' | 'failed'>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<Kind | null>(null);
  const [changed, setChanged] = useState(false);

  const fetchColumns = useCallback(async (id: string) => {
    setColumns((c) => ({ ...c, [id]: 'loading' }));
    try {
      const d = await (await fbFetch(`${base}/columns?id=${encodeURIComponent(id)}`)).json();
      setColumns((c) => ({ ...c, [id]: d.ok ? d.columns : 'failed' }));
      return d.ok ? (d.columns as Column[]) : null;
    } catch {
      setColumns((c) => ({ ...c, [id]: 'failed' }));
      return null;
    }
  }, [base]);

  useRun(() => {
    void (async () => {
      try {
        const d = await (await fbFetch(base)).json();
        if (!d.ok) return setMsg({ ok: false, text: d.error ?? 'The Notion page is not answering.' });
        setChoices(d.choices);
        setRoles(d.roles);
        for (const kind of ['tasks', 'projects', 'journal'] as Kind[]) for (const s of d.choices[kind] as Source[]) void fetchColumns(s.id);
      } catch {
        setMsg({ ok: false, text: 'The Notion page is not answering.' });
      }
    })();
  }, on ? 'open' : null);
  useOnLeave(shown, () => {
    setMsg(null);
    setPicking(null);
  });

  const add = async (kind: Kind, db: { id: string; title: string }) => {
    setPicking(null);
    if (!choices || choices[kind].some((s) => s.id === db.id)) return;
    const cols = await fetchColumns(db.id);
    // The name column is the database's own title: there's only ever one. The rest are theirs to check.
    const matched = cols && roles ? likely(roles[kind], cols) : {};
    setChanged(true);
    setChoices((c) => c && { ...c, [kind]: [...c[kind], { id: db.id, title: db.title, columns: matched }] });
  };
  const remove = (kind: Kind, id: string) => {
    setChanged(true);
    setChoices((c) => c && { ...c, [kind]: c[kind].filter((s) => s.id !== id) });
  };
  const match = (kind: Kind, id: string, role: string, column: string) => {
    setChanged(true);
    setChoices((c) => c && { ...c, [kind]: c[kind].map((s) => (s.id === id ? { ...s, columns: { ...s.columns, [role]: column } } : s)) });
  };

  const save = async (): Promise<boolean> => {
    if (!choices || busy) return false;
    setBusy(true);
    setMsg(null);
    const sent = { ...choices, roots: { companion: notionIdIn(choices.roots.companion), workspace: notionIdIn(choices.roots.workspace) } };
    try {
      const d = await (await fbFetch(`${base}/save`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sent) })).json();
      if (d.ok) {
        setChoices(d.choices);
        setChanged(false);
      }
      setMsg(d.ok ? { ok: true, text: 'Saved. The companion and the Workshop use it from now on.' } : { ok: false, text: d.error ?? 'Save failed.' });
      return !!d.ok;
    } catch {
      setMsg({ ok: false, text: 'Save failed: the panel is not answering.' });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!shown) return null;
  return (
    <div className="fusebox__workshop">
      {children}
      {!choices && !msg && <div className="fusebox__checking">Reading your Notion choices…</div>}
      {choices && roles && (
        <>
          {KINDS.map(({ kind, name, what }) => (
            <section key={kind} className="fusebox__notionkind">
              <div className="fusebox__seclabel">{name}</div>
              <div className="fusebox__foot">{what}</div>
              {choices[kind].map((s) => {
                const cols = columns[s.id];
                return (
                  <div key={s.id} className="fusebox__notionsource">
                    <div className="fusebox__memformrow">
                      <span className="fusebox__wslabel">{s.title || s.id}</span>
                      <span className="fusebox__memformspacer" />
                      <button className="fusebox__keybtn" onClick={() => remove(kind, s.id)}>
                        Remove
                      </button>
                    </div>
                    {cols === 'loading' && <div className="fusebox__checking">Reading its columns…</div>}
                    {cols === 'failed' && <div className="fusebox__keynote fusebox__keynote--bad">Couldn't read its columns. Is it still shared with the integration?</div>}
                    {Array.isArray(cols) &&
                      roles[kind]
                        .filter((r) => r.key !== 'title')
                        .map((r) => {
                          const fits = cols.filter((c) => r.types.includes(c.type));
                          return (
                            <div key={r.key} className="fusebox__memformrow fusebox__wsrow">
                              <span className="fusebox__wslabel">{r.label}</span>
                              <select className="fusebox__select" value={s.columns[r.key] ?? ''} onChange={(e) => match(kind, s.id, r.key, e.target.value)}>
                                <option value="">— not used —</option>
                                {fits.map((c) => (
                                  <option key={c.name} value={c.name}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                              <span className="fusebox__wskind">{fits.length ? `${kindsOf(r)} column` : `Needs a ${kindsOf(r)} column`}</span>
                            </div>
                          );
                        })}
                  </div>
                );
              })}
              {picking === kind ? (
                <Picker base={base} onPick={(db) => void add(kind, db)} onClose={() => setPicking(null)} />
              ) : (
                <button className="fusebox__keybtn" onClick={() => setPicking(kind)}>
                  + Add a database
                </button>
              )}
            </section>
          ))}

          {!foot && (
            <>
              <section className="fusebox__notionkind">
                <div className="fusebox__seclabel">Pages (optional)</div>
                <div className="fusebox__foot">If you set these, the Workshop's Notion search groups what it finds under them. Paste each page's link.</div>
                {(
                  [
                    ['companion', "The companion's page"],
                    ['workspace', 'Your workspace page'],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key} className="fusebox__memformrow fusebox__wsrow">
                    <span className="fusebox__wslabel">{label}</span>
                    <input
                      className="fusebox__keyinput fusebox__wsid"
                      value={choices.roots[key]}
                      spellCheck={false}
                      onChange={(e) => setChoices((c) => c && { ...c, roots: { ...c.roots, [key]: e.target.value } })}
                    />
                  </div>
                ))}
              </section>

              <div className="fusebox__memformrow">
                <span className="fusebox__memformspacer" />
                <button className="fusebox__keybtn fusebox__keybtn--primary" disabled={busy} onClick={() => void save()}>
                  {busy ? 'Saving…' : 'Save'}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {msg && <div className={`fusebox__keynote ${msg.ok ? '' : 'fusebox__keynote--bad'}`}>{msg.text}</div>}
      {foot?.({ changed, busy, save })}
    </div>
  );
}

/** The databases the Notion token can see: a search, and a page at a time. */
function Picker({ base, onPick, onClose }: { base: string; onPick: (db: { id: string; title: string }) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ id: string; title: string }[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const look = useCallback(async (query: string, cursor: string | null) => {
    setErr(null);
    try {
      const params = new URLSearchParams({ ...(query ? { q: query } : {}), ...(cursor ? { cursor } : {}) });
      const d = await (await fbFetch(`${base}/databases?${params}`)).json();
      if (!d.ok) return setErr(d.error ?? 'Notion is not answering.');
      setFound((f) => (cursor && f ? [...f, ...d.databases] : d.databases));
      setNext(d.next);
    } catch {
      setErr('Notion is not answering.');
    }
  }, [base]);
  useRun(() => void look('', null), 'first');

  return (
    <div className="fusebox__wspicker">
      <div className="fusebox__memformrow">
        <input
          className="fusebox__keyinput"
          placeholder="Search your Notion databases"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void look(q, null)}
        />
        <button className="fusebox__keybtn" onClick={() => void look(q, null)}>
          Search
        </button>
        <button className="fusebox__keybtn" onClick={onClose}>
          Cancel
        </button>
      </div>
      {!found && !err && <div className="fusebox__checking">Asking Notion…</div>}
      {err && <div className="fusebox__keynote fusebox__keynote--bad">{err}</div>}
      {found?.map((d) => (
        <button key={d.id} className="fusebox__notionpick" onClick={() => onPick(d)}>
          {d.title}
        </button>
      ))}
      {found && found.length === 0 && <div className="fusebox__checking">None found. In Notion, open your Haven connection, then Content access, then Edit access. Choose the pages your databases are on.</div>}
      {next && (
        <button className="fusebox__keybtn" onClick={() => void look(q, next)}>
          More
        </button>
      )}
    </div>
  );
}
