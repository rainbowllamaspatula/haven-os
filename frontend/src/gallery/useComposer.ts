/**
 * The composer's state and what it sends. It lives in the Gallery, not in the
 * composer's own markup (Composer.tsx), because the open picture fills it too:
 * "Use prompt" and "Use settings".
 */
import { useState } from 'react';
import { api } from '../api';
import { downscalePhoto } from '../photo';
import { fileUrl, type ImageRow, type ModelSpec, type Reference } from './rows';

/** The composer's one-off: uploading, ready (path known), or failed. */
type ComposerOneoff = { status: 'uploading' | 'ready' | 'error'; previewUrl: string; local: boolean; path?: string; error?: string; note?: string };

const COMPOSER_FOLDED_KEY = 'vale-gallery-composer-folded';
// The one-off reference: downscaled on-device like a chat photo; getimg takes
// reference fetches up to 10 MB, so that's the cap after encoding.
const ONEOFF_MAX_EDGE = 2048;
const ONEOFF_MAX_BYTES = 10 * 1024 * 1024;

// crypto.randomUUID with the getRandomValues fallback (Thu's iOS/HTTP lesson).
function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** `onMade` gets each new picture, still being made, for the grid. */
export function useComposer(models: ModelSpec[], references: Reference[], onMade: (row: ImageRow) => void) {
  const [prompt, setPrompt] = useState('');
  const [polish, setPolish] = useState(false); // OFF by default — verbatim is the fence
  const [aspectPick, setAspect] = useState('1:1');
  const [resolutionPick, setResolution] = useState('1K');
  const [selRefsPick, setSelRefs] = useState<string[]>([]);
  // One extra reference for this generation only — never the canon set.
  const [oneoff, setOneoffState] = useState<ComposerOneoff | null>(null);
  const [composeError, setComposeError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);

  // The picker: catalog order is the server's (NB2 first — the house default).
  const [modelId, setModelId] = useState<string | null>(null);
  const model = models.find((m) => m.id === modelId) ?? models[0] ?? null;

  // Switching models re-validates every dependent option (Thu's pattern):
  // anything the new model can't do falls back to its first allowed value,
  // and picked refs clamp to its cap.
  function pickModel(m: ModelSpec) {
    setModelId(m.id);
    setAspect((a) => (m.aspectRatios.includes(a) ? a : m.aspectRatios[0]));
    setResolution((r) => (m.resolutions.includes(r) ? r : m.resolutions[0]));
    setSelRefs((sel) => sel.slice(0, Math.max(0, m.maxRefs - (oneoff ? 1 : 0))));
  }
  // The list itself can change under her too (Elle's Fuse Box picks can
  // preselect a model with no 1K), so what's sent is always clamped to the
  // model in force — never a value it would refuse.
  const aspect = model && !model.aspectRatios.includes(aspectPick) ? model.aspectRatios[0] : aspectPick;
  const resolution = model && !model.resolutions.includes(resolutionPick) ? model.resolutions[0] : resolutionPick;
  // The one-off takes one of the model's reference slots.
  const refCap = model ? Math.max(0, model.maxRefs - (oneoff ? 1 : 0)) : 0;
  const selRefs = model && selRefsPick.length > refCap ? selRefsPick.slice(0, refCap) : selRefsPick;
  // A one-off on a model that takes no references can't be sent — say so, never drop it silently.
  const oneoffBlocked = !!oneoff && !!model && model.maxRefs === 0;

  // ── Composer fold (remembered, Hearth-style) ───────────────────────────────
  const [composerFolded, setComposerFolded] = useState(
    () => localStorage.getItem(COMPOSER_FOLDED_KEY) === '1',
  );
  function toggleComposer() {
    setComposerFolded((f) => {
      try {
        localStorage.setItem(COMPOSER_FOLDED_KEY, f ? '' : '1');
      } catch {
        /* storage unavailable — fold still works for the session */
      }
      return !f;
    });
  }

  async function generate() {
    const text = prompt.trim();
    if (!text || generating || !model) return;
    if (oneoff && oneoff.status !== 'ready') return;
    if (oneoffBlocked) return;
    setComposeError(null);
    setGenerating(true);
    try {
      const res = await api(`/gallery/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: uuid(),
          prompt: text,
          path: polish ? 'authored' : 'verbatim',
          model: model.id,
          aspect_ratio: aspect,
          resolution,
          reference_slugs: selRefs,
          ...(oneoff?.path ? { oneoff_reference: { path: oneoff.path, ...(oneoff.note ? { note: oneoff.note } : {}) } } : {}),
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        setComposeError(data.error ?? 'generation failed to start');
        return;
      }
      // Prepend regardless of view — she just made it; she should see it.
      onMade(data.image);
    } catch (err) {
      setComposeError((err as Error).message);
    } finally {
      setGenerating(false);
    }
  }

  function clearComposer() {
    setPrompt('');
    setSelRefs([]);
    setOneoff(null);
    setPolish(false);
    setComposeError(null);
  }

  // ── The one-off reference ────────────────────────────────────────────────
  // Swapping or removing it frees the local preview's object URL.
  function setOneoff(next: ComposerOneoff | null) {
    setOneoffState((prev) => {
      if (prev?.local && prev.previewUrl !== next?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return next;
    });
  }

  // Downscale on-device, upload straight away (while she's still typing), and
  // hold the oneoff/ key for the next Generate. It stays in the composer after
  // generating, so a second take reuses it; Clear or × drops it.
  async function attachOneoff(file: File | null | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setComposeError("that isn't an image");
      return;
    }
    let scaled: { blob: Blob };
    try {
      scaled = await downscalePhoto(file, ONEOFF_MAX_EDGE, ONEOFF_MAX_BYTES);
    } catch (err) {
      setComposeError(err instanceof Error ? err.message : "couldn't read that image");
      return;
    }
    setComposeError(null);
    const previewUrl = URL.createObjectURL(scaled.blob);
    setOneoff({ status: 'uploading', previewUrl, local: true });
    try {
      const fd = new FormData();
      fd.append('image', scaled.blob, 'reference');
      const res = await api('/gallery/oneoff', { method: 'POST', body: fd });
      const data = await res.json();
      if (!data.ok || typeof data.path !== 'string') throw new Error(data.error ?? 'upload failed');
      setOneoffState((cur) => (cur?.previewUrl === previewUrl ? { ...cur, status: 'ready', path: data.path } : cur));
    } catch (err) {
      const error = err instanceof Error ? err.message : 'upload failed';
      setOneoffState((cur) => (cur?.previewUrl === previewUrl ? { ...cur, status: 'error', error } : cur));
    }
  }

  // A picture from another room as the one-off (rooms.tsx gives the Gallery its
  // pickers): shown at once, and ready when that room has handed it over.
  async function attachFrom(previewUrl: string, hand: () => Promise<{ path: string; note?: string }>) {
    setComposeError(null);
    setOneoff({ status: 'uploading', previewUrl, local: false });
    try {
      const { path, note } = await hand();
      setOneoffState((cur) => (cur?.previewUrl === previewUrl ? { ...cur, status: 'ready', path, note } : cur));
    } catch (err) {
      const error = err instanceof Error ? err.message : "couldn't use that";
      setOneoffState((cur) => (cur?.previewUrl === previewUrl ? { ...cur, status: 'error', error } : cur));
    }
  }

  // A row's one-off back into the composer (Use prompt / Use settings): the
  // same stored object, no re-upload.
  function oneoffFromRow(row: ImageRow): ComposerOneoff | null {
    const ref = row.oneoff_reference;
    return ref?.path ? { status: 'ready', path: ref.path, previewUrl: fileUrl(ref.path), local: false } : null;
  }

  function toggleRef(slug: string) {
    setSelRefs((sel) => {
      if (sel.includes(slug)) return sel.filter((s) => s !== slug);
      if (model && sel.length >= refCap) return sel; // cap, silently firm
      return [...sel, slug];
    });
  }

  function applyPrompt(row: ImageRow) {
    setPrompt(row.prompt_raw);
    // The one-off belongs to the prompt it was made with: it rides along.
    const carried = oneoffFromRow(row);
    if (carried) setOneoff(carried);
  }

  // Thu's pair, both halves: "use prompt" reloads the words; this reloads the
  // knobs — model, ratio, size, refs, and the Polish state the row was made
  // with — each clamped to what the (possibly different) current catalog
  // still allows.
  function applyPromptSettings(row: ImageRow) {
    const m = models.find((x) => x.id === row.model);
    if (m) {
      setModelId(m.id);
      setAspect(row.aspect_ratio && m.aspectRatios.includes(row.aspect_ratio) ? row.aspect_ratio : m.aspectRatios[0]);
      setResolution(row.resolution && m.resolutions.includes(row.resolution) ? row.resolution : m.resolutions[0]);
      const known = new Set(references.map((r) => r.slug));
      const cap = Math.max(0, m.maxRefs - (row.oneoff_reference ? 1 : 0));
      setSelRefs((row.reference_images ?? []).map((r) => r.slug).filter((s) => known.has(s)).slice(0, cap));
    }
    // Settings means the whole ask: the row's one-off, or none.
    setOneoff(oneoffFromRow(row));
    setPolish(row.path === 'authored');
  }

  return {
    prompt, setPrompt, polish, setPolish, model, pickModel, aspect, setAspect, resolution, setResolution,
    selRefs, toggleRef, oneoff, setOneoff, oneoffBlocked, attachOneoff, attachFrom,
    composeError, generating, generate, clearComposer, composerFolded, toggleComposer, applyPrompt, applyPromptSettings,
  };
}

export type ComposerState = ReturnType<typeof useComposer>;
