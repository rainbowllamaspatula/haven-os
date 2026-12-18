// The Dressing Room's vocabularies — the template's shape (value / label / hex),
// Elle's contents (the stage 1 brief, 4 Nov 2026). The database stores the
// `value`; a label can change for free. The value lists mirror
// backend/src/wardrobe/rules.ts, which refuses anything else: keep the two in
// step. Category order is the grid's order (tops before shoes); categories
// themselves are Elle's list now (below).

export type Opt = { value: string; label: string };

// Categories are Elle's to edit since 7 Nov 2026 (backend categories.ts, a
// `preferences` row): the room reads the live list with its state. `value`
// never changes, so a rename is a label change every piece follows. `kind` is
// what it is to Jay (suggestion slot, packing group, flat-lay spot).
export type Kind = 'top' | 'bottom' | 'dress' | 'layer' | 'shoes' | 'loungewear' | 'other';
export type Category = { value: string; label: string; icon: string; kind: Kind };

export const KINDS: { value: Kind; label: string }[] = [
  { value: 'top', label: 'A top' },
  { value: 'bottom', label: 'A bottom' },
  { value: 'dress', label: 'A dress or playsuit' },
  { value: 'layer', label: 'A layer' },
  { value: 'shoes', label: 'Shoes' },
  { value: 'loungewear', label: 'Loungewear' },
  { value: 'other', label: 'Something else' },
];

export const DEFAULT_CATEGORIES: Category[] = [
  { value: 'tshirts', label: 'T-shirts', icon: 'ti-shirt', kind: 'top' },
  { value: 'tops', label: 'Tops', icon: 'ti-shirt', kind: 'top' },
  { value: 'polos', label: 'Work polos', icon: 'ti-shirt-sport', kind: 'top' },
  { value: 'shirts', label: 'Shirts', icon: 'ti-shirt', kind: 'top' },
  { value: 'jumpers', label: 'Jumpers & hoodies', icon: 'ti-hanger', kind: 'layer' },
  { value: 'jeans', label: 'Jeans', icon: 'ti-hanger', kind: 'bottom' },
  { value: 'trousers', label: 'Trousers', icon: 'ti-hanger', kind: 'bottom' },
  { value: 'shorts', label: 'Shorts', icon: 'ti-hanger', kind: 'bottom' },
  { value: 'skirts', label: 'Skirts', icon: 'ti-hanger', kind: 'bottom' },
  { value: 'dresses', label: 'Dresses', icon: 'ti-hanger-2', kind: 'dress' },
  { value: 'playsuits', label: 'Playsuits & jumpsuits', icon: 'ti-hanger-2', kind: 'dress' },
  { value: 'loungewear', label: 'Pyjamas & loungewear', icon: 'ti-moon', kind: 'loungewear' },
  { value: 'jackets', label: 'Jackets', icon: 'ti-jacket', kind: 'layer' },
  { value: 'trainers', label: 'Trainers', icon: 'ti-shoe', kind: 'shoes' },
  { value: 'sandals', label: 'Sandals & thongs', icon: 'ti-shoe', kind: 'shoes' },
  { value: 'boots', label: 'Boots', icon: 'ti-shoe', kind: 'shoes' },
  { value: 'bags', label: 'Bags', icon: 'ti-shopping-bag', kind: 'other' },
  { value: 'accessories', label: 'Accessories', icon: 'ti-sunglasses', kind: 'other' },
  { value: 'jewellery', label: 'Jewellery', icon: 'ti-diamond', kind: 'other' },
  { value: 'socks', label: 'Socks', icon: 'ti-hanger', kind: 'other' },
  { value: 'swimwear', label: 'Swimwear', icon: 'ti-swimming', kind: 'other' },
];

let live: Category[] = DEFAULT_CATEGORIES;
/** The live list (the starting one until the room's first read). */
export const categories = (): Category[] => live;
export function setCategories(list: Category[] | undefined) {
  if (list?.length) live = list;
}

