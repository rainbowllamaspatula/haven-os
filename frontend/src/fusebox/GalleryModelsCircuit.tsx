/**
 * The Gallery models circuit: which getimg models the composer offers, and in what order.
 */
import { useState, useCallback } from 'react';
import { isUnsaved } from '../fuseboxDraft';
import { useRun, useOnLeave } from '../hooks';
import { fbFetch, useSavedCopies, type CircuitProps } from './shared';
import { UnsavedMark } from './UnsavedMark';
import { ALWAYS_DRAWS } from '../this-house';


// Mirrors backend/src/gallery.ts AvailableModel.
type GalleryModelOption = {
  id: string;
  label: string;
  aspectRatios: string[];
  resolutions: string[];
  maxRefs: number;
  fromPrice: string | null;
};
const MAX_SHOWN_MODELS = 5;
export function GalleryModelsCircuit({ open, ready, onBack }: CircuitProps) {
  const { markSaved, arrive, unsaved, discard, savedCopy } = useSavedCopies();

  // ── Gallery models circuit state (24 Oct 2026) ───────────────────────────
  // `gmShown` is the draft order; nothing reaches the composer until Save.
  const [gmAvailable, setGmAvailable] = useState<GalleryModelOption[] | null>(null);
  const [gmShown, setGmShown] = useState<string[]>([]);
  const [gmDefault, setGmDefault] = useState(false);
  const gmDirty = isUnsaved(gmShown, savedCopy.gm);
  const [gmQuery, setGmQuery] = useState('');
  const [gmErr, setGmErr] = useState('');
  const [gmMsg, setGmMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [gmBusy, setGmBusy] = useState(false);

  const loadGalleryModels = useCallback(async () => {
    setGmErr('');
    try {
      const d = await (await fbFetch('/fusebox/gallery/models')).json();
      if (d.ok) {
        setGmAvailable(d.available);
        arrive('gm', d.shown, setGmShown); // an unsaved order stays as she left it
        setGmDefault(!!d.using_default);
      } else {
        setGmErr(d.error ?? "getimg's model list is not answering.");
      }
    } catch {
      setGmErr("getimg's model list is not answering.");
    }
  }, [arrive]);

  useRun(loadGalleryModels, open && ready ? 'open' : null);
  useOnLeave(open, () => {
    setGmMsg(null);
    setGmQuery('');
  });

  const toggleGm = useCallback((id: string) => {
    setGmMsg(null);
    setGmShown((ids) =>
      ids.includes(id) ? ids.filter((x) => x !== id) : ids.length >= MAX_SHOWN_MODELS ? ids : [...ids, id],
    );
  }, []);

  const raiseGm = useCallback((i: number) => {
    if (i <= 0) return;
    setGmMsg(null);
    setGmShown((ids) => {
      const next = [...ids];
      [next[i - 1], next[i]] = [next[i], next[i - 1]];
      return next;
    });
  }, []);

  const saveGm = useCallback(
    async (reset: boolean) => {
      if (gmBusy) return;
      setGmBusy(true);
      setGmMsg(null);
      try {
        const d = await (
          await fbFetch(reset ? '/fusebox/gallery/models/delete' : '/fusebox/gallery/models/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            ...(reset ? {} : { body: JSON.stringify({ ids: gmShown }) }),
          })
        ).json();
        if (d.ok) {
          setGmShown(d.shown);
          markSaved('gm', d.shown);
          setGmDefault(reset);
          setGmMsg({
            ok: true,
            text: reset
              ? 'Back to the usual five. The Gallery shows them next time it opens.'
              : 'Saved. The Gallery shows these next time it opens.',
          });
        } else {
          setGmMsg({ ok: false, text: d.error ?? 'Save failed.' });
        }
      } catch {
        setGmMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
      } finally {
        setGmBusy(false);
      }
    },
    [gmBusy, gmShown, markSaved],
  );

  if (!open) return null;
  return (
    <div className="fusebox__refs">
      <button className="fusebox__back" onClick={onBack}>
        <i className="ti ti-arrow-left" aria-hidden="true" /> board
      </button>

      {gmErr && <div className="fusebox__keyserr">{gmErr}</div>}
      {!gmAvailable && !gmErr && <div className="fusebox__checking">Asking getimg for its models…</div>}

      {gmAvailable && (
        <>
          <div className="fusebox__seclabel">
            Showing in the Gallery ({gmShown.length}/{MAX_SHOWN_MODELS})
            {gmDefault && !gmDirty ? ' · the usual five' : ''}
          </div>
          <div className="fusebox__foot">
            These are the models you can pick from in the Gallery, in this order. The first one is already picked for you.
            {ALWAYS_DRAWS} with Nano Banana 2, whatever is picked here.
          </div>
          {gmShown.map((id, i) => {
            const m = gmAvailable.find((a) => a.id === id);
            return (
              <div key={id} className="fusebox__keyrow">
                <div className="fusebox__keymain">
                  <div className="fusebox__keyid">
                    <span className="fusebox__memtitle">
                      {i + 1}. {m?.label ?? id}
                      <span className="fusebox__refslug">{id}</span>
                    </span>
                    <span className="fusebox__keyconsumer">
                      {m ? `${i === 0 ? 'already picked · ' : ''}up to ${m.maxRefs} reference pictures` : "getimg doesn't list this one now"}
                    </span>
                  </div>
                  <div className="fusebox__keyactions">
                    <button className="fusebox__keybtn" disabled={gmBusy || i === 0} onClick={() => raiseGm(i)}>
                      Up
                    </button>
                    <button className="fusebox__keybtn" disabled={gmBusy} onClick={() => toggleGm(id)}>
                      Remove
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          <div className="fusebox__memformrow">
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={gmBusy || !gmDirty || gmShown.length === 0}
              onClick={() => void saveGm(false)}
            >
              {gmBusy ? 'Saving…' : 'Save'}
            </button>
            <button className="fusebox__keybtn" disabled={gmBusy || (gmDefault && !gmDirty)} onClick={() => void saveGm(true)}>
              Back to the usual five
            </button>
            <span className="fusebox__edithint">{gmShown.length === 0 ? 'pick at least one' : ''}</span>
            <UnsavedMark show={unsaved('gm', gmShown)} onDiscard={() => discard('gm', setGmShown)} />
          </div>
          {gmMsg && (
            <div className={`fusebox__keynote ${gmMsg.ok ? '' : 'fusebox__keynote--bad'}`}>{gmMsg.text}</div>
          )}

          <div className="fusebox__seclabel">Everything getimg offers ({gmAvailable.length})</div>
          <div className="fusebox__memformrow">
            <input
              className="fusebox__keyinput"
              placeholder="Filter by name or id"
              value={gmQuery}
              onChange={(e) => setGmQuery(e.target.value)}
            />
          </div>
          {gmAvailable
            .filter((m) => {
              const q = gmQuery.trim().toLowerCase();
              return !q || m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q);
            })
            .map((m) => {
              const on = gmShown.includes(m.id);
              const full = !on && gmShown.length >= MAX_SHOWN_MODELS;
              return (
                <div key={m.id} className="fusebox__keyrow">
                  <div className="fusebox__keymain">
                    <label className="fusebox__check">
                      <input type="checkbox" checked={on} disabled={gmBusy || full} onChange={() => toggleGm(m.id)} />
                    </label>
                    <div className="fusebox__keyid">
                      <span className="fusebox__memtitle">
                        {m.label}
                        <span className="fusebox__refslug">{m.id}</span>
                      </span>
                      <span className="fusebox__keyconsumer">
                        {m.maxRefs > 0 ? `up to ${m.maxRefs} reference pictures` : 'no reference pictures'} · {m.resolutions.join('/')} ·{' '}
                        {m.aspectRatios.length} shapes
                        {m.fromPrice ? ` · from $${Number(m.fromPrice).toFixed(3)}` : ''}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
        </>
      )}
    </div>
  );
}
