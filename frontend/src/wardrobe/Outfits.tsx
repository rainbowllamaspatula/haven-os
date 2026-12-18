/**
 * The Dressing Room — stage 3, outfits (5 Nov 2026). A few pieces on a 3:4
 * canvas, kept as one picture with a name and occasions.
 *
 * The canvas is the template's outfit-editor.tsx, ported with thanks: plain pointer
 * events — one finger drags, two fingers pinch to resize, a tap selects and
 * offers Back / Forward / Remove — and every position a fraction of the
 * canvas, so the layout reads the same on the phone and the big monitor.
 * Ours adds − / + and the mouse wheel for the big monitor, which has no pinch.
 *
 * The picture is composed on the device (image.ts composeOutfit) and sent
 * once. An outfit Jay saved arrives with no picture: the outfit view
 * composes it the first time it's opened.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createOutfit,
  deleteOutfit,
  fileUrl,
  isGone,
  markOutfitWorn,
  outfitBands,
  pieceBlob,
  shownKey,
  updateItem,
  updateOutfit,
  wornWords,
  type Item,
  type Outfit,
  type Placement,
} from './data';
import { composeOutfit } from './image';
import { Sheet } from './Sheet';
import { useIdentity } from '../identity';
import { fieldsKey } from '../closeGuard';
import { BANDS, OCCASIONS, categories, categoryIcon, label } from './vocab';

// The template's default landing width per category (fraction of the canvas),
// remapped to our vocabulary, so a bag doesn't arrive the size of a coat.
const DEFAULT_SCALE: Record<string, number> = {
  jackets: 0.52, jumpers: 0.48, dresses: 0.55, playsuits: 0.55, shirts: 0.45, tops: 0.42, tshirts: 0.42, polos: 0.42,
  trousers: 0.42, jeans: 0.42, shorts: 0.38, skirts: 0.42, loungewear: 0.45, swimwear: 0.35,
  trainers: 0.28, sandals: 0.26, boots: 0.3, bags: 0.3, accessories: 0.22, jewellery: 0.16, socks: 0.2,
};
const MIN_SCALE = 0.08;
const MAX_SCALE = 1.2;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The picture for a layout, composed from each piece's shown photo. */
async function composeFor(layout: Placement[], byId: Map<string, Item>) {
  const parts = await Promise.all(
    layout.map(async (p) => {
      const key = byId.get(p.item_id) ? shownKey(byId.get(p.item_id)!).key : null;
      if (!key) return null;
      try {
        return { ...p, blob: await pieceBlob(key) };
      } catch {
        return null;
      }
    }),
  );
  return composeOutfit(parts.filter((x): x is Placement & { blob: Blob } => !!x));
}

// ── The palette strip (the template's palette.tsx, simplified) ──────────────────────

function hsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = (max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4) / 6;
  return [h, s, l];
}
/** Neutrals to the ends (light first, dark last), the rest round the wheel: a gradient, not a jumble. */
function wheelOrder(hex: string): number {
  const [h, s, l] = hsl(hex);
  if (s < 0.12) return l > 0.5 ? -1 + l * 0.5 : 2 + (1 - l);
  return h;
}

export function OutfitPalette({ pieces }: { pieces: Item[] }) {
  const blocks = useMemo(() => {
    const out: { hex: string; share: number }[] = [];
    for (const p of pieces) for (const s of p.palette ?? []) out.push({ hex: s.hex, share: s.share / pieces.length });
    return out.sort((a, b) => wheelOrder(a.hex) - wheelOrder(b.hex));
  }, [pieces]);
  if (!blocks.length) return null;
  return (
    <div className="dr__palette" aria-label="The outfit's colours">
      {blocks.map((s, i) => (
        <span key={`${s.hex}-${i}`} className="dr__palette-sw" style={{ background: s.hex, flexGrow: Math.max(s.share, 0.04) }} title={s.hex} />
      ))}
    </div>
  );
}

// ── The grid tile ────────────────────────────────────────────────────────────

