// The Dressing Room's photo pipeline — all of it on the phone, before
// anything is uploaded. Ported from the wardrobe template (cutout.ts,
// image.ts, palette.ts), with thanks: its author found the Safari and orientation
// traps first. Changes here: thumbs keep their transparency (the tile's
// paper comes from the active Décor theme, so light and dark both work), the
// original goes through our shared downscalePhoto, and the palette also
// suggests the nearest vocabulary colours.

import { downscalePhoto } from '../photo';
import { COLOURS } from './vocab';
import { CUTTER } from '../this-house';

export type Swatch = { hex: string; share: number };

/** One encoded image, ready to upload. */
export type Encoded = { blob: Blob; type: string };

/** The whole processed set for one piece. */
export type PhotoSet = {
  original: Encoded;
  cutout: Encoded | null;
  thumbCutout: Encoded | null;
  thumbOriginal: Encoded;
  framed: Encoded | null;
  thumbFramed: Encoded | null;
  paletteCutout: Swatch[];
  paletteOriginal: Swatch[];
  /** Why there's no cutout, in words she can read (null when there is one). */
  cutoutError: string | null;
};

// ── Background removal ──────────────────────────────────────────────────────
// The cutter is the house's own (this-house.ts, CUTTER). A house without one
// keeps each picture as taken, or as it came if it's see-through already.

// ── Decoding and encoding ──────────────────────────────────────────────────

async function decodeViaImage(file: Blob): Promise<ImageBitmap> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return await createImageBitmap(img);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 'from-image' applies EXIF rotation; Safari refuses some formats there, so fall back. */
const decode = (b: Blob) =>
  createImageBitmap(b, { imageOrientation: 'from-image' }).catch(() => decodeViaImage(b));

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

const toBlob = (c: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("couldn't encode that photo"))), type, quality),
  );

/** WebP keeps transparency small; Safari can't encode it, so PNG there. */
async function encodeAlpha(c: HTMLCanvasElement): Promise<Encoded> {
  const webp = await toBlob(c, 'image/webp', 0.85).catch(() => null);
  if (webp && webp.type === 'image/webp') return { blob: webp, type: 'image/webp' };
  const png = await toBlob(c, 'image/png');
  return { blob: png, type: 'image/png' };
}

/** Does this image actually use transparency? (A PNG can be fully opaque.) */
export async function hasTransparency(file: Blob): Promise<boolean> {
  if (!/png|webp|avif|gif/i.test(file.type)) return false;
  const bitmap = await createImageBitmap(file).catch(() => decodeViaImage(file));
  const w = Math.min(256, bitmap.width);
  const h = Math.max(1, Math.round((bitmap.height * w) / bitmap.width));
  const c = canvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const { data } = ctx.getImageData(0, 0, w, h);
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 16) clear++;
  return clear > data.length / 4 / 50; // more than 2% see-through
}

// ── Framing (the template's trimAndFrame / frameOpaque) ────────────────────────────

/**
 * Bounding box of "solid" pixels, ignoring sparse noise: a column/row counts
 * only if at least `minFrac` of it is solid (and at least 3 pixels).
 */
function solidBox(
  w: number,
  h: number,
  solid: (index: number) => boolean,
  minFrac = 0.004,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const cols = new Uint32Array(w);
  const rows = new Uint32Array(h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (solid(y * w + x)) {
        cols[x]++;
        rows[y]++;
      }
    }
  }
  const needC = Math.max(3, Math.round(h * minFrac));
  const needR = Math.max(3, Math.round(w * minFrac));
  let minX = 0, maxX = w - 1, minY = 0, maxY = h - 1;
  while (minX < w && cols[minX] < needC) minX++;
  while (maxX >= 0 && cols[maxX] < needC) maxX--;
  while (minY < h && rows[minY] < needR) minY++;
  while (maxY >= 0 && rows[maxY] < needR) maxY--;
  if (minX > maxX || minY > maxY) return null;
  return { minX, minY, maxX, maxY };
}

const FRAME_W = 1200;
const FRAME_H = 1600;
const MARGIN = 0.06; // fraction of the frame kept clear on each side

