/**
 * A theme that isn't saved yet, as the styles the house would wear: its dark set and its light one, the way the
 * Worker writes a saved theme (backend/src/decor.ts decorCss; test/draftCss.test.ts holds the two together).
 */
import { readableInk } from '../../shared/readable.ts';

type Pair = { dark: string; light: string };
type Draft = { colors: Record<string, Pair>; fonts: Record<string, string> };
type Registry = {
  colors: Array<{ key: string; neutral: Pair }>;
  fonts: Array<{ key: string; neutral: string }>;
  font_options: Array<{ key: string; stack: string }>;
};

/** Halfway to black, the last ink to try (look.ts has the same one). */
const deep = (hex: string) =>
  `#${[1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) >> 1).toString(16).padStart(2, '0')).join('')}`.toUpperCase();

/** `writing`: the words a house colours for itself (this-house.ts), as [name, what they're written on, the ink to try first]. */
export function draftCss(registry: Registry, draft: Draft, writing: ReadonlyArray<readonly [string, string, string]>): string {
  const set = (mode: 'dark' | 'light') => {
    const c = Object.fromEntries(registry.colors.map((s) => [s.key, (draft.colors[s.key] ?? s.neutral)[mode]]));
    return [
      ...registry.colors.map((s) => `--${s.key}: ${c[s.key]};`),
      ...writing.map(([name, on, ink]) => `--${name}: ${readableInk(c[on], [c[ink], c.pure, deep(c.tx)])};`),
    ].join(' ');
  };
  const stacks = Object.fromEntries(registry.font_options.map((f) => [f.key, f.stack]));
  const type = registry.fonts.map((f) => `--${f.key}: ${stacks[draft.fonts[f.key] ?? f.neutral]};`).join(' ');
  return `:root { ${set('dark')} ${type} }\n[data-decor-mode="light"] { ${set('light')} }`;
}
