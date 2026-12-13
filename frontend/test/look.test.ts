/** The app's first colours and fonts are the ones the theme engine falls back to. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COLOR_SLOTS, FONT_SLOTS, FONT_STACKS } from '../../backend/src/look.ts';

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

  it('and so does every font', () => {
    for (const f of FONT_SLOTS) assert.equal(tokens(dark).get(f.key), FONT_STACKS[f.neutral], f.key);
  });

  it('a font a theme can pick is in the app', () => {
    const fonts = readFileSync(new URL('../src/fonts.ts', import.meta.url), 'utf8');
    for (const key of Object.keys(FONT_STACKS).filter((k) => !k.startsWith('system-'))) assert.match(fonts, new RegExp(`@fontsource/${key}/`), key);
  });
});