function placeInFrame(
  src: CanvasImageSource,
  box: { minX: number; minY: number; maxX: number; maxY: number },
  fill: string | null,
): HTMLCanvasElement {
  const bw = box.maxX - box.minX + 1;
  const bh = box.maxY - box.minY + 1;
  const scale = Math.min((FRAME_W * (1 - 2 * MARGIN)) / bw, (FRAME_H * (1 - 2 * MARGIN)) / bh);
  const dw = Math.round(bw * scale);
  const dh = Math.round(bh * scale);
  const out = canvas(FRAME_W, FRAME_H);
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error("couldn't process that photo");
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, FRAME_W, FRAME_H);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, box.minX, box.minY, bw, bh, Math.round((FRAME_W - dw) / 2), Math.round((FRAME_H - dh) / 2), dw, dh);
  return out;
}

/**
 * A cutout (transparent background) → the garment's edges found from the
 * alpha channel, set centred on a 3:4 transparent frame with the same margin
 * every time, so a coat from across the room and a shoe up close match.
 */
export async function trimAndFrame(cutout: Blob): Promise<HTMLCanvasElement | null> {
  const bitmap = await createImageBitmap(cutout);
  const src = canvas(bitmap.width, bitmap.height);
  const sctx = src.getContext('2d', { willReadFrequently: true });
  if (!sctx) throw new Error("couldn't process that photo");
  sctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = sctx.getImageData(0, 0, src.width, src.height);
  // Faint specks and the ghost of a gradient background don't count.
  const box = solidBox(src.width, src.height, (i) => data[i * 4 + 3] > 64);
  return box ? placeInFrame(src, box, null) : null;
}

/**
 * An ordinary photo, framed the way cutouts are: the garment found against
 * its own flat background (the corners), cropped with the same margin, on a
 * 3:4 canvas of that background colour. For shots the cutter can't handle
 * (white on white, busy prints).
 */
export async function frameOpaque(photo: Blob): Promise<HTMLCanvasElement | null> {
  const bitmap = await decode(photo);
  const src = canvas(bitmap.width, bitmap.height);
  const sctx = src.getContext('2d', { willReadFrequently: true });
  if (!sctx) throw new Error("couldn't process that photo");
  sctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = sctx.getImageData(0, 0, src.width, src.height);
  const corner = (x: number, y: number) => {
    const i = (y * src.width + x) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const cs = [corner(2, 2), corner(src.width - 3, 2), corner(2, src.height - 3), corner(src.width - 3, src.height - 3)];
  const bg = [0, 1, 2].map((k) => Math.round(cs.reduce((a, c) => a + c[k], 0) / 4));
  const differs = (i: number) =>
    Math.abs(data[i * 4] - bg[0]) + Math.abs(data[i * 4 + 1] - bg[1]) + Math.abs(data[i * 4 + 2] - bg[2]) > 48;
  const box = solidBox(src.width, src.height, differs);
  return box ? placeInFrame(src, box, `rgb(${bg[0]} ${bg[1]} ${bg[2]})`) : null;
}

// ── Thumbs ──────────────────────────────────────────────────────────────────

/**
 * The 480×640 grid copy. A cutout keeps its shape and its transparency (drawn
 * centred, contain); an ordinary photo is cropped to 3:4 (cover).
 */
async function makeThumb(source: CanvasImageSource & { width: number; height: number }, contain: boolean): Promise<Encoded> {
  const w = 480;
  const h = 640;
  const c = canvas(w, h);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error("couldn't process that photo");
  ctx.imageSmoothingQuality = 'high';
  const s = contain ? Math.min(w / source.width, h / source.height) : Math.max(w / source.width, h / source.height);
  const dw = source.width * s;
  const dh = source.height * s;
  ctx.drawImage(source, (w - dw) / 2, (h - dh) / 2, dw, dh);
  if (contain) return encodeAlpha(c);
  return { blob: await toBlob(c, 'image/jpeg', 0.82), type: 'image/jpeg' };
}

// ── Colours (the template's palette.ts) ────────────────────────────────────────────

function toHex(r: number, g: number, b: number) {
  return '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}

/**
 * Up to six real colours from the photo, with the share of pixels each
 * covers. On a cutout only garment pixels count; on a plain photo, pixels
 * close to the corner colour (the background) are skipped.
 */
export function extractPalette(src: CanvasImageSource & { width: number; height: number }, isCutout: boolean): Swatch[] {
  const w = 96;
  const h = Math.max(1, Math.round((src.height * w) / src.width));
  const c = canvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(src, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const bg = isCutout ? null : [data[(w + 1) * 4], data[(w + 1) * 4 + 1], data[(w + 1) * 4 + 2]];

  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  let total = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (isCutout && data[i + 3] < 160) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (bg && Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]) < 60) continue;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const e = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += r; e.g += g; e.b += b;
    bins.set(key, e);
    total++;
  }
  if (total < 50) return [];

  // Biggest bins first; fold any close to a chosen colour into it.
  const picked: { r: number; g: number; b: number; n: number }[] = [];
  for (const e of [...bins.values()].sort((a, b) => b.n - a.n)) {
    const r = e.r / e.n, g = e.g / e.n, b = e.b / e.n;
    const near = picked.find((p) => Math.abs(p.r - r) + Math.abs(p.g - g) + Math.abs(p.b - b) < 90);
    if (near) {
      const n = near.n + e.n;
      near.r = (near.r * near.n + r * e.n) / n;
      near.g = (near.g * near.n + g * e.n) / n;
      near.b = (near.b * near.n + b * e.n) / n;
      near.n = n;
    } else picked.push({ r, g, b, n: e.n });
  }
  return picked
    .sort((a, b) => b.n - a.n)
    .slice(0, 6)
    .map((p) => ({ hex: toHex(p.r, p.g, p.b), share: Math.round((p.n / total) * 100) / 100 }))
    .filter((s) => s.share >= 0.03);
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** The vocabulary colour nearest a real one (never "print"). */
export function nearestColour(hex: string): string {
  const [r, g, b] = rgb(hex);
  let best = 'black';
  let bestD = Infinity;
  for (const c of COLOURS) {
    if (c.hex === 'pattern') continue;
    const [cr, cg, cb] = rgb(c.hex);
    // Weighted for the eye: green counts most, blue least.
    const d = 2 * (r - cr) ** 2 + 4 * (g - cg) ** 2 + 3 * (b - cb) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c.value;
    }
  }
  return best;
}

