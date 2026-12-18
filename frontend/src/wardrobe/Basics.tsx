/**
 * The Basics drawer (7 Nov 2026): socks, knickers, bras — counted, not
 * catalogued, so Elle knows how many she has before buying another multipack,
 * and a trip can pack a count of them. Three pieces:
 *
 *   BasicsCard    the one-line summary at the top of Everything (tap to open)
 *   BasicsSheet   the drawer: counts with − / +, a note, add, remove
 *   BasicsPicker  a trip's "+ Basics": tick what to pack and how many
 */

import { useState } from 'react';
import { createBasic, deleteBasic, updateBasic, type Basic } from './data';
import { Sheet } from './Sheet';

/** One a day plus a spare, never more than she owns (backend basics.ts packCount). */
const packCount = (owned: number, days: number) => Math.max(0, Math.min(owned, Math.max(1, days) + 1, 99));

export function BasicsCard({ basics, onOpen }: { basics: Basic[]; onOpen: () => void }) {
  return (
    <button className="dr__card dr__basics-card" onClick={onOpen}>
      <i className="ti ti-box" aria-hidden="true" />
      <span className="dr__basics-sum">
        <b>Basics drawer</b>
        <span className="dr__muted">
          {basics.length ? basics.map((b) => `${b.label} ${b.qty}`).join(' · ') : 'Count in your socks, knickers and bras'}
        </span>
      </span>
      <i className="ti ti-chevron-right" aria-hidden="true" />
    </button>
  );
}

