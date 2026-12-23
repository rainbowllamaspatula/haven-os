/** The app's first colours and fonts are the ones the theme engine falls back to. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COLOR_SLOTS, FONT_SLOTS, FONT_STACKS, WRITING } from '../../backend/src/look.ts';
import { readableInk } from '../../shared/readable.ts';

const css = readFileSync(new URL('../src/look.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const [dark, light] = css.split("[data-decor-mode='light']");
const tokens = (part: string) => new Map([...part.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

describe("the house's look", () => {
  it('every colour slot starts as the engine says, in the dark and in the light', () => {
    const d = tokens(dark), l = tokens(light);
    for (const s of COLOR_SLOTS) {
      assert.equal(d.get(s.key)?.toUpperCase(), s.neutral.dark.toUpperCase(), `${s.key}, dark`);
      assert.equal((l.get(s.key) ?? d.get(s.key))?.toUpperCase(), s.neutral.light.toUpperCase(), `${s.key}, light`);
    }
  });

  it("and so do the words on Lantern's own amber and ember", () => {
    for (const [mode, css] of [['dark', tokens(dark)], ['light', tokens(light)]] as const) {
      const c = Object.fromEntries(COLOR_SLOTS.map((s) => [s.key, s.neutral[mode]]));
      for (const w of WRITING) {
        const here = css.get(w.name)?.replace(/^var\(--([\w-]+)\)$/, (_, key: string) => c[key]);
        if (mode === 'dark' && w.name === 'on-bronze') continue; // by night the ember button uses --bronze-ink
        assert.equal(here?.toUpperCase(), readableInk(c[w.on], w.inks(c)).toUpperCase(), `${w.name}, ${mode}`);
      }
    }
  });

  it('and so does every font', () => {
    for (const f of FONT_SLOTS) assert.equal(tokens(dark).get(f.key), FONT_STACKS[f.neutral], f.key);
  });

  it('a font a theme can pick is in the app', () => {
    const fonts = readFileSync(new URL('../src/fonts.ts', import.meta.url), 'utf8');
    for (const key of Object.keys(FONT_STACKS).filter((k) => !k.startsWith('system-'))) assert.match(fonts, new RegExp(`@fontsource/${key}/`), key);
  });
});