/** Vocabulary colours worth pre-ticking: those covering ≥ 12% of the piece. */
export function suggestColours(palette: Swatch[]): string[] {
  const out: string[] = [];
  for (const s of palette) {
    if (s.share < 0.12) continue;
    const v = nearestColour(s.hex);
    if (!out.includes(v)) out.push(v);
  }
  return out.slice(0, 3);
}

// ── The whole set ───────────────────────────────────────────────────────────

/**
 * Everything one photo becomes: the downscaled original, the cutout (unless
 * the cutter fails or finds nothing), the framed fallback, a thumb for each,
 * and the palettes. Elle then picks which to show.
 */
export async function processPhoto(
  file: File,
  onStage: (stage: string, fraction?: number) => void,
): Promise<PhotoSet> {
  onStage('Shrinking the photo');
  const { blob: originalBlob } = await downscalePhoto(file, 1600, 9 * 1024 * 1024);
  const original: Encoded = { blob: originalBlob, type: originalBlob.type };
  const originalBitmap = await decode(originalBlob);

  // An image that already has transparency is already a cutout.
  const transparent = await hasTransparency(file);
  const cut = await runCutter(transparent ? file : originalBlob, transparent, onStage);
  const cutoutCanvas = cut.canvas;

  onStage('Framing it');
  const framedCanvas = await frameOpaque(originalBlob).catch(() => null);

  onStage('Making the thumbnails');
  const cutout = cutoutCanvas ? await encodeAlpha(cutoutCanvas) : null;
  const thumbCutout = cutoutCanvas ? await makeThumb(cutoutCanvas, true) : null;
  const framed = framedCanvas ? { blob: await toBlob(framedCanvas, 'image/jpeg', 0.88), type: 'image/jpeg' } : null;
  const thumbFramed = framedCanvas ? await makeThumb(framedCanvas, false) : null;
  const thumbOriginal = await makeThumb(originalBitmap, false);

  onStage('Reading the colours');
  const paletteCutout = cutoutCanvas ? extractPalette(cutoutCanvas, true) : [];
  const paletteOriginal = extractPalette(originalBitmap, false);
  originalBitmap.close();

  return { original, cutout, thumbCutout, thumbOriginal, framed, thumbFramed, paletteCutout, paletteOriginal, cutoutError: cut.error };
}

/**
 * The cutter, and why it failed when it did. It used to fail quietly (a
 * console.warn nobody on a phone can read, 5 Nov 2026): now the reason comes
 * back for the form to show, with the stage it reached.
 */