function Row({ basic, onSaved, onDeleted }: { basic: Basic; onSaved: (b: Basic) => void; onDeleted: () => void }) {
  const [qty, setQty] = useState(String(basic.qty));
  const [label, setLabel] = useState(basic.label);
  const [notes, setNotes] = useState(basic.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const save = async (fields: Partial<Pick<Basic, 'label' | 'qty' | 'notes'>>) => {
    setBusy(true);
    setError(null);
    try {
      const b = await updateBasic(basic.id, fields);
      onSaved(b);
      setQty(String(b.qty));
      setLabel(b.label);
      setNotes(b.notes ?? '');
    } catch (e) {
      setError((e as Error).message);
      setQty(String(basic.qty));
      setLabel(basic.label);
      setNotes(basic.notes ?? '');
    } finally {
      setBusy(false);
    }
  };
  const step = (by: number) => void save({ qty: Math.max(0, basic.qty + by) });
  const typed = () => {
    const n = Number(qty);
    if (qty.trim() === '' || !Number.isInteger(n) || n === basic.qty) return setQty(String(basic.qty));
    void save({ qty: n });
  };

  return (
    <li className="dr__cat">
      <div className="dr__cat-row">
        <input
          className="dr__input"
          value={label}
          aria-label={`Rename ${basic.label}`}
          maxLength={60}
          disabled={busy}
          onChange={(e) => setLabel(e.target.value)}
          onBlur={() => (label.trim() && label.trim() !== basic.label ? void save({ label: label.trim() }) : setLabel(basic.label))}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <div className="dr__stepper">
          <button className="dr__iconbtn dr__iconbtn--boxed" aria-label={`One fewer ${basic.label}`} disabled={busy || basic.qty === 0} onClick={() => step(-1)}>
            <i className="ti ti-minus" aria-hidden="true" />
          </button>
          <input
            className="dr__input dr__qty"
            inputMode="numeric"
            value={qty}
            aria-label={`How many ${basic.label}`}
            disabled={busy}
            onChange={(e) => setQty(e.target.value.replace(/\D/g, '').slice(0, 3))}
            onBlur={typed}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <button className="dr__iconbtn dr__iconbtn--boxed" aria-label={`One more ${basic.label}`} disabled={busy} onClick={() => step(1)}>
            <i className="ti ti-plus" aria-hidden="true" />
          </button>
        </div>
        <button className="dr__iconbtn" aria-label={`Remove ${basic.label}`} disabled={busy} onClick={() => setRemoving(true)}>
          <i className="ti ti-trash" aria-hidden="true" />
        </button>
      </div>
      <input
        className="dr__input"
        value={notes}
        placeholder="A note (optional), e.g. the black ones"
        aria-label={`A note on ${basic.label}`}
        maxLength={200}
        disabled={busy}
        onChange={(e) => setNotes(e.target.value)}
        onBlur={() => (notes.trim() !== (basic.notes ?? '') ? void save({ notes: notes.trim() || null }) : undefined)}
      />
      {error && <p className="dr__error">{error}</p>}
      {removing && (
        <div className="dr__cat-remove">
          <p className="dr__muted">Take {basic.label} out of the drawer? Trip lists keep their lines.</p>
          <div className="dr__btns">
            <button className="dr__btn2" disabled={busy} onClick={() => setRemoving(false)}>
              Keep it
            </button>
            <button
              className="dr__btn2 dr__btn2--danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await deleteBasic(basic.id);
                  onDeleted();
                } catch (e) {
                  setError((e as Error).message);
                  setBusy(false);
                }
              }}
            >
              Remove
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function BasicsSheet({ basics, onClose, onChange }: { basics: Basic[]; onClose: () => void; onChange: (list: Basic[]) => void }) {
  const [label, setLabel] = useState('');
  const [qty, setQty] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    if (!label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const b = await createBasic({ label: label.trim(), qty: Number(qty) || 0 });
      onChange([...basics, b]);
      setLabel('');
      setQty('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title="Basics drawer" onClose={onClose}>
      <p className="dr__muted">The things you count rather than photograph. − and + change a count, or type it in.</p>
      {basics.length > 0 && (
        <ul className="dr__cats">
          {basics.map((b) => (
            <Row
              key={b.id}
              basic={b}
              onSaved={(n) => onChange(basics.map((x) => (x.id === n.id ? n : x)))}
              onDeleted={() => onChange(basics.filter((x) => x.id !== b.id))}
            />
          ))}
        </ul>
      )}
      <div className="dr__field">
        <span className="dr__flabel">Add to the drawer</span>
        <div className="dr__cat-row">
          <input
            className="dr__input"
            value={label}
            placeholder="e.g. Socks"
            maxLength={60}
            disabled={busy}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void add()}
          />
          <input
            className="dr__input dr__qty"
            inputMode="numeric"
            value={qty}
            placeholder="Count"
            aria-label="How many"
            disabled={busy}
            onChange={(e) => setQty(e.target.value.replace(/\D/g, '').slice(0, 3))}
            onKeyDown={(e) => e.key === 'Enter' && void add()}
          />
        </div>
        <button className="dr__btn" disabled={busy || !label.trim()} onClick={() => void add()}>
          Add
        </button>
        {error && <p className="dr__error">{error}</p>}
      </div>
      <button className="dr__btn2" onClick={onClose}>
        Done
      </button>
    </Sheet>
  );
}

export function BasicsPicker({
  basics,
  onList,
  days,
  busy,
  onAdd,
}: {
  basics: Basic[];
  /** Basics already on this trip's list. */
  onList: Set<string>;
  days: number;
  busy: boolean;
  onAdd: (picks: { id: string; qty: number }[]) => void;
}) {
  const open = basics.filter((b) => !onList.has(b.id));
  const [picked, setPicked] = useState<Record<string, number>>(() =>
    Object.fromEntries(open.filter((b) => b.qty > 0).map((b) => [b.id, packCount(b.qty, days)])),
  );
  if (!basics.length) return <p className="dr__muted">The Basics drawer is empty. Count things in from the card at the top of Everything.</p>;
  if (!open.length) return <p className="dr__muted">Everything in the drawer is on this list already.</p>;
  const chosen = Object.entries(picked).filter(([, q]) => q > 0);
  return (
    <div className="dr__field">
      <span className="dr__flabel">
        Add basics <span className="dr__fhint">— one a day plus a spare to start</span>
      </span>
      <ul className="dr__cats">
        {open.map((b) => {
          const on = picked[b.id] !== undefined;
          return (
            <li key={b.id} className="dr__cat-row">
              <label className="dr__check" style={{ flex: 1 }}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() =>
                    setPicked((p) => {
                      const next = { ...p };
                      if (on) delete next[b.id];
                      else next[b.id] = Math.max(1, packCount(b.qty, days));
                      return next;
                    })
                  }
                />
                {b.label} <span className="dr__muted">(you have {b.qty})</span>
              </label>
              {on && (
                <input
                  className="dr__input dr__qty"
                  inputMode="numeric"
                  aria-label={`How many ${b.label} to pack`}
                  value={picked[b.id] || ''}
                  onChange={(e) => setPicked((p) => ({ ...p, [b.id]: Math.min(99, Number(e.target.value.replace(/\D/g, '')) || 0) }))}
                />
              )}
            </li>
          );
        })}
      </ul>
      <button className="dr__btn" disabled={busy || !chosen.length} onClick={() => onAdd(chosen.map(([id, qty]) => ({ id, qty })))}>
        Add {chosen.length ? chosen.length : ''} to the list
      </button>
    </div>
  );
}
