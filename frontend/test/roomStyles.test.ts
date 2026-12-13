import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A room's styles come with the app, in one fixed order (src/roomStyles.ts),
// though its code arrives when it's opened. A sheet imported only by its own
// room would load when that room is opened, so which of two sheets wins would
// depend on where she'd been.

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** Every stylesheet a file imports, as a path from src/. */
const sheetsIn = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/^import '(\.[^']+\.css)'/gm)].map((m) => path.relative(SRC, path.resolve(path.dirname(file), m[1])).replaceAll('\\', '/'));

describe("the rooms' stylesheets", () => {
  it('each one is in the fixed order', () => {
    const fixed = new Set(sheetsIn(path.join(SRC, 'roomStyles.ts')));
    const withTheApp = new Set([...sheetsIn(path.join(SRC, 'main.tsx')), ...sheetsIn(path.join(SRC, 'this-house.ts'))]);
    const missing = files(SRC)
      .filter((f) => /\.tsx?$/.test(f) && !/(main\.tsx|this-house\.ts|roomStyles\.ts)$/.test(f))
      .flatMap((f) => sheetsIn(f).filter((s) => !fixed.has(s) && !withTheApp.has(s)).map((s) => `${path.relative(SRC, f)} imports ${s}`));
    assert.deepEqual(missing, [], 'add these to src/roomStyles.ts, at the end');
  });
});
