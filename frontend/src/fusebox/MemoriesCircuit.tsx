/**
 * The Memories circuit: the spine. Browse, edit, archive, import.
 */
import { useState, useCallback, useEffect, useRef } from 'react';
import { formHeld } from '../fuseboxDraft';
import { useIdentity } from '../identity';
import { agoLabel, useOnLeave } from '../hooks';
import { Labelled } from './Labelled';
import { fbFetch, type CircuitProps } from './shared';


// Client-side hints only — the server validates against the same lists
// exported from tools.ts, which remain the single source of truth.
const MEM_TYPES = ['anchor', 'canon', 'daily', 'resolved', 'roleplay', 'weekly'];
const MEM_CATEGORIES = [
  'dynamic', 'general', 'health', 'identity', 'leisure', 'lore', 'patterns',
  'people', 'places', 'preferences', 'projects', 'rituals', 'routines',
  'stressors', 'systems', 'work',
];

type MemRow = {
  id: string;
  type: string;
  category: string;
  title: string;
  content: string;
  tags: string[] | null;
  core: boolean;
  active: boolean;
  entry_date: string | null;
  created_at: string;
  updated_at: string | null;
  // false: no embedding, so Jay can never recall it by meaning. null: the
  // check itself failed, so the panel says nothing rather than guess.
  has_embedding?: boolean | null;
};
type SpineStats = { core_count: number | null; always_on_count: number; approx_tokens: number };
type MemForm = {
  id: string | null; // null = adding new
  title: string;
  content: string;
  type: string;
  category: string;
  tags: string; // comma-separated in the form
  entry_date: string;
  core: boolean;
  active: boolean;
};
export function MemoriesCircuit({ open, ready, onBack }: CircuitProps) {
  const { companion_name } = useIdentity();

  // ── Memories circuit state ────────────────────────────────────────────────
  const [memRows, setMemRows] = useState<MemRow[] | null>(null);
  const [memSpine, setMemSpine] = useState<SpineStats | null>(null);
  // How many memories have no embedding, across the whole table (not just the
  // rows the filters show). null = not known.
  const [memMissing, setMemMissing] = useState<number | null>(null);
  const [embedReport, setEmbedReport] = useState<{ ok: boolean; text: string } | null>(null);
  const [memErr, setMemErr] = useState('');
  const [memFilters, setMemFilters] = useState({
    type: '',
    category: '',
    core: '',
    active: 'active',
    q: '',
  });
  const [memForm, setMemForm] = useState<MemForm | null>(null);
  // The form as it was when it opened, so a half-written memory can be told
  // from one she only looked at.
  const [memOpened, setMemOpened] = useState<MemForm | null>(null);
  const memFormRef = useRef<HTMLDivElement>(null);
  const [memBusy, setMemBusy] = useState(false);
  const [memMsg, setMemMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [memArmed, setMemArmed] = useState<string | null>(null); // delete two-tap
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importReport, setImportReport] = useState<string | null>(null);

  const loadMemories = useCallback(async () => {
    setMemErr('');
    const p = new URLSearchParams();
    if (memFilters.type) p.set('type', memFilters.type);
    if (memFilters.category) p.set('category', memFilters.category);
    if (memFilters.core) p.set('core', memFilters.core);
    if (memFilters.active) p.set('active', memFilters.active);
    if (memFilters.q.trim()) p.set('q', memFilters.q.trim());
    try {
      const res = await fbFetch(`/fusebox/memories?${p.toString()}`);
      const data = await res.json();
      if (data.ok) {
        setMemRows(data.memories);
        setMemSpine(data.spine);
        setMemMissing(typeof data.missing_embeddings === 'number' ? data.missing_embeddings : null);
      } else {
        setMemErr(data.error ?? 'The memories circuit is not answering.');
      }
    } catch {
      setMemErr('The memories circuit is not answering.');
    }
  }, [memFilters]);

  // Give every memory that has no embedding one. Safe to press twice: a row
  // that already has a vector is never touched.
  const embedMissingMemories = useCallback(async () => {
    if (memBusy) return;
    setMemBusy(true);
    setEmbedReport({ ok: true, text: 'Embedding…' });
    try {
      const res = await fbFetch('/fusebox/memories/embed-missing', { method: 'POST' });
      const data = await res.json();
      if (data.ok) {
        const failures = (data.failed as Array<{ title: string; error: string }>) ?? [];
        setEmbedReport({
          ok: failures.length === 0,
          text:
            `Embedded ${data.embedded}.` +
            (failures.length
              ? ` ${failures.length} didn't take: ${failures.map((f) => `"${f.title}" (${f.error})`).join('; ')}`
              : data.remaining > 0
                ? ` ${data.remaining} still to do — press again.`
                : ' Every memory has one now.'),
        });
        loadMemories();
      } else {
        setEmbedReport({ ok: false, text: data.error ?? 'Embedding failed. Nothing was changed.' });
      }
    } catch {
      setEmbedReport({ ok: false, text: 'Embedding failed — the panel is not answering.' });
    } finally {
      setMemBusy(false);
    }
  }, [memBusy, loadMemories]);

  // Load on entry and whenever filters settle (400ms debounce covers typing
  // in the search box; selects settle instantly under the same timer).
  useEffect(() => {
    if (!open || !ready) return;
    const t = setTimeout(loadMemories, 400);
    return () => clearTimeout(t);
  }, [open, ready, loadMemories]);
  useOnLeave(open, () => {
    // A half-written memory is still here when she comes back.
    if (!formHeld(memForm, memOpened)) setMemForm(null);
    setMemMsg(null);
    setMemArmed(null);
    setImportOpen(false);
    setImportReport(null);
  });

  const openMemForm = useCallback((row: MemRow | null) => {
    if (formHeld(memForm, memOpened)) {
      setMemMsg({ ok: false, text: 'This one has unsaved changes. Save it or cancel it first.' });
      memFormRef.current?.scrollIntoView({ block: 'nearest' });
      return;
    }
    setMemMsg(null);
    const form: MemForm = row
      ? {
          id: row.id,
          title: row.title,
          content: row.content,
          type: row.type,
          category: row.category,
          tags: (row.tags ?? []).join(', '),
          entry_date: row.entry_date ?? '',
          core: row.core,
          active: row.active,
        }
      : {
          id: null,
          title: '',
          content: '',
          type: 'canon',
          category: 'general',
          tags: '',
          entry_date: '',
          core: false,
          active: true,
        };
    setMemOpened(form);
    setMemForm(form);
  }, [memForm, memOpened]);

  const saveMemForm = useCallback(async () => {
    if (!memForm || memBusy) return;
    setMemBusy(true);
    setMemMsg(null);
    const payload = {
      title: memForm.title,
      content: memForm.content,
      type: memForm.type,
      category: memForm.category,
      tags: memForm.tags.split(',').map((t) => t.trim()).filter(Boolean),
      entry_date: memForm.entry_date || undefined,
      core: memForm.core,
      active: memForm.active,
    };
    try {
      const res = await fbFetch(
        memForm.id ? `/fusebox/memories/${memForm.id}/save` : '/fusebox/memories',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const data = await res.json();
      if (data.ok) {
        setMemMsg({
          ok: true,
          text: memForm.id
            ? data.reembedded
              ? 'Saved — the vector was re-embedded with the new text.'
              : 'Saved — text unchanged, vector untouched.'
            : 'Added, embedded on the way in.',
        });
        setMemForm(null);
        loadMemories();
      } else {
        setMemMsg({ ok: false, text: data.error ?? 'Save failed.' });
      }
    } catch {
      setMemMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setMemBusy(false);
    }
  }, [memForm, memBusy, loadMemories]);

  const toggleMemActive = useCallback(
    async (row: MemRow) => {
      if (memBusy) return;
      setMemBusy(true);
      setMemMsg(null);
      try {
        const res = await fbFetch(`/fusebox/memories/${row.id}/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ active: !row.active }),
        });
        const data = await res.json();
        if (data.ok) {
          setMemMsg({ ok: true, text: row.active ? `Archived "${row.title}".` : `Restored "${row.title}".` });
          loadMemories();
        } else {
          setMemMsg({ ok: false, text: data.error ?? 'Archive failed.' });
        }
      } catch {
        setMemMsg({ ok: false, text: 'Archive failed — the panel is not answering.' });
      } finally {
        setMemBusy(false);
      }
    },
    [memBusy, loadMemories],
  );

  const deleteMem = useCallback(
    async (row: MemRow) => {
      if (memArmed !== row.id) {
        setMemArmed(row.id);
        setTimeout(() => setMemArmed((a) => (a === row.id ? null : a)), 3000);
        return;
      }
      setMemArmed(null);
      setMemBusy(true);
      setMemMsg(null);
      try {
        const res = await fbFetch(`/fusebox/memories/${row.id}/delete`, { method: 'POST' });
        const data = await res.json();
        setMemMsg(
          data.ok
            ? { ok: true, text: `Deleted "${row.title}" — gone for good.` }
            : { ok: false, text: data.error ?? 'Delete failed.' },
        );
        if (data.ok) loadMemories();
      } catch {
        setMemMsg({ ok: false, text: 'Delete failed — the panel is not answering.' });
      } finally {
        setMemBusy(false);
      }
    },
    [memArmed, loadMemories],
  );

  const runImport = useCallback(async () => {
    if (memBusy || !importText.trim()) return;
    let rows: unknown;
    try {
      rows = JSON.parse(importText);
    } catch {
      setImportReport('That is not valid JSON — expected an array of memory rows.');
      return;
    }
    setMemBusy(true);
    setImportReport('Importing — every row embeds on the way in…');
    try {
      const res = await fbFetch('/fusebox/memories/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows }),
      });
      const data = await res.json();
      if (data.ok) {
        const failures = (data.failed as Array<{ index: number; title: string; error: string }>) ?? [];
        setImportReport(
          `Inserted ${data.inserted}.` +
            (failures.length
              ? ` Failed ${failures.length}: ${failures
                  .map((f) => `#${f.index} "${f.title}" (${f.error})`)
                  .join('; ')}`
              : ' No failures.'),
        );
        if (data.inserted > 0) {
          setImportText('');
          loadMemories();
        }
      } else {
        setImportReport(data.error ?? 'Import failed.');
      }
    } catch {
      setImportReport('Import failed — the panel is not answering.');
    } finally {
      setMemBusy(false);
    }
  }, [memBusy, importText, loadMemories]);

  if (!open) return null;
  return (
    <div className="fusebox__memories">
      <button className="fusebox__back" onClick={onBack}>
        <i className="ti ti-arrow-left" aria-hidden="true" /> board
      </button>

      {/* §9's counter — the named defence against the spine quietly
          bloating every call. Not decoration. */}
      {memSpine && (
        <div className="fusebox__spine">
          <i className="ti ti-backbone" aria-hidden="true" />
          {memSpine.core_count ?? '?'} core · {memSpine.always_on_count} always-on rows ·
          ≈{memSpine.always_on_count ? memSpine.approx_tokens.toLocaleString() : 0} tokens on every call
        </div>
      )}

      {/* A memory with no embedding can never be recalled by meaning,
          and nothing errors — so it is said here, out loud (audit 3.13). */}
      {memMissing !== null && memMissing > 0 && (
        <div className="fusebox__spine fusebox__spine--warn">
          <i className="ti ti-alert-triangle" aria-hidden="true" />
          <span>
            {memMissing} {memMissing === 1 ? 'memory has' : 'memories have'} no embedding, so {companion_name} can't find{' '}
            {memMissing === 1 ? 'it' : 'them'} by meaning.
          </span>
          <button className="fusebox__keybtn fusebox__keybtn--primary" disabled={memBusy} onClick={embedMissingMemories}>
            {memBusy ? 'Working…' : 'Embed them'}
          </button>
        </div>
      )}
      {embedReport && (
        <div className={`fusebox__keynote ${embedReport.ok ? '' : 'fusebox__keynote--bad'}`}>{embedReport.text}</div>
      )}

      <div className="fusebox__memfilters">
        <Labelled as="Type">
          <select
            className="fusebox__select"
            value={memFilters.type}
            onChange={(e) => setMemFilters((f) => ({ ...f, type: e.target.value }))}
          >
            <option value="">all types</option>
            {MEM_TYPES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </Labelled>
        <Labelled as="Category">
          <select
            className="fusebox__select"
            value={memFilters.category}
            onChange={(e) => setMemFilters((f) => ({ ...f, category: e.target.value }))}
          >
            <option value="">all categories</option>
            {MEM_CATEGORIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </Labelled>
        <Labelled as="Core">
          <select
            className="fusebox__select"
            value={memFilters.core}
            onChange={(e) => setMemFilters((f) => ({ ...f, core: e.target.value }))}
          >
            <option value="">core + non</option>
            <option value="core">core only</option>
            <option value="non">non-core</option>
          </select>
        </Labelled>
        <Labelled as="Show">
          <select
            className="fusebox__select"
            value={memFilters.active}
            onChange={(e) => setMemFilters((f) => ({ ...f, active: e.target.value }))}
          >
            <option value="active">active</option>
            <option value="archived">archived</option>
            <option value="all">all</option>
          </select>
        </Labelled>
        <Labelled as="Search">
          <input
            className="fusebox__keyinput fusebox__memsearch"
            placeholder="Search title & content"
            value={memFilters.q}
            onChange={(e) => setMemFilters((f) => ({ ...f, q: e.target.value }))}
          />
        </Labelled>
        <button className="fusebox__keybtn fusebox__keybtn--primary" onClick={() => openMemForm(null)}>
          Add
        </button>
        <button className="fusebox__keybtn" onClick={() => setImportOpen((o) => !o)}>
          Import
        </button>
      </div>

      {importOpen && (
        <div className="fusebox__import">
          <textarea
            className="fusebox__editor fusebox__importbox"
            placeholder='JSON array: [{"title","content","type","category","tags"?,"entry_date"?,"core"?,"active"?,"created_at"?}, …] — max 200 rows per batch'
            value={importText}
            spellCheck={false}
            onChange={(e) => setImportText(e.target.value)}
          />
          <div className="fusebox__saverow">
            <span className="fusebox__edithint">
              Every row embeds on the way in — a bad row is reported by index, never fatal.
            </span>
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={memBusy || !importText.trim()}
              onClick={runImport}
            >
              {memBusy ? 'Importing…' : 'Run import'}
            </button>
          </div>
          {importReport && <div className="fusebox__keynote">{importReport}</div>}
        </div>
      )}

      {memForm && (
        <div className="fusebox__memform" ref={memFormRef}>
          <div className="fusebox__seclabel">
            {memForm.id ? 'Edit memory' : 'New memory'}
          </div>
          <Labelled as="Title">
            <input
              className="fusebox__keyinput"
              value={memForm.title}
              onChange={(e) => setMemForm((f) => f && { ...f, title: e.target.value })}
            />
          </Labelled>
          <Labelled as="What to remember">
            <textarea
              className="fusebox__editor fusebox__memcontent"
              value={memForm.content}
              spellCheck={false}
              onChange={(e) => setMemForm((f) => f && { ...f, content: e.target.value })}
            />
          </Labelled>
          <div className="fusebox__memformrow">
            <Labelled as="Type">
              <select
                className="fusebox__select"
                value={memForm.type}
                onChange={(e) => setMemForm((f) => f && { ...f, type: e.target.value })}
              >
                {MEM_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </Labelled>
            <Labelled as="Category">
              <select
                className="fusebox__select"
                value={memForm.category}
                onChange={(e) => setMemForm((f) => f && { ...f, category: e.target.value })}
              >
                {MEM_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </Labelled>
            {(memForm.type === 'daily' || memForm.type === 'weekly') && (
              <input
                type="date"
                className="fusebox__keyinput"
                value={memForm.entry_date}
                onChange={(e) => setMemForm((f) => f && { ...f, entry_date: e.target.value })}
              />
            )}
            <Labelled as="Tags">
              <input
                className="fusebox__keyinput"
                placeholder="tags, comma, separated"
                value={memForm.tags}
                onChange={(e) => setMemForm((f) => f && { ...f, tags: e.target.value })}
              />
            </Labelled>
          </div>
          <div className="fusebox__memformrow">
            <label className="fusebox__check">
              <input
                type="checkbox"
                checked={memForm.core}
                onChange={(e) => setMemForm((f) => f && { ...f, core: e.target.checked })}
              />
              core (rides every call)
            </label>
            <label className="fusebox__check">
              <input
                type="checkbox"
                checked={memForm.active}
                onChange={(e) => setMemForm((f) => f && { ...f, active: e.target.checked })}
              />
              active
            </label>
            <span className="fusebox__memformspacer" />
            <button className="fusebox__keybtn" onClick={() => { setMemForm(null); setMemMsg(null); }}>
              Cancel
            </button>
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={memBusy || !memForm.title.trim() || !memForm.content.trim()}
              onClick={saveMemForm}
            >
              {memBusy ? 'Saving…' : memForm.id ? 'Save' : 'Add memory'}
            </button>
          </div>
        </div>
      )}

      {memMsg && (
        <div className={`fusebox__keynote ${memMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
          {memMsg.text}
        </div>
      )}
      {memErr && <div className="fusebox__keyserr">{memErr}</div>}
      {!memRows && !memErr && <div className="fusebox__checking">Reading the spine…</div>}

      {memRows?.map((m) => (
        <div key={m.id} className={`fusebox__keyrow ${m.active ? '' : 'fusebox__memrow--archived'}`}>
          <div className="fusebox__keymain">
            <span
              className={`fusebox__keydot ${m.core ? 'fusebox__keydot--core' : m.active ? 'fusebox__keydot--set' : ''}`}
              title={m.core ? 'Core — rides every call' : m.active ? 'Active' : 'Archived'}
            />
            <div className="fusebox__keyid">
              <span className="fusebox__memtitle">{m.title}</span>
              <span className="fusebox__keyconsumer">
                {m.type} · {m.category}
                {m.entry_date ? ` · ${m.entry_date}` : ''}
                {m.tags?.length ? ` · ${m.tags.join(', ')}` : ''}
                {m.has_embedding === false && <span className="fusebox__noembed"> · no embedding</span>}
              </span>
            </div>
            <span className="fusebox__keymeta">
              {m.updated_at ? agoLabel(new Date(m.updated_at).getTime()) : ''}
            </span>
            <div className="fusebox__keyactions">
              <button className="fusebox__keybtn" disabled={memBusy} onClick={() => openMemForm(m)}>
                Edit
              </button>
              <button className="fusebox__keybtn" disabled={memBusy} onClick={() => toggleMemActive(m)}>
                {m.active ? 'Archive' : 'Restore'}
              </button>
              <button
                className={`fusebox__keybtn ${memArmed === m.id ? 'fusebox__keybtn--armed' : ''}`}
                disabled={memBusy}
                onClick={() => deleteMem(m)}
              >
                {memArmed === m.id ? 'Sure?' : 'Delete'}
              </button>
            </div>
          </div>
          <div className="fusebox__memcontentline">{m.content}</div>
        </div>
      ))}
      {memRows && memRows.length === 0 && (
        <div className="fusebox__checking">Nothing matches these filters.</div>
      )}
    </div>
  );
}