async function runCutter(
  source: Blob,
  alreadyCut: boolean,
  onStage: (stage: string, fraction?: number) => void,
): Promise<{ canvas: HTMLCanvasElement | null; error: string | null }> {
  // No cutter in this house: no cutout, and nothing went wrong.
  if (!alreadyCut && !CUTTER) return { canvas: null, error: null };
  let reached = alreadyCut ? 'framing' : 'starting';
  try {
    const cutout = alreadyCut
      ? source
      : await CUTTER!(source, (key, f) => {
          reached = key;
          onStage(key.startsWith('fetch') ? 'Downloading the cutter (about 80 MB, once)' : 'Cutting out', f);
        });
    onStage('Framing it');
    reached = 'framing';
    const canvas = await trimAndFrame(cutout);
    if (!canvas) return { canvas: null, error: 'The cutter ran but found nothing to keep (the whole photo came back see-through).' };
    return { canvas, error: null };
  } catch (e) {
    const err = e as Error;
    console.warn('wardrobe: cutout failed at', reached, err);
    const where = reached.startsWith('fetch')
      ? `while downloading ${reached.replace(/^fetch:/, '')}`
      : reached.startsWith('compute')
        ? `while ${reached.replace(/^compute:/, '')}`
        : reached === 'framing'
          ? 'while framing'
          : 'before it started';
    return { canvas: null, error: `The cutter failed ${where}: ${err?.message || String(e)}` };
  }
}

/** Try the cutter again on a photo already processed — the rest of the set stays. */
export async function retryCutout(set: PhotoSet, onStage: (stage: string, fraction?: number) => void): Promise<PhotoSet> {
  const cut = await runCutter(set.original.blob, false, onStage);
  if (!cut.canvas) return { ...set, cutoutError: cut.error };
  onStage('Making the thumbnails');
  return {
    ...set,
    cutout: await encodeAlpha(cut.canvas),
    thumbCutout: await makeThumb(cut.canvas, true),
    paletteCutout: extractPalette(cut.canvas, true),
    cutoutError: null,
  };
}

// ── Outfits (stage 3, 5 Nov 2026) ───────────────────────────────────────────

/**
 * The template's composeOutfit: the canvas layout drawn into one 600×800 picture.
 * Ours keeps transparency, like the thumbs, so the tile's paper comes from
 * the active Décor theme (light or dark) instead of being baked in. Pieces
 * are fetched as blobs through the API (never a cross-origin <img>), so the
 * canvas can't be tainted in the sandbox.
 */
export async function composeOutfit(
  layout: { x: number; y: number; scale: number; blob: Blob }[],
  w = 600,
  h = 800,
): Promise<Encoded> {
  const c = canvas(w, h);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error("Couldn't prepare the picture.");
  ctx.imageSmoothingQuality = 'high';
  for (const p of layout) {
    let bmp: ImageBitmap;
    try {
      bmp = await createImageBitmap(p.blob);
    } catch {
      continue; // one unreadable piece shouldn't sink the picture
    }
    const dw = p.scale * w;
    const dh = dw * (bmp.height / bmp.width);
    ctx.drawImage(bmp, p.x * w - dw / 2, p.y * h - dh / 2, dw, dh);
    bmp.close();
  }
  return encodeAlpha(c);
}

// ── Trip covers (stage 4, 7 Nov 2026) ───────────────────────────────────────

/**
 * The template's composeCollage: up to six pieces, each fitted in its cell, two
 * columns by up to three rows on a 600x800 frame. Transparent like the rest,
 * so the card takes the theme's paper. Pieces arrive as blobs (never a
 * cross-origin <img>), so the canvas stays clean.
 */
export async function composeCollage(blobs: Blob[], w = 600, h = 800): Promise<Encoded> {
  const picks = blobs.slice(0, 6);
  const c = canvas(w, h);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Could not prepare the cover.');
  ctx.imageSmoothingQuality = 'high';
  const cols = picks.length <= 2 ? 1 : 2;
  const rows = Math.max(1, Math.ceil(picks.length / cols));
  const pad = 28;
  const cw = (w - pad * (cols + 1)) / cols;
  const ch = (h - pad * (rows + 1)) / rows;
  for (let i = 0; i < picks.length; i++) {
    let bmp: ImageBitmap;
    try {
      bmp = await createImageBitmap(picks[i]);
    } catch {
      continue;
    }
    const x0 = pad + (i % cols) * (cw + pad);
    const y0 = pad + Math.floor(i / cols) * (ch + pad);
    const sc = Math.min(cw / bmp.width, ch / bmp.height);
    const dw = bmp.width * sc;
    const dh = bmp.height * sc;
    ctx.drawImage(bmp, x0 + (cw - dw) / 2, y0 + (ch - dh) / 2, dw, dh);
    bmp.close();
  }
  return encodeAlpha(c);
}
