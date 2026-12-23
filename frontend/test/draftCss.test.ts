/** A theme looks the same in Preview draft as it does once it's saved, by day and by night. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { COLOR_SLOTS, FONT_SLOTS, FONT_STACKS, WRITING } from '../../backend/src/look.ts';
import { readableInk } from '../../shared/readable.ts';
import { draftCss } from '../src/draftCss.ts';

const registry = { colors: COLOR_SLOTS, fonts: FONT_SLOTS, font_options: Object.entries(FONT_STACKS).map(([key, stack]) => ({ key, stack })) };
// Its own copy is read as text: that file brings the house's styles with it, which only the app can load.
const here = (await import('node:fs')).readFileSync(new URL('../src/this-house.ts', import.meta.url), 'utf8');
const writing = [...(/THEME_WRITING[^=]*= \[([\s\S]*?)\];?\n/.exec(here)?.[1] ?? '').matchAll(/\['([\w-]+)', '([\w-]+)', '([\w-]+)'\]/g)].map((m) => [m[1], m[2], m[3]] as const);

const block = (css: string, light: boolean) => new Map([...css.split('[data-decor-mode="light"]')[light ? 1 : 0].matchAll(/--([\w-]+): ([^;]+);/g)].map((m) => [m[1], m[2]]));
const deepGreen = { colors: { bg: { dark: '#101714', light: '#F6F4EC' }, teal: { dark: '#2F6B4F', light: '#A8D8C0' } }, fonts: { disp: 'system-mono' } };
// Neither its own ink nor white can be read on this grey, so the last ink to try is the one that's worn.
const midGrey = { colors: { tx: { dark: '#EEEEEE', light: '#1A1A1A' }, pure: { dark: '#FFFFFF', light: '#FFFFFF' }, ...Object.fromEntries(['teal', 'teal-ink', 'bronze', 'bronze-ink'].map((k) => [k, { dark: '#808080', light: '#808080' }])) }, fonts: {} };

describe('a draft, previewed', () => {
  it('knows every word the house colours for itself', () => {
    assert.deepEqual(writing.map(([name, on]) => [name, on]), WRITING.map((w) => [w.name, w.on]));
  });

  for (const draft of [{ colors: {}, fonts: {} }, deepGreen, midGrey]) {
    it(`wears its own light set by day (${Object.keys(draft.colors).length} colours changed)`, () => {
      const css = draftCss(registry, draft, writing);
      for (const mode of ['dark', 'light'] as const) {
        const worn = block(css, mode === 'light');
        const c = Object.fromEntries(COLOR_SLOTS.map((s) => [s.key, ((draft.colors as Record<string, typeof s.neutral>)[s.key] ?? s.neutral)[mode]]));
        for (const s of COLOR_SLOTS) assert.equal(worn.get(s.key), c[s.key], `${s.key}, ${mode}`);
        for (const w of WRITING) assert.equal(worn.get(w.name), readableInk(c[w.on], w.inks(c)), `${w.name}, ${mode}`);
      }
      const fonts = draft.fonts as Record<string, string>;
      for (const f of FONT_SLOTS) assert.equal(block(css, false).get(f.key), FONT_STACKS[fonts[f.key] ?? f.neutral], f.key);
    });
  }
});
