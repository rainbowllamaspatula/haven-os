/**
 * Elle's categories (7 Nov 2026): add, rename, remove, from "Edit categories…"
 * at the bottom of the piece form's dropdown. A rename keeps the stored value,
 * so every piece already filed there follows it. Removing one that still holds
 * pieces asks where they go first; the Worker moves them, then saves the list.
 * Each category's kind is what Jay suggests it as.
 */

import { useState } from 'react';
import { changeCategories, type CategoryChange, type Item } from './data';
import { KINDS, categories, type Category, type Kind } from './vocab';
import { Sheet } from './Sheet';
import { useIdentity } from '../identity';

function Row({
  cat,
  count,
  others,
  busy,
  run,
}: {
  cat: Category;
  count: number;
  others: Category[];
  busy: boolean;
  run: (c: CategoryChange) => Promise<boolean>;
}) {
  const companion = useIdentity().companion_name;
  const [label, setLabel] = useState(cat.label);
  const [removing, setRemoving] = useState(false);
  const [moveTo, setMoveTo] = useState('');

  const rename = async () => {
    const l = label.trim();
    if (!l || l === cat.label) return setLabel(cat.label);
    if (!(await run({ action: 'edit', value: cat.value, label: l }))) setLabel(cat.label);
  };

  return (
    <li className="dr__cat">
      <div className="dr__cat-row">
        <input
          className="dr__input"
          value={label}
          aria-label={`Rename ${cat.label}`}
          maxLength={40}
          disabled={busy}
          onChange={(e) => setLabel(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <select
          className="dr__input dr__cat-kind"
          value={cat.kind}
          aria-label={`What ${cat.label} is to ${companion}`}
          disabled={busy}
          onChange={(e) => run({ action: 'edit', value: cat.value, kind: e.target.value as Kind })}
        >
          {KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        <button className="dr__iconbtn" aria-label={`Remove ${cat.label}`} disabled={busy} onClick={() => setRemoving(true)}>
          <i className="ti ti-trash" aria-hidden="true" />
        </button>
      </div>
      <span className="dr__muted">{count === 0 ? 'No pieces' : count === 1 ? '1 piece' : `${count} pieces`}</span>
      {removing && (
        <div className="dr__cat-remove">
          {count > 0 ? (
            <>
              <p className="dr__muted">
                Move {count === 1 ? 'its piece' : `its ${count} pieces`} to:
              </p>
              <select className="dr__input" value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                <option value="" disabled>
                  Pick a category
                </option>
                {others.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <p className="dr__muted">Remove {cat.label}?</p>
          )}
          <div className="dr__btns">
            <button className="dr__btn2" disabled={busy} onClick={() => setRemoving(false)}>
              Keep it
            </button>
            <button
              className="dr__btn2 dr__btn2--danger"
              disabled={busy || (count > 0 && !moveTo)}
              onClick={() => run({ action: 'remove', value: cat.value, ...(count > 0 ? { move_to: moveTo } : {}) })}
            >
              {count > 0 ? 'Move and remove' : 'Remove'}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function CategoryEditor({
  items,
  onClose,
  onChanged,
}: {
  items: Item[];
  onClose: () => void;
  /** The new list, plus every piece when a removal moved some. */
  onChanged: (list: Category[], items?: Item[]) => void;
}) {
  const companion = useIdentity().companion_name;
  const [list, setList] = useState<Category[]>(categories);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [newKind, setNewKind] = useState<Kind>('top');
  const [counts, setCounts] = useState(() => tally(items));

  const run = async (change: CategoryChange) => {
    setBusy(true);
    setError(null);
    try {
      const r = await changeCategories(change);
      setList(r.categories);
      if (r.items) setCounts(tally(r.items));
      onChanged(r.categories, r.items);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    if (!newLabel.trim()) return;
    if (await run({ action: 'add', label: newLabel.trim(), kind: newKind })) setNewLabel('');
  };

  return (
    <Sheet title="Categories" onClose={onClose}>
      <p className="dr__muted">
        Rename one by changing its name. The second box is what {companion} suggests it as. Something else is never suggested, only filed.
      </p>
      {error && <p className="dr__error">{error}</p>}
      <ul className="dr__cats">
        {list.map((c) => (
          <Row
            key={c.value}
            cat={c}
            count={counts.get(c.value) ?? 0}
            others={list.filter((o) => o.value !== c.value)}
            busy={busy}
            run={run}
          />
        ))}
      </ul>
      <div className="dr__field">
        <span className="dr__flabel">Add a category</span>
        <div className="dr__cat-row">
          <input
            className="dr__input"
            value={newLabel}
            placeholder="e.g. Cardigans"
            maxLength={40}
            disabled={busy}
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
          <select className="dr__input dr__cat-kind" value={newKind} aria-label={`What it is to ${companion}`} disabled={busy} onChange={(e) => setNewKind(e.target.value as Kind)}>
            {KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
        </div>
        <button className="dr__btn" disabled={busy || !newLabel.trim()} onClick={add}>
          Add
        </button>
      </div>
      <button className="dr__btn2" onClick={onClose}>
        Done
      </button>
    </Sheet>
  );
}

function tally(items: Item[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const i of items) m.set(i.category, (m.get(i.category) ?? 0) + 1);
  return m;
}
