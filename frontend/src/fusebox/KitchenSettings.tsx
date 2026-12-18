/**
 * The Kitchen's settings, on the Workshop's panel.
 */
import { useCallback, useEffect, useState } from 'react';
import { fbFetch, useSavedCopies, type CircuitProps } from './shared';
import { UnsavedMark } from './UnsavedMark';
import { KITCHEN_WORDS } from '../this-house';

// The Kitchen's thresholds — one row, kitchen.settings (validated by
// backend/src/kitchen/rules.ts validateKitchenSettings). Held as text here;
// the Worker turns numbers and the comma list back into their shapes.
const KITCHEN_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'ha_list', label: 'Home Assistant shopping list (name)' },
  { key: 'pepsi_item', label: KITCHEN_WORDS.quickItem },
  { key: 'repeat_days', label: "Don't suggest the same meal again within (days)" },
  { key: 'ages_days', label: '"Not had in ages" after (days)' },
  { key: 'favourite_days', label: 'Favourites are counted over the last (days)' },
  { key: 'carry_over_days', label: 'Offer to carry over a lapsed meal for (days)' },
  { key: 'lunch_until', label: KITCHEN_WORDS.lunchUntil },
  { key: 'breakfast_until', label: KITCHEN_WORDS.breakfastUntil },
  { key: 'breakfast_items', label: 'Weekend breakfast scrounge items (comma list)' },
];

const kitchenToText = (v: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k, Array.isArray(x) ? x.join(', ') : String(x ?? '')]),
  );

export function KitchenSettings({ open, ready }: Pick<CircuitProps, 'open' | 'ready'>) {
  const { markSaved, arrive, unsaved, discard } = useSavedCopies();
  const [kitchen, setKitchen] = useState<Record<string, string> | null>(null);
  const [kitchenMsg, setKitchenMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [kitchenBusy, setKitchenBusy] = useState(false);

  useEffect(() => {
    if (!open || !ready) return;
    fbFetch('/fusebox/kitchen')
      .then((r) => r.json())
      .then((d) => {
        // No row means the Kitchen migration hasn't run — say so, don't guess.
        if (d.ok && d.settings) arrive('kitchen', kitchenToText(d.settings), setKitchen);
        else
          setKitchenMsg({
            ok: false,
            text: d.error ?? 'No Kitchen settings yet. They arrive with the Kitchen migration.',
          });
      })
      .catch(() => setKitchenMsg({ ok: false, text: 'The Kitchen settings are not answering.' }));
  }, [open, ready, arrive]);

  const saveKitchen = useCallback(async () => {
    if (!kitchen || kitchenBusy) return;
    setKitchenBusy(true);
    setKitchenMsg(null);
    try {
      const res = await fbFetch('/fusebox/kitchen/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(kitchen),
      });
      const data = await res.json();
      if (data.ok) markSaved('kitchen', kitchen);
      setKitchenMsg(
        data.ok
          ? { ok: true, text: 'Saved. The Kitchen reads them on its next look.' }
          : { ok: false, text: data.error ?? 'Save failed.' },
      );
    } catch {
      setKitchenMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setKitchenBusy(false);
    }
  }, [kitchen, kitchenBusy, markSaved]);

  if (!open) return null;
  return (
    <>
      {/* ── The Kitchen (8 Oct 2026) — thresholds, its own row ─────── */}
      <div className="fusebox__seclabel">The Kitchen — suggestions, the plan and the list</div>
      {!kitchen && !kitchenMsg && <div className="fusebox__checking">Reading the Kitchen settings…</div>}
      {kitchen && (
        <>
          {KITCHEN_FIELDS.map((f) => (
            <div key={f.key} className="fusebox__memformrow fusebox__wsrow">
              <span className="fusebox__wslabel">{f.label}</span>
              <input
                className="fusebox__keyinput fusebox__wsid"
                value={kitchen[f.key] ?? ''}
                spellCheck={false}
                onChange={(e) => setKitchen((m) => m && { ...m, [f.key]: e.target.value })}
              />
            </div>
          ))}
          <div className="fusebox__memformrow">
            <span className="fusebox__memformspacer" />
            <UnsavedMark show={unsaved('kitchen', kitchen)} onDiscard={() => discard('kitchen', setKitchen)} />
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={kitchenBusy}
              onClick={saveKitchen}
            >
              {kitchenBusy ? 'Saving…' : 'Save Kitchen settings'}
            </button>
          </div>
        </>
      )}
      {kitchenMsg && (
        <div className={`fusebox__keynote ${kitchenMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
          {kitchenMsg.text}
        </div>
      )}
    </>
  );
}
