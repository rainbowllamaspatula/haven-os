/**
 * Add or edit a piece. Fields first and the photo optional, so a declutter
 * pass is quick: name, category, fate, Save. A photo runs the whole pipeline
 * on the phone (image.ts) and offers Cutout / Original / Framed; nothing is
 * uploaded until Save.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createItem, updateItem, fileUrl, pieceBlob, shownKey, type Fate, type Fields, type Item, type Upload } from './data';
import { processPhoto, retryCutout, suggestColours, type PhotoSet } from './image';
import { CUTTER } from '../this-house';
import {
  BANDS,
  COLOURS,
  FATES,
  FEEL_DEFAULTS,
  OCCASIONS,
  WEAR,
  categories,
  categoryIcon,
  feelLabel,
  feelValue,
  type Category,
  type Opt,
} from './vocab';
import { Sheet } from './Sheet';
import { fieldsKey } from '../closeGuard';
import { fieldsOf, fieldsOfItem, PIECE_WORDS, valuesOfFields, type PieceFields, type PieceValues } from './pieceFields';
import { movedRecord, whatToSend, type Choice as Kept } from '../changedFields';
import { useClash } from '../useClash';
import { SaveClash } from '../SaveClash';
import { CategoryEditor } from './Categories';

const EDIT_CATEGORIES = '__edit';

type Choice = 'cutout' | 'original' | 'framed';

/** Object URLs for a photo set's previews, revoked when they change. */
function usePreviews(set: PhotoSet | null) {
  const urls = useMemo(() => {
    if (!set) return null;
    const u = (b: Blob | undefined | null) => (b ? URL.createObjectURL(b) : null);
    return { cutout: u(set.cutout?.blob), original: u(set.original.blob), framed: u(set.framed?.blob) };
  }, [set]);
  useEffect(
    () => () => {
      if (urls) for (const v of Object.values(urls)) if (v) URL.revokeObjectURL(v);
    },
    [urls],
  );
  return urls;
}

function uploadFor(set: PhotoSet, choice: Choice): { photos: Upload; prefer_original: boolean; palette: PhotoSet['paletteCutout'] } {
  if (choice === 'cutout' && set.cutout && set.thumbCutout) {
    return { photos: { original: set.original, thumb: set.thumbCutout, cutout: set.cutout }, prefer_original: false, palette: set.paletteCutout };
  }
  if (choice === 'framed' && set.framed && set.thumbFramed) {
    return { photos: { original: set.original, thumb: set.thumbFramed, cutout: set.framed }, prefer_original: false, palette: set.paletteOriginal };
  }
  return {
    photos: { original: set.original, thumb: set.thumbOriginal, cutout: set.cutout },
    prefer_original: true,
    palette: set.paletteOriginal,
  };
}

function Chips({
  options,
  value,
  onChange,
  single,
}: {
  options: readonly Opt[];
  value: string[];
  onChange: (v: string[]) => void;
  single?: boolean;
}) {
  return (
    <div className="dr__chips">
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            className={`dr__chip ${on ? 'dr__chip--on' : ''}`}
            aria-pressed={on}
            onClick={() => onChange(single ? (on ? [] : [o.value]) : on ? value.filter((v) => v !== o.value) : [...value, o.value])}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="dr__field">
      <span className="dr__flabel">
        {label}
        {hint && <span className="dr__fhint"> · {hint}</span>}
      </span>
      {children}
    </div>
  );
}

