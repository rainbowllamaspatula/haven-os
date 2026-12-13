/**
 * A picture as the Gallery holds it, and the small sums every part of the room
 * shares.
 */
import { IMPORTED_FROM, companionDoors } from '../this-house';
import { apiUrl } from '../api';

// ── The images row (mirrors backend/src/gallery.ts ImageRow) ─────────────────
export type ImageRow = {
  id: string;
  source: 'elle' | 'vosjay' | 'chatjay' | 'import';
  status: 'pending' | 'complete' | 'error';
  path: 'verbatim' | 'authored' | 'imported';
  error: string | null;
  prompt_raw: string;
  prompt_rendered: string | null;
  model: string;
  aspect_ratio: string | null;
  resolution: string | null;
  storage_path: string | null;
  thumbnail_path: string | null;
  width: number | null;
  height: number | null;
  cost: number | null;
  reference_images: { slug: string; role: string }[] | null;
  oneoff_reference: OneoffRef | null;
  favourite: boolean;
  tags: string[];
  created_at: string;
  completed_at: string | null;
  // ── Phase 2: the back catalogue ──
  origin: Origin;
  original_created_at: string | null;
  sort_at: string; // coalesce(original_created_at, created_at) — when it was MADE
  prompt_known: boolean;
  prompt_author: string | null;
  subjects: string[];
  title: string | null;
  notes: string | null;
  generation_params: Record<string, unknown> | null;
};

// Where an image was made (`source` stays "which door"): the house's own
// Gallery first, then wherever this house has brought pictures in from.
export type Origin = string;
export const ORIGIN_LABEL: Record<Origin, string> = { vale_os: 'Gallery', ...IMPORTED_FROM };
/** A house that's brought none in has nothing to choose between. */
export const HAS_IMPORTS = Object.keys(IMPORTED_FROM).length > 0;

export type Reference = { slug: string; kind: 'character' | 'location'; display_name: string };
/** A one-off (non-canon) reference, stored with the generation that used it. */
export type OneoffRef = { path: string; note?: string | null };
export type ModelSpec = {
  id: string;
  label: string;
  aspectRatios: string[];
  resolutions: string[];
  maxRefs: number;
};

// Door labels resolve from Identity: the source slugs are stable identifiers in
// live rows, the names shown are this house's. 'chatjay' is the
// external-connector door (the companion in a claude.ai chat).
export const sourceLabels = (
  userName: string,
  companionName: string,
): Record<ImageRow['source'], string> => ({
  elle: userName,
  ...companionDoors(companionName),
  import: 'Imported',
});

// "THURSDAY 17 JULY 2026" — grid group headers, dated in the install's own
// timezone (Identity config).
export const dayFmtFor = (tz: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
export const dayKeyFmtFor = (tz: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

// The grid's clock. `?? created_at` keeps a pre-migration row honest.
export const madeAt = (r: ImageRow) => r.sort_at ?? r.created_at;

// What a download should be called: the stored object's own extension
// (imports keep their jpgs and webps untouched).
export const extOf = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1] ?? 'png';

export function fileUrl(path: string): string {
  return apiUrl(`/gallery/file/${path}`);
}
