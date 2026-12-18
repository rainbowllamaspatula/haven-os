// The Workshop's Birthdays tool (25 Oct 2026). The people whose
// birthdays the house keeps, in Supabase.
//
// One list, soonest first: the name, when the next one is (Today, Tomorrow,
// in 12 days), and the age they turn when the year's known. A tap opens the
// form; Add opens a blank one. Delete is two taps, the Gallery's rhythm.
// In a house with a calendar sync, each birthday reaches the agenda on its
// next run (every 15 minutes).

import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { BIRTHDAYS_POLL_MS, useBirthdays, whenLabel, type Birthday } from './birthdays';
import { useBackLayer } from './hooks';
import { StaleRibbon } from './StaleRibbon';
import { staleAfter } from './staleness';

const ARM_MS = 3_000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

type Draft = { name: string; day: string; month: string; year: string; note: string };

const draftOf = (b: Birthday | null): Draft =>
  b
    ? { name: b.name, day: String(b.day), month: String(b.month), year: b.year ? String(b.year) : '', note: b.note }
    : { name: '', day: '', month: '', year: '', note: '' };

async function post<T>(action: string, body: unknown): Promise<({ ok: true } & T) | { ok: false; error: string }> {
  try {
    const res = await api(`/birthdays/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    return data?.ok ? data : { ok: false, error: data?.error ?? "Couldn't save it." };
  } catch {
    return { ok: false, error: "Couldn't reach the house — nothing was saved." };
  }
}

function BirthdayForm({ birthday, onSaved, onDeleted, onCancel }: { birthday: Birthday | null; onSaved: () => void; onDeleted?: () => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(birthday));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const armTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(armTimer.current), []);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  async function save() {
    if (!draft.name.trim()) return setError('A birthday needs a name.');
    if (!draft.day || !draft.month) return setError('Pick the day and the month.');
    setSaving(true);
    setError(null);
    const body = {
      name: draft.name,
      day: Number(draft.day),
      month: Number(draft.month),
      year: draft.year.trim() ? Number(draft.year) : null,
      note: draft.note,
    };
    const r = birthday ? await post('update', { id: birthday.id, ...body }) : await post('create', body);
    setSaving(false);
    if (!r.ok) return setError(r.error);
    onSaved();
  }

  async function del() {
    if (!birthday) return;
    if (!armed) {
      setArmed(true);
      window.clearTimeout(armTimer.current);
      armTimer.current = window.setTimeout(() => setArmed(false), ARM_MS);
      return;
    }
    window.clearTimeout(armTimer.current);
    setArmed(false);
    setSaving(true);
    const r = await post('delete', { id: birthday.id });
    setSaving(false);
    if (!r.ok) return setError(r.error);
    onDeleted?.();
  }

  return (
    <div className="gal-edit pform tform">
      <div className="pdetail__title">{birthday ? birthday.name : 'New birthday'}</div>
      <label className="gal-edit__field">
        <span className="gal-card__label">Name</span>
        <input value={draft.name} maxLength={120} autoFocus={!birthday} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <div className="pform__row">
        <label className="gal-edit__field">
          <span className="gal-card__label">Day</span>
          <input type="number" min={1} max={31} inputMode="numeric" value={draft.day} onChange={(e) => set({ day: e.target.value })} />
        </label>
        <label className="gal-edit__field">
          <span className="gal-card__label">Month</span>
          <select value={draft.month} onChange={(e) => set({ month: e.target.value })}>
            <option value="">—</option>
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className="gal-edit__field">
          <span className="gal-card__label">Year</span>
          <input type="number" min={1900} max={2100} inputMode="numeric" placeholder="If known" value={draft.year} onChange={(e) => set({ year: e.target.value })} />
        </label>
      </div>
      <label className="gal-edit__field">
        <span className="gal-card__label">Note</span>
        <textarea className="pform__body" rows={3} placeholder="Who they are, gift ideas" value={draft.note} onChange={(e) => set({ note: e.target.value })} />
      </label>
      <div className="gal-composer__row">
        <button className="gal-clear" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
        <button className="gal-generate" onClick={() => void save()} disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {error && <div className="gal-composer__err">{error}</div>}
      {birthday && onDeleted && (
        <button className={`gal-delete pdetail__delete ${armed ? 'gal-delete--armed' : ''}`} onClick={() => void del()} disabled={saving}>
          <i className="ti ti-trash" aria-hidden="true" />
          {armed ? 'Sure? Gone for good' : 'Delete birthday'}
        </button>
      )}
    </div>
  );
}

type View = { kind: 'list' } | { kind: 'add' } | { kind: 'edit'; birthday: Birthday };

export function WorkshopBirthdays({ active, birthdays }: { active: boolean; birthdays: ReturnType<typeof useBirthdays> }) {
  const { data, failed, reload, lastSuccessAt, failing } = birthdays;
  const [view, setView] = useState<View>({ kind: 'list' });
  useBackLayer(active && view.kind !== 'list' ? 1 : 0, () => setView({ kind: 'list' }));

  const toList = () => {
    setView({ kind: 'list' });
    void reload();
  };

  if (view.kind !== 'list') {
    return (
      <div className="projects pdetail" key={view.kind === 'edit' ? view.birthday.id : 'new'}>
        <button className="lr-back" onClick={() => setView({ kind: 'list' })}>
          <i className="ti ti-chevron-left" aria-hidden="true" /> back
        </button>
        <BirthdayForm
          birthday={view.kind === 'edit' ? view.birthday : null}
          onSaved={toList}
          onDeleted={toList}
          onCancel={() => setView({ kind: 'list' })}
        />
      </div>
    );
  }

  return (
    <div className="projects tasks">
      <StaleRibbon lastSuccessAt={lastSuccessAt} failing={failing} staleMs={staleAfter(BIRTHDAYS_POLL_MS)} />
      <div className="tasks__addrow">
        <span className="tasks__quick bdays__hint">Soonest first</span>
        <button className="projects__add tasks__addbtn" onClick={() => setView({ kind: 'add' })}>
          <i className="ti ti-plus" aria-hidden="true" /> Add
        </button>
      </div>
      {data === null && failed ? (
        <div className="projects__state">Couldn't load birthdays</div>
      ) : data === null ? (
        <div className="projects__state">Loading…</div>
      ) : data.length === 0 ? (
        <div className="projects__state">No birthdays yet</div>
      ) : (
        data.map((b) => (
          <div className="task" key={b.id}>
            <i className={`ti ${b.in_days === 0 ? 'ti-cake' : 'ti-gift'} bdays__icon`} aria-hidden="true" />
            <button className="task__body" onClick={() => setView({ kind: 'edit', birthday: b })}>
              <span className="project__name">{b.name}</span>
              <span className="task__meta">
                <span className={b.in_days <= 7 ? 'bdays__soon' : ''}>{whenLabel(b)}</span>
                <span>
                  {b.day} {MONTHS[b.month - 1]}
                  {b.turns !== null ? ` · turns ${b.turns}` : ''}
                </span>
                {b.note && <span>{b.note}</span>}
              </span>
            </button>
          </div>
        ))
      )}
    </div>
  );
}