export function PieceForm({
  item,
  items,
  feelWords,
  onClose,
  onSaved,
  onCategoriesChanged,
}: {
  item: Item | null;
  /** Every piece, for the category editor's counts. */
  items: Item[];
  feelWords: string[];
  onClose: () => void;
  onSaved: (item: Item) => void;
  onCategoriesChanged: (list: Category[], items?: Item[]) => void;
}) {
  const [editingCategories, setEditingCategories] = useState(false);
  const [name, setName] = useState(item?.name ?? '');
  const [category, setCategory] = useState(item?.category ?? '');
  const [fate, setFate] = useState<Fate>(item?.fate ?? 'keep');
  const [colours, setColours] = useState<string[]>(item?.colours ?? []);
  const [coloursTouched, setColoursTouched] = useState(!!item);
  const [bands, setBands] = useState<string[]>(item?.bands ?? []);
  const [occasions, setOccasions] = useState<string[]>(item?.occasions ?? []);
  const [feel, setFeel] = useState<string[]>(item?.feel ?? []);
  const [newFeel, setNewFeel] = useState('');
  const [wear, setWear] = useState<string[]>(item?.wear ? [item.wear] : []);
  const [brand, setBrand] = useState(item?.brand ?? '');
  const [size, setSize] = useState(item?.size ?? '');
  const [material, setMaterial] = useState(item?.material ?? '');
  const [notes, setNotes] = useState(item?.notes ?? '');

  const [set, setSet] = useState<PhotoSet | null>(null);
  const [choice, setChoice] = useState<Choice>('cutout');
  const [stage, setStage] = useState<{ text: string; fraction?: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What the piece held when the form opened: a save sends only what differs
  // from it, and asks if one of those changed underneath her (changedFields.ts).
  const clash = useClash<PieceFields, Item>(item ? fieldsOfItem(item) : null);
  // Changed since it opened? A photo picked (or still being cut out) counts:
  // the cutout is the slowest thing in the form to do again.
  const fields = fieldsKey(name, category, fate, colours, bands, occasions, feel, newFeel, wear, brand, size, material, notes, set !== null, stage !== null);
  const [opened] = useState(fields);
  const previews = usePreviews(set);
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);

  const feelOptions: Opt[] = useMemo(() => {
    const words = new Set<string>([...FEEL_DEFAULTS.map((f) => f.value), ...feelWords, ...feel]);
    return [...words].map((v) => ({ value: v, label: feelLabel(v) }));
  }, [feelWords, feel]);

  // Pre-tick the photo's colours until Elle touches the colour chips herself.
  function choose(s: PhotoSet, c: Choice) {
    setChoice(c);
    if (!coloursTouched) setColours(suggestColours(uploadFor(s, c).palette));
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(null);
    setSet(null);
    setStage({ text: 'Starting' });
    try {
      const s = await processPhoto(file, (text, fraction) => setStage({ text, fraction }));
      setSet(s);
      choose(s, s.cutout ? 'cutout' : s.framed ? 'framed' : 'original');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStage(null);
    }
  }

  // Run the cutter again on the photo already in the form (the rest stays).
  async function retry() {
    if (!set) return;
    setError(null);
    setStage({ text: 'Starting' });
    try {
      const s = await retryCutout(set, (text, fraction) => setStage({ text, fraction }));
      setSet(s);
      if (s.cutout) choose(s, 'cutout');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStage(null);
    }
  }

  // A piece saved as Original or Framed: cut it again from the original
  // already in the bucket — no new photo needed.
  async function recut() {
    if (!item?.photo_key) return;
    setError(null);
    setStage({ text: 'Fetching the saved photo' });
    try {
      const blob = await pieceBlob(item.photo_key);
      await pick(new File([blob], 'saved-original', { type: blob.type || 'image/jpeg' }));
    } catch (e) {
      setError((e as Error).message);
      setStage(null);
    }
  }

  function addFeel() {
    const v = feelValue(newFeel);
    if (v && !feel.includes(v)) setFeel([...feel, v]);
    setNewFeel('');
  }

  function save() {
    if (!name.trim()) return setError('It needs a name.');
    if (!category) return setError('Pick a category.');
    const values: PieceValues = { name, category, fate, colours, bands, occasions, feel, wear, brand, size, material, notes };
    void send(fieldsOf(values), clash.from, null);
  }

  // The save itself. A new piece sends everything. An edit sends only what
  // changed since `from`, with what each of those held then; the Worker
  // refuses if one of them has changed underneath her. `latest` is the piece
  // as the house last sent it back, when it has.
  async function send(mine: PieceFields, from: PieceFields | null, latest: Item | null) {
    const changed = from ? whatToSend(from, mine) : null;
    // A new photo is sent whole, with the two fields that describe it.
    let photos: Upload | null = null;
    const photoFields: Fields = {};
    if (set) {
      const u = uploadFor(set, choice);
      photos = u.photos;
      photoFields.prefer_original = u.prefer_original;
      photoFields.palette = u.palette.length ? u.palette : null;
    }
    if (item && !changed && !photos) return onSaved(latest ?? item); // nothing changed: nothing to send
    setSaving(true);
    setError(null);
    clash.clear();
    try {
      const saved = item
        ? await updateItem(item.id, { ...(changed?.patch ?? {}), ...photoFields, ...(changed ? { _was: changed.was } : {}) }, photos)
        : await createItem({ ...mine, ...photoFields }, photos);
      onSaved(saved);
    } catch (e) {
      // Refused because it changed while she had it open: ask, don't pick.
      const held = from ? movedRecord<Item>(e, 'item') : null;
      if (held) clash.refused(mine, fieldsOfItem(held), held);
      else setError((e as Error).message);
      setSaving(false);
    }
  }

  // She chose. The form takes what she chose, and saves again from the latest.
  function keep(kept: Kept) {
    const next = clash.settle(kept);
    if (!next) return;
    const v = valuesOfFields(next.form);
    setName(v.name);
    setCategory(v.category);
    setFate(v.fate);
    setColours(v.colours);
    setBands(v.bands);
    setOccasions(v.occasions);
    setFeel(v.feel);
    setWear(v.wear);
    setBrand(v.brand);
    setSize(v.size);
    setMaterial(v.material);
    setNotes(v.notes);
    void send(next.form, next.opened, next.held);
  }

  const existing = item ? shownKey(item) : null;
  const choices: { id: Choice; label: string; url: string | null }[] = previews
    ? [
        // A house with no cutter only has a cutout when the picture came see-through.
        ...(CUTTER || previews.cutout ? [{ id: 'cutout' as const, label: 'Cutout', url: previews.cutout }] : []),
        { id: 'original', label: 'Original', url: previews.original },
        { id: 'framed', label: 'Framed', url: previews.framed },
      ]
    : [];

  return (
    <>
    <Sheet title={item ? 'Edit piece' : 'Add a piece'} onClose={onClose} dirty={fields !== opened}>
      <div className="dr__form">
        <Field label="Name">
          <input
            className="dr__input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Linen button-up"
            maxLength={120}
            autoFocus={!item}
          />
        </Field>

        <Field label="Category">
          <select
            className="dr__input"
            value={category}
            onChange={(e) => (e.target.value === EDIT_CATEGORIES ? setEditingCategories(true) : setCategory(e.target.value))}
          >
            <option value="" disabled>
              Pick one
            </option>
            {categories().map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
            <option value={EDIT_CATEGORIES}>Edit categories…</option>
          </select>
        </Field>

        <Field label="Fate">
          <Chips options={FATES} value={[fate]} onChange={(v) => setFate((v[0] as Fate) ?? 'keep')} single />
        </Field>

        <Field label="Photo" hint="optional">
          <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => pick(e.target.files?.[0])} />
          <input ref={library} type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} />
          {stage ? (
            <div className="dr__progress" role="status">
              <span>{stage.text}…</span>
              {stage.fraction !== undefined && (
                <div className="dr__bar">
                  <div className="dr__bar-fill" style={{ width: `${Math.round(stage.fraction * 100)}%` }} />
                </div>
              )}
            </div>
          ) : set ? (
            <div className="dr__choices">
              {choices.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`dr__choice ${choice === c.id ? 'dr__choice--on' : ''}`}
                  disabled={!c.url}
                  aria-pressed={choice === c.id}
                  onClick={() => set && choose(set, c.id)}
                >
                  <span className="dr__choice-img">{c.url ? <img src={c.url} alt="" /> : <i className="ti ti-photo-off" aria-hidden="true" />}</span>
                  <span>{c.url ? c.label : `No ${c.label.toLowerCase()}`}</span>
                </button>
              ))}
            </div>
          ) : existing?.key ? (
            <div className="dr__current">
              <img src={fileUrl(existing.key)} alt="" />
            </div>
          ) : null}
          {!stage && set?.cutoutError && (
            <div className="dr__card">
              <p className="dr__error" role="alert">
                No cutout. {set.cutoutError}
              </p>
              <button type="button" className="dr__btn2" onClick={retry}>
                <i className="ti ti-scissors" aria-hidden="true" /> Try the cutout again
              </button>
            </div>
          )}
          {!stage && !set && item?.photo_key && CUTTER && (
            <button type="button" className="dr__btn2" onClick={recut}>
              <i className="ti ti-scissors" aria-hidden="true" /> Re-cut from the saved photo
            </button>
          )}
          {!stage && (
            <div className="dr__btns">
              <button type="button" className="dr__btn2" onClick={() => camera.current?.click()}>
                <i className="ti ti-camera" aria-hidden="true" /> {set || existing?.key ? 'Retake' : 'Take a photo'}
              </button>
              <button type="button" className="dr__btn2" onClick={() => library.current?.click()}>
                <i className="ti ti-photo-plus" aria-hidden="true" /> From library
              </button>
            </div>
          )}
        </Field>

        <Field label="Colours" hint={set && !coloursTouched ? 'read from the photo' : undefined}>
          <div className="dr__chips">
            {COLOURS.map((c) => {
              const on = colours.includes(c.value);
              return (
                <button
                  key={c.value}
                  type="button"
                  className={`dr__swatch ${on ? 'dr__swatch--on' : ''}`}
                  aria-pressed={on}
                  title={c.label}
                  onClick={() => {
                    setColoursTouched(true);
                    setColours(on ? colours.filter((v) => v !== c.value) : [...colours, c.value]);
                  }}
                >
                  <span className={`dr__dot ${c.hex === 'pattern' ? 'dr__dot--print' : ''}`} style={c.hex === 'pattern' ? undefined : { background: c.hex }} />
                  {c.label}
                </button>
              );
            })}
          </div>
        </Field>

        <Field label="Temperature">
          <Chips options={BANDS} value={bands} onChange={setBands} />
        </Field>
        <Field label="Feel">
          <Chips options={feelOptions} value={feel} onChange={setFeel} />
          <div className="dr__addrow">
            <input
              className="dr__input"
              value={newFeel}
              onChange={(e) => setNewFeel(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addFeel())}
              placeholder="Add a word"
              maxLength={32}
            />
            <button type="button" className="dr__btn2" onClick={addFeel} disabled={!feelValue(newFeel)}>
              Add
            </button>
          </div>
        </Field>
        <Field label="Occasions">
          <Chips options={OCCASIONS} value={occasions} onChange={setOccasions} />
        </Field>
        <Field label="How often">
          <Chips options={WEAR} value={wear} onChange={setWear} single />
        </Field>

        <div className="dr__pair">
          <Field label="Brand">
            <input className="dr__input" value={brand} onChange={(e) => setBrand(e.target.value)} maxLength={60} />
          </Field>
          <Field label="Size">
            <input className="dr__input" value={size} onChange={(e) => setSize(e.target.value)} maxLength={30} />
          </Field>
        </div>
        <Field label="Material">
          <input className="dr__input" value={material} onChange={(e) => setMaterial(e.target.value)} maxLength={60} />
        </Field>
        <Field label="Notes">
          <textarea className="dr__input dr__textarea" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={3} />
        </Field>

        {clash.clash && <SaveClash what={clash.words(PIECE_WORDS)} busy={saving} onMine={() => keep('mine')} onLatest={() => keep('latest')} />}
        {error && (
          <p className="dr__error" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="dr__btn" onClick={save} disabled={saving || !!stage}>
          {saving ? 'Saving…' : item ? 'Save changes' : 'Save piece'}
        </button>
        {!item && !set && <p className="dr__muted dr__center"><i className={`ti ${categoryIcon(category)}`} aria-hidden="true" /> No photo needed to save it.</p>}
      </div>
    </Sheet>
    {editingCategories && (
      <CategoryEditor
        items={items}
        onClose={() => setEditingCategories(false)}
        onChanged={(list, moved) => {
          onCategoriesChanged(list, moved);
          // A removal moved this piece: follow it. A category that's gone: pick again.
          const now = item && moved?.find((i) => i.id === item.id)?.category;
          setCategory((c) => (now && c === item?.category ? now : list.some((x) => x.value === c) ? c : ''));
        }}
      />
    )}
    </>
  );
}
