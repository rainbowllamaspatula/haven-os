/**
 * A piece's form, in its two shapes (PieceForm.tsx is the screen):
 *
 *   PieceValues  what the form's boxes and chips hold (an empty box is '')
 *   PieceFields  what a save sends, as the house holds it (an empty box is null)
 *
 * The form sends only what she changed (changedFields.ts). That is worked
 * out by comparing two PieceFields: the one the form opened with, and the
 * one it holds now. So an untouched form must come out the same both ways,
 * or it would send fields she never touched. That is why this is its own
 * file with no screen in it: it can be tested.
 *
 * The photo is not here. A new photo travels beside the fields and is never
 * something Jay changes, so there is nothing to clash with.
 */
import type { Fate, Item } from './data';

export type PieceValues = {
  name: string;
  category: string;
  fate: Fate;
  colours: string[];
  bands: string[];
  occasions: string[];
  feel: string[];
  /** "How often" is a one-of chip row, held as a list of none or one. */
  wear: string[];
  brand: string;
  size: string;
  material: string;
  notes: string;
};

export type PieceFields = {
  name: string;
  category: string;
  fate: Fate;
  colours: string[];
  bands: string[];
  occasions: string[];
  feel: string[];
  wear: string | null;
  brand: string | null;
  size: string | null;
  material: string | null;
  notes: string | null;
};

/** The form for a piece, or a blank one. */
export const valuesOf = (item: Item | null): PieceValues => ({
  name: item?.name ?? '',
  category: item?.category ?? '',
  fate: item?.fate ?? 'keep',
  colours: item?.colours ?? [],
  bands: item?.bands ?? [],
  occasions: item?.occasions ?? [],
  feel: item?.feel ?? [],
  wear: item?.wear ? [item.wear] : [],
  brand: item?.brand ?? '',
  size: item?.size ?? '',
  material: item?.material ?? '',
  notes: item?.notes ?? '',
});

/** What a save sends for that form. */
export const fieldsOf = (v: PieceValues): PieceFields => ({
  name: v.name.trim(),
  category: v.category,
  fate: v.fate,
  colours: v.colours,
  bands: v.bands,
  occasions: v.occasions,
  feel: v.feel,
  wear: v.wear[0] ?? null,
  brand: v.brand.trim() || null,
  size: v.size.trim() || null,
  material: v.material.trim() || null,
  notes: v.notes.trim() || null,
});

/** A piece as the house holds it, in the terms a save is sent in. */
export const fieldsOfItem = (item: Item): PieceFields => fieldsOf(valuesOf(item));

/** Back into the form (after she has chosen between hers and the latest). */
export const valuesOfFields = (f: PieceFields): PieceValues => ({
  name: f.name,
  category: f.category,
  fate: f.fate,
  colours: f.colours,
  bands: f.bands,
  occasions: f.occasions,
  feel: f.feel,
  wear: f.wear ? [f.wear] : [],
  brand: f.brand ?? '',
  size: f.size ?? '',
  material: f.material ?? '',
  notes: f.notes ?? '',
});

/** Each field in plain words, for "… changed while you had it open". */
export const PIECE_WORDS: Record<keyof PieceFields, string> = {
  name: 'the name',
  category: 'the category',
  fate: 'the fate',
  colours: 'the colours',
  bands: 'the temperature',
  occasions: 'the occasions',
  feel: 'the feel',
  wear: 'how often',
  brand: 'the brand',
  size: 'the size',
  material: 'the material',
  notes: 'the notes',
};