// `hex` is only for the swatch and for matching a photo's real colours; the
// database stores `value`. "print" is drawn as a pattern, never matched.
export const COLOURS = [
  { value: 'black', label: 'Black', hex: '#111111' },
  { value: 'white', label: 'White', hex: '#FFFFFF' },
  { value: 'cream', label: 'Cream', hex: '#F3EAD3' },
  { value: 'beige', label: 'Beige', hex: '#D9C7A7' },
  { value: 'camel', label: 'Camel', hex: '#B88A5B' },
  { value: 'brown', label: 'Brown', hex: '#7B4F2E' },
  { value: 'chocolate', label: 'Chocolate', hex: '#4A2C1E' },
  { value: 'grey', label: 'Grey', hex: '#9A9A9A' },
  { value: 'charcoal', label: 'Charcoal', hex: '#3B3B3B' },
  { value: 'navy', label: 'Navy', hex: '#1E2A4A' },
  { value: 'blue', label: 'Blue', hex: '#2F5DA8' },
  { value: 'lightblue', label: 'Light blue', hex: '#A9C7E8' },
  { value: 'teal', label: 'Teal', hex: '#1B7B7E' },
  { value: 'green', label: 'Green', hex: '#2F6B3A' },
  { value: 'olive', label: 'Olive', hex: '#6B6B3A' },
  { value: 'sage', label: 'Sage', hex: '#9DB29A' },
  { value: 'yellow', label: 'Yellow', hex: '#F2D14B' },
  { value: 'mustard', label: 'Mustard', hex: '#D9A23A' },
  { value: 'orange', label: 'Orange', hex: '#E8762B' },
  { value: 'rust', label: 'Rust', hex: '#B5471F' },
  { value: 'red', label: 'Red', hex: '#C62828' },
  { value: 'burgundy', label: 'Burgundy', hex: '#6E1E2B' },
  { value: 'pink', label: 'Pink', hex: '#E88AA8' },
  { value: 'blush', label: 'Blush', hex: '#F1C9C0' },
  { value: 'lilac', label: 'Lilac', hex: '#C3A6D9' },
  { value: 'purple', label: 'Purple', hex: '#5E3A8C' },
  { value: 'gold', label: 'Gold', hex: '#C9A227' },
  { value: 'silver', label: 'Silver', hex: '#BFC3C8' },
  { value: 'print', label: 'Print', hex: 'pattern' },
] as const;

// Temperature bands, not seasons: they travel with her (a wet and dry season
// wouldn't survive the move) and map onto the weather tile in stage 2.
export const BANDS: Opt[] = [
  { value: 'hot', label: 'Hot' },
  { value: 'warm', label: 'Warm' },
  { value: 'cool', label: 'Cool' },
  { value: 'cold', label: 'Cold' },
  { value: 'away', label: 'Away' },
];

export const OCCASIONS: Opt[] = [
  { value: 'school', label: 'School' },
  { value: 'home', label: 'Home' },
  { value: 'out', label: 'Out' },
  { value: 'travel', label: 'Travel' },
  { value: 'date', label: 'Date' },
];

export const FATES: Opt[] = [
  { value: 'keep', label: 'Keep' },
  { value: 'maybe', label: 'Maybe' },
  { value: 'donate', label: 'Donate' },
  { value: 'bin', label: 'Bin' },
];

export const WEAR: Opt[] = [
  { value: 'often', label: 'Often' },
  { value: 'sometimes', label: 'Sometimes' },
  { value: 'rarely', label: 'Rarely' },
];

// The starting feel words. Elle adds her own from the form; any word already
// on a piece shows up as a chip too.
export const FEEL_DEFAULTS: Opt[] = [
  { value: 'soft', label: 'Soft' },
  { value: 'scratchy', label: 'Scratchy' },
  { value: 'too-hot', label: 'Too hot' },
  { value: 'tight', label: 'Tight' },
  { value: 'bad-day-safe', label: 'Bad-day safe' },
];

/** "Bad-day safe" → "bad-day-safe" (the backend's feelValue). */
export function feelValue(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** "bad-day-safe" → "Bad-day safe" for a word Elle added herself. */
export function feelLabel(value: string): string {
  const known = FEEL_DEFAULTS.find((f) => f.value === value);
  if (known) return known.label;
  const words = value.split('-');
  return words[0].charAt(0).toUpperCase() + words[0].slice(1) + (words.length > 1 ? ' ' + words.slice(1).join(' ') : '');
}

export const label = (list: readonly { value: string; label: string }[], v: string | null | undefined) =>
  list.find((o) => o.value === v)?.label ?? v ?? '';

export const categoryIcon = (v: string) => live.find((c) => c.value === v)?.icon ?? 'ti-hanger';
