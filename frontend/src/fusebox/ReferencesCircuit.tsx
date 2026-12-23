/**
 * The References circuit: the Gallery's reference bank. Faces, places, uploads.
 */
import { useState, useRef, useCallback } from 'react';
import { apiUrl } from '../api';
import { useRun, useOnLeave } from '../hooks';
import { Labelled } from './Labelled';
import { fbFetch, type CircuitProps } from './shared';


type RefRow = {
  id: string;
  slug: string;
  kind: 'character' | 'location';
  display_name: string;
  description: string;
  storage_path: string;
  active: boolean;
  created_at: string;
};
const REF_MAX_MB = 10;
export function ReferencesCircuit({ open, ready, onBack }: CircuitProps) {

  // ── References circuit state ──────────────────────────────────────────────
  const [refRows, setRefRows] = useState<RefRow[] | null>(null);
  const [refErr, setRefErr] = useState('');
  const [refMsg, setRefMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [refBusy, setRefBusy] = useState(false);
  const [refArmed, setRefArmed] = useState<string | null>(null);
  // The editor: null closed; id null = new reference.
  const [refForm, setRefForm] = useState<{
    id: string | null;
    slug: string;
    kind: 'character' | 'location';
    display_name: string;
    description: string;
    active: boolean;
  } | null>(null);
  const refFileRef = useRef<HTMLInputElement>(null);

  const loadRefs = useCallback(async () => {
    setRefErr('');
    try {
      const res = await fbFetch('/fusebox/references');
      const data = await res.json();
      if (data.ok) setRefRows(data.references);
      else setRefErr(data.error ?? 'The references circuit is not answering.');
    } catch {
      setRefErr('The references circuit is not answering.');
    }
  }, []);

  useRun(loadRefs, open && ready ? 'open' : null);
  useOnLeave(open, () => {
    setRefForm(null);
    setRefMsg(null);
    setRefArmed(null);
  });

  const saveRef = useCallback(async () => {
    if (!refForm || refBusy) return;
    const file = refFileRef.current?.files?.[0] ?? null;
    if (!refForm.id && !file) {
      setRefMsg({ ok: false, text: 'A new reference needs an image.' });
      return;
    }
    // The 10 MiB door, checked client-side too so an oversized file never
    // even uploads — the server enforces the same line regardless.
    if (file && file.size > REF_MAX_MB * 1024 * 1024) {
      setRefMsg({
        ok: false,
        text: `That image is ${(file.size / (1024 * 1024)).toFixed(1)} MiB — getimg caps references at ${REF_MAX_MB} MiB. Re-export it smaller.`,
      });
      return;
    }
    setRefBusy(true);
    setRefMsg(null);
    try {
      let res: Response;
      if (file || !refForm.id) {
        // New reference, or image replacement: the multipart upsert-by-slug.
        const form = new FormData();
        form.set('slug', refForm.slug);
        form.set('kind', refForm.kind);
        form.set('display_name', refForm.display_name);
        form.set('description', refForm.description);
        form.set('active', String(refForm.active));
        if (file) form.set('image', file);
        res = await fbFetch('/fusebox/references', { method: 'POST', body: form });
      } else {
        // Words-only edit: JSON by id, image untouched.
        res = await fbFetch(`/fusebox/references/${refForm.id}/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            display_name: refForm.display_name,
            description: refForm.description,
            kind: refForm.kind,
            active: refForm.active,
          }),
        });
      }
      const data = await res.json();
      if (data.ok) {
        setRefMsg({
          ok: true,
          text: data.created
            ? `Reference "${refForm.slug}" created — it is in the Gallery composer now, no deploy.`
            : 'Saved. The render pass reads the new words on its next generation.',
        });
        setRefForm(null);
        if (refFileRef.current) refFileRef.current.value = '';
        loadRefs();
      } else {
        setRefMsg({ ok: false, text: data.error ?? 'Save failed.' });
      }
    } catch {
      setRefMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setRefBusy(false);
    }
  }, [refForm, refBusy, loadRefs]);

  const toggleRefActive = useCallback(
    async (row: RefRow) => {
      if (refBusy) return;
      setRefBusy(true);
      setRefMsg(null);
      try {
        const res = await fbFetch(`/fusebox/references/${row.id}/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ active: !row.active }),
        });
        const data = await res.json();
        setRefMsg(
          data.ok
            ? { ok: true, text: row.active ? `"${row.slug}" hidden from the composer.` : `"${row.slug}" back in the composer.` }
            : { ok: false, text: data.error ?? 'Update failed.' },
        );
        if (data.ok) loadRefs();
      } catch {
        setRefMsg({ ok: false, text: 'Update failed — the panel is not answering.' });
      } finally {
        setRefBusy(false);
      }
    },
    [refBusy, loadRefs],
  );

  const deleteRef = useCallback(
    async (row: RefRow) => {
      if (refArmed !== row.id) {
        setRefArmed(row.id);
        setTimeout(() => setRefArmed((a) => (a === row.id ? null : a)), 3000);
        return;
      }
      setRefArmed(null);
      setRefBusy(true);
      try {
        const res = await fbFetch(`/fusebox/references/${row.id}/delete`, { method: 'POST' });
        const data = await res.json();
        setRefMsg(
          data.ok
            ? { ok: true, text: `Deleted "${row.slug}" — row and image both gone.` }
            : { ok: false, text: data.error ?? 'Delete failed.' },
        );
        if (data.ok) loadRefs();
      } catch {
        setRefMsg({ ok: false, text: 'Delete failed — the panel is not answering.' });
      } finally {
        setRefBusy(false);
      }
    },
    [refArmed, loadRefs],
  );

  if (!open) return null;
  return (
    <div className="fusebox__refs">
      <button className="fusebox__back" onClick={onBack}>
        <i className="ti ti-arrow-left" aria-hidden="true" /> board
      </button>

      <div className="fusebox__memfilters">
        <span className="fusebox__edithint">
          Descriptions are what the render pass weaves into prompts — canon lives here.
        </span>
        <span className="fusebox__memformspacer" />
        <button
          className="fusebox__keybtn fusebox__keybtn--primary"
          onClick={() =>
            setRefForm({
              id: null,
              slug: '',
              kind: 'character',
              display_name: '',
              description: '',
              active: true,
            })
          }
        >
          Add reference
        </button>
      </div>

      {refForm && (
        <div className="fusebox__memform">
          <div className="fusebox__seclabel">
            {refForm.id ? `Edit ${refForm.slug}` : 'New reference'}
          </div>
          <div className="fusebox__memformrow">
            <Labelled as="Short name (can't be changed later)">
              <input
                className="fusebox__keyinput"
                placeholder="wrist-tattoo"
                value={refForm.slug}
                disabled={refForm.id !== null}
                onChange={(e) => setRefForm((f) => f && { ...f, slug: e.target.value })}
              />
            </Labelled>
            <Labelled as="Kind">
              <select
                className="fusebox__select"
                value={refForm.kind}
                onChange={(e) =>
                  setRefForm((f) => f && { ...f, kind: e.target.value as 'character' | 'location' })
                }
              >
                <option value="character">character</option>
                <option value="location">location</option>
              </select>
            </Labelled>
            <Labelled as="Name to show">
              <input
                className="fusebox__keyinput"
                value={refForm.display_name}
                onChange={(e) => setRefForm((f) => f && { ...f, display_name: e.target.value })}
              />
            </Labelled>
          </div>
          <Labelled as="Description">
            <textarea
              className="fusebox__editor fusebox__memcontent"
              placeholder="What it looks like, in words. The Gallery reads this when it draws it."
              value={refForm.description}
              spellCheck={false}
              onChange={(e) => setRefForm((f) => f && { ...f, description: e.target.value })}
            />
          </Labelled>
          <div className="fusebox__memformrow">
            <input ref={refFileRef} type="file" accept="image/png,image/jpeg,image/webp" className="fusebox__file" />
            <span className="fusebox__edithint">
              {refForm.id ? 'leave empty to keep the current image' : `required · max ${REF_MAX_MB} MiB`}
            </span>
            <span className="fusebox__memformspacer" />
            <label className="fusebox__check">
              <input
                type="checkbox"
                checked={refForm.active}
                onChange={(e) => setRefForm((f) => f && { ...f, active: e.target.checked })}
              />
              active
            </label>
            <button className="fusebox__keybtn" onClick={() => setRefForm(null)}>
              Cancel
            </button>
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={
                refBusy ||
                !refForm.slug.trim() ||
                !refForm.display_name.trim() ||
                !refForm.description.trim()
              }
              onClick={saveRef}
            >
              {refBusy ? 'Uploading…' : refForm.id ? 'Save' : 'Create'}
            </button>
          </div>
        </div>
      )}

      {refMsg && (
        <div className={`fusebox__keynote ${refMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
          {refMsg.text}
        </div>
      )}
      {refErr && <div className="fusebox__keyserr">{refErr}</div>}
      {!refRows && !refErr && <div className="fusebox__checking">Reading the bank…</div>}

      {refRows?.map((r) => (
        <div key={r.id} className={`fusebox__keyrow ${r.active ? '' : 'fusebox__memrow--archived'}`}>
          <div className="fusebox__keymain">
            <img
              className="fusebox__refthumb"
              src={apiUrl(`/gallery/file/${r.storage_path}`)}
              alt={r.display_name}
              loading="lazy"
            />
            <div className="fusebox__keyid">
              <span className="fusebox__memtitle">
                {r.display_name}
                <span className="fusebox__refslug">{r.slug}</span>
              </span>
              <span className="fusebox__keyconsumer">{r.kind}</span>
            </div>
            <div className="fusebox__keyactions">
              <button
                className="fusebox__keybtn"
                disabled={refBusy}
                onClick={() =>
                  setRefForm({
                    id: r.id,
                    slug: r.slug,
                    kind: r.kind,
                    display_name: r.display_name,
                    description: r.description,
                    active: r.active,
                  })
                }
              >
                Edit
              </button>
              <button className="fusebox__keybtn" disabled={refBusy} onClick={() => toggleRefActive(r)}>
                {r.active ? 'Hide' : 'Show'}
              </button>
              <button
                className={`fusebox__keybtn ${refArmed === r.id ? 'fusebox__keybtn--armed' : ''}`}
                disabled={refBusy}
                onClick={() => deleteRef(r)}
              >
                {refArmed === r.id ? 'Sure?' : 'Delete'}
              </button>
            </div>
          </div>
          <div className="fusebox__memcontentline">{r.description}</div>
        </div>
      ))}
      {refRows && refRows.length === 0 && (
        <div className="fusebox__checking">The bank is empty — add the first face.</div>
      )}
    </div>
  );
}