export function OutfitTile({ outfit, byId, onOpen }: { outfit: Outfit; byId: Map<string, Item>; onOpen: () => void }) {
  const pieces = outfit.layout.map((p) => byId.get(p.item_id)).filter((i): i is Item => !!i);
  const gone = pieces.some(isGone);
  return (
    <button className="dr__tile" onClick={onOpen}>
      <span className="dr__tile-img">
        {outfit.picture_key ? (
          <img src={fileUrl(outfit.picture_key)} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="dr__ph">
            <i className="ti ti-layout-collage" aria-hidden="true" />
            <span>{pieces.length} pieces · picture on first open</span>
          </span>
        )}
        {gone && <span className="dr__fate dr__fate--donate">Has a gone piece</span>}
      </span>
      <span className="dr__tile-name">{outfit.name}</span>
    </button>
  );
}

// ── The outfit view ──────────────────────────────────────────────────────────

export function OutfitView({
  outfit,
  byId,
  today,
  onOpenPiece,
  onEdit,
  onChanged,
  onDeleted,
}: {
  outfit: Outfit;
  byId: Map<string, Item>;
  today: string;
  onOpenPiece: (id: string) => void;
  onEdit: () => void;
  onChanged: (o: Outfit, items?: Item[]) => void;
  onDeleted: () => void;
}) {
  const companion = useIdentity().companion_name;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [composing, setComposing] = useState(false);
  // A mis-tap on Wore this: the outfit's and each piece's last_worn before it.
  const [undoWorn, setUndoWorn] = useState<{ outfit: string | null; pieces: [string, string | null][] } | null>(null);
  const pieces = outfit.layout.map((p) => byId.get(p.item_id)).filter((i): i is Item => !!i);
  const bands = outfitBands(pieces);
  const tried = useRef<string | null>(null);

  // An outfit Jay saved has no picture yet: compose it now, once.
  useEffect(() => {
    if (outfit.picture_key || tried.current === outfit.id) return;
    tried.current = outfit.id;
    let alive = true;
    (async () => {
      setComposing(true);
      try {
        const picture = await composeFor(outfit.layout, byId);
        const saved = await updateOutfit(outfit.id, {}, picture);
        if (alive) onChanged(saved);
      } catch (e) {
        if (alive) setError(`Couldn't make its picture: ${(e as Error).message}`);
      } finally {
        if (alive) setComposing(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [outfit, byId, onChanged]);

  return (
    <div className="dr__piece">
      <div className="dr__hero dr__hero--cutout">
        {outfit.picture_key ? (
          <img src={fileUrl(outfit.picture_key)} alt={outfit.name} />
        ) : (
          <span className="dr__ph dr__ph--big">
            <i className="ti ti-layout-collage" aria-hidden="true" />
            <span>{composing ? 'Making its picture…' : 'No picture yet'}</span>
          </span>
        )}
      </div>

      <OutfitPalette pieces={pieces.filter((p) => !isGone(p))} />

      <div className="dr__row">
        <button
          className="dr__btn"
          disabled={busy || outfit.last_worn === today}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const before = { outfit: outfit.last_worn, pieces: pieces.map((i) => [i.id, i.last_worn] as [string, string | null]) };
              const r = await markOutfitWorn(outfit.id);
              if (r.outfit) onChanged(r.outfit, r.items);
              setUndoWorn(before);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <i className="ti ti-check" aria-hidden="true" /> Wore this
        </button>
        {wornWords(outfit.last_worn, today) && <span className="dr__muted">{wornWords(outfit.last_worn, today)}</span>}
        {undoWorn && outfit.last_worn === today && (
          <button
            className="dr__link"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                // Only the pieces this tap actually changed go back.
                const restored: Item[] = [];
                for (const [id, prev] of undoWorn.pieces) {
                  const now = byId.get(id);
                  if (now && now.last_worn !== prev) restored.push(await updateItem(id, { last_worn: prev }, null));
                }
                const o = await updateOutfit(outfit.id, { last_worn: undoWorn.outfit }, null);
                const items = [...byId.values()].map((i) => restored.find((r) => r.id === i.id) ?? i);
                onChanged(o, items);
                setUndoWorn(null);
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Undo
          </button>
        )}
      </div>

      <dl className="dr__facts">
        {outfit.occasions.length > 0 && (
          <div>
            <dt>Occasions</dt>
            <dd>{outfit.occasions.map((o) => label(OCCASIONS, o)).join(', ')}</dd>
          </div>
        )}
        <div>
          <dt>Temperature</dt>
          <dd>{bands.length ? bands.map((b) => label(BANDS, b)).join(' · ') : 'Any (no piece is tagged)'}</dd>
        </div>
        {outfit.saved_by === 'jay' && (
          <div>
            <dt>Saved by</dt>
            <dd>{companion}</dd>
          </div>
        )}
      </dl>
      {outfit.notes && <p className="dr__notes">{outfit.notes}</p>}

      <div className="dr__field">
        <span className="dr__flabel">Pieces</span>
        <div className="dr__grid dr__grid--dense">
          {pieces.map((i) => (
            <button key={i.id} className={`dr__tile ${isGone(i) ? 'dr__tile--archived' : ''}`} onClick={() => onOpenPiece(i.id)}>
              <span className="dr__tile-img">
                {i.thumb_key ? (
                  <img src={fileUrl(i.thumb_key)} alt="" loading="lazy" />
                ) : (
                  <span className="dr__ph">
                    <i className={`ti ${categoryIcon(i.category)}`} aria-hidden="true" />
                  </span>
                )}
                {isGone(i) && <span className="dr__fate dr__fate--bin">Gone</span>}
              </span>
              <span className="dr__tile-name">{i.name}</span>
            </button>
          ))}
        </div>
        {pieces.some(isGone) && <p className="dr__muted">A gone piece stays in the picture as a memory. {companion} won't suggest this outfit.</p>}
      </div>

      {error && (
        <p className="dr__error" role="alert">
          {error}
        </p>
      )}

      <div className="dr__btns">
        <button className="dr__btn2" onClick={onEdit} disabled={busy}>
          <i className="ti ti-pencil" aria-hidden="true" /> Edit
        </button>
        <button
          className={`dr__btn2 ${confirmDelete ? 'dr__btn2--danger' : ''}`}
          disabled={busy}
          onClick={async () => {
            if (!confirmDelete) return setConfirmDelete(true);
            setBusy(true);
            try {
              await deleteOutfit(outfit.id);
              onDeleted();
            } catch (e) {
              setError((e as Error).message);
              setBusy(false);
            }
          }}
        >
          <i className="ti ti-trash" aria-hidden="true" /> {confirmDelete ? 'Tap again' : 'Delete'}
        </button>
      </div>
      <p className="dr__muted dr__center">Deleting an outfit never touches its pieces.</p>
    </div>
  );
}

// ── The editor ───────────────────────────────────────────────────────────────

type Gesture = {
  index: number;
  pointers: Map<number, { x: number; y: number }>;
  startLayout: Placement;
  startDist: number | null;
  startMid: { x: number; y: number };
  moved: boolean;
};

export function OutfitEditor({
  outfit,
  items,
  onClose,
  onSaved,
}: {
  outfit: Outfit | null;
  items: Item[];
  onClose: () => void;
  onSaved: (o: Outfit) => void;
}) {
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const [layout, setLayout] = useState<Placement[]>(outfit?.layout ?? []);
  const [selected, setSelected] = useState<number | null>(null);
  const [name, setName] = useState(outfit?.name ?? '');
  const [occasions, setOccasions] = useState<string[]>(outfit?.occasions ?? []);
  const [notes, setNotes] = useState(outfit?.notes ?? '');
  const [query, setQuery] = useState('');
  const [everything, setEverything] = useState(false);
  const [pickCat, setPickCat] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);

  const onCanvas = new Set(layout.map((p) => p.item_id));
  const pickable = items
    .filter((i) => shownKey(i).key && !onCanvas.has(i.id))
    .filter((i) => everything || (!i.archived && (i.fate === 'keep' || i.fate === 'maybe')))
    .filter((i) => !pickCat || i.category === pickCat)
    .filter((i) => {
      const q = query.trim().toLowerCase();
      return !q || `${i.name} ${i.brand ?? ''}`.toLowerCase().includes(q);
    });
  const pickCats = categories().filter((c) => items.some((i) => i.category === c.value && shownKey(i).key));

  const size = () => {
    const r = canvasRef.current?.getBoundingClientRect();
    return r ? { w: r.width, h: r.height } : { w: 1, h: 1 };
  };

  function addPiece(i: Item) {
    setLayout((l) => [...l, { item_id: i.id, x: 0.5, y: 0.5, scale: DEFAULT_SCALE[i.category] ?? 0.4 }]);
    setSelected(layout.length);
  }
  function move(index: number, dir: 1 | -1) {
    setLayout((l) => {
      const j = index + dir;
      if (j < 0 || j >= l.length) return l;
      const next = [...l];
      [next[index], next[j]] = [next[j], next[index]];
      return next;
    });
    setSelected((s) => (s === index ? index + dir : s));
  }
  function remove(index: number) {
    setLayout((l) => l.filter((_, i) => i !== index));
    setSelected(null);
  }
  const resize = useCallback((index: number, factor: number) => {
    setLayout((l) => l.map((p, i) => (i === index ? { ...p, scale: clamp(p.scale * factor, MIN_SCALE, MAX_SCALE) } : p)));
  }, []);

  // The mouse wheel resizes the selected piece (the big monitor's pinch). A
  // native listener, because React's wheel handler is passive and can't stop
  // the sheet scrolling underneath.
  const selectedRef = useRef(selected);
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const s = selectedRef.current;
      if (s === null) return;
      e.preventDefault();
      resize(s, e.deltaY < 0 ? 1.06 : 1 / 1.06);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [resize]);

  function onPointerDown(e: React.PointerEvent, index: number) {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const g = gesture.current;
    if (g && g.index === index) {
      // A second finger: start a pinch.
      g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const pts = [...g.pointers.values()];
      if (pts.length === 2) {
        g.startDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        g.startMid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        g.startLayout = layoutRef.current[index];
      }
      return;
    }
    gesture.current = {
      index,
      pointers: new Map([[e.pointerId, { x: e.clientX, y: e.clientY }]]),
      startLayout: layoutRef.current[index],
      startDist: null,
      startMid: { x: e.clientX, y: e.clientY },
      moved: false,
    };
  }
  function onPointerMove(e: React.PointerEvent) {
    const g = gesture.current;
    if (!g || !g.pointers.has(e.pointerId)) return;
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...g.pointers.values()];
    const { w, h } = size();
    if (pts.length >= 2 && g.startDist) {
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      const scale = clamp(g.startLayout.scale * (dist / g.startDist), MIN_SCALE, MAX_SCALE);
      g.moved = true;
      const dx = (mid.x - g.startMid.x) / w;
      const dy = (mid.y - g.startMid.y) / h;
      setLayout((l) => l.map((p, i) => (i === g.index ? { ...p, scale, x: g.startLayout.x + dx, y: g.startLayout.y + dy } : p)));
      return;
    }
    const dx = (pts[0].x - g.startMid.x) / w;
    const dy = (pts[0].y - g.startMid.y) / h;
    if (Math.abs(dx) * w > 3 || Math.abs(dy) * h > 3) g.moved = true;
    if (!g.moved) return;
    setLayout((l) => l.map((p, i) => (i === g.index ? { ...p, x: g.startLayout.x + dx, y: g.startLayout.y + dy } : p)));
  }
  function onPointerUp(e: React.PointerEvent) {
    const g = gesture.current;
    if (!g) return;
    g.pointers.delete(e.pointerId);
    if (g.pointers.size === 0) {
      if (!g.moved) setSelected((s) => (s === g.index ? null : g.index)); // a tap toggles selection
      gesture.current = null;
    } else {
      // One finger lifted after a pinch: carry on as a drag from here.
      const rest = [...g.pointers.values()][0];
      g.startDist = null;
      g.startMid = { x: rest.x, y: rest.y };
      g.startLayout = layoutRef.current[g.index];
    }
  }

  async function save() {
    setError(null);
    if (!layout.length) return setError('Put at least one piece on the canvas.');
    if (!name.trim()) return setError('Give it a name.');
    setSaving(true);
    try {
      const changedLayout = !outfit || JSON.stringify(outfit.layout) !== JSON.stringify(layout) || !outfit.picture_key;
      const picture = changedLayout ? await composeFor(layout, byId) : null;
      const fields = { name: name.trim(), occasions, notes: notes.trim() || null, layout };
      const saved = outfit ? await updateOutfit(outfit.id, fields, picture) : await createOutfit(fields, picture);
      onSaved(saved);
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }

  const sel = selected !== null ? layout[selected] : null;
  // Changed since it opened? Pieces placed, moved or resized count.
  const fields = fieldsKey(name, occasions, notes, layout);
  const [opened] = useState(fields);

  return (
    <Sheet title={outfit ? `Edit ${outfit.name}` : 'New outfit'} onClose={onClose} wide dirty={fields !== opened}>
      <div className="dr__outfit-edit">
        <div className="dr__outfit-stage">
          <div ref={canvasRef} className="dr__canvas" onPointerDown={() => setSelected(null)}>
            {layout.length === 0 && (
              <div className="dr__canvas-empty">
                <span>Empty canvas</span>
                <span className="dr__muted">Tap pieces below to add them</span>
              </div>
            )}
            {layout.map((p, i) => {
              const item = byId.get(p.item_id);
              const key = item ? shownKey(item).key : null;
              if (!item || !key) return null;
              return (
                <img
                  key={`${p.item_id}-${i}`}
                  src={fileUrl(key)}
                  alt={item.name}
                  draggable={false}
                  onPointerDown={(e) => onPointerDown(e, i)}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={onPointerUp}
                  className={`dr__canvas-piece ${selected === i ? 'dr__canvas-piece--on' : ''} ${isGone(item) ? 'dr__canvas-piece--gone' : ''}`}
                  style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.scale * 100}%`, zIndex: i + 1 }}
                />
              );
            })}
          </div>
          <div className="dr__canvas-bar">
            {sel && selected !== null ? (
              <>
                <span className="dr__muted dr__canvas-name">{byId.get(sel.item_id)?.name}</span>
                <button className="dr__iconbtn dr__iconbtn--boxed" aria-label="Smaller" onClick={() => resize(selected, 1 / 1.1)}>
                  <i className="ti ti-minus" aria-hidden="true" />
                </button>
                <button className="dr__iconbtn dr__iconbtn--boxed" aria-label="Bigger" onClick={() => resize(selected, 1.1)}>
                  <i className="ti ti-plus" aria-hidden="true" />
                </button>
                <button className="dr__link" onClick={() => move(selected, -1)}>Back</button>
                <button className="dr__link" onClick={() => move(selected, 1)}>Forward</button>
                <button className="dr__link dr__link--danger" onClick={() => remove(selected)}>Remove</button>
              </>
            ) : (
              <span className="dr__muted">{layout.length ? 'Tap a piece to select · drag · pinch (or − / +, or the wheel) to resize' : ''}</span>
            )}
          </div>
        </div>

        <div className="dr__form">
          <div className="dr__field">
            <span className="dr__flabel">Pieces</span>
            <div className="dr__bar-row dr__bar-row--flush">
              <label className="dr__search">
                <i className="ti ti-search" aria-hidden="true" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search pieces" />
              </label>
              <select className="dr__sort" value={pickCat} onChange={(e) => setPickCat(e.target.value)} aria-label="Category">
                <option value="">All categories</option>
                {pickCats.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <label className="dr__check">
              <input type="checkbox" checked={everything} onChange={(e) => setEverything(e.target.checked)} /> Include pieces not moving with me
            </label>
            <div className="dr__grid dr__grid--dense dr__picker">
              {pickable.map((i) => (
                <button key={i.id} className="dr__tile" onClick={() => addPiece(i)}>
                  <span className="dr__tile-img">
                    <img src={fileUrl(i.thumb_key ?? shownKey(i).key!)} alt="" loading="lazy" />
                  </span>
                  <span className="dr__tile-name">{i.name}</span>
                </button>
              ))}
            </div>
            {pickable.length === 0 && <p className="dr__muted">Nothing else to add here.</p>}
            <p className="dr__muted">Pieces without a photo can't go on the canvas yet.</p>
          </div>

          <div className="dr__field">
            <span className="dr__flabel">Name</span>
            <input className="dr__input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="The Friday school one" />
          </div>
          <div className="dr__field">
            <span className="dr__flabel">Occasions</span>
            <div className="dr__chips">
              {OCCASIONS.map((o) => {
                const on = occasions.includes(o.value);
                return (
                  <button
                    key={o.value}
                    className={`dr__chip ${on ? 'dr__chip--on' : ''}`}
                    aria-pressed={on}
                    onClick={() => setOccasions(on ? occasions.filter((x) => x !== o.value) : [...occasions, o.value])}
                  >
                    {o.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="dr__field">
            <span className="dr__flabel">Notes</span>
            <textarea className="dr__input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          {error && (
            <p className="dr__error" role="alert">
              {error}
            </p>
          )}
          <div className="dr__btns">
            <button className="dr__btn2" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button className="dr__btn" onClick={save} disabled={saving}>
              {saving ? 'Saving…' : 'Save outfit'}
            </button>
          </div>
        </div>
      </div>
    </Sheet>
  );
}
