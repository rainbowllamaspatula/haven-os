/** The Syncs line at the foot of the drawer (Wave 5): which sync, since when, and why. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { syncLine } from '../src/syncLine.ts';

const NOW = Date.parse('2026-12-12T02:00:00Z');
const ok = (worker: string) => ({ worker, ok: true, error: null, last_ok_at: '2026-12-12T01:59:00Z' });

describe('the Syncs line', () => {
  it('is one quiet line when everything is fine', () => {
    assert.deepEqual(syncLine([ok('calendar-sync'), ok('postbox-sync')], NOW), { bad: false, lines: ['Syncs healthy'] });
  });

  it('says which one, since when, and why', () => {
    const postbox = { worker: 'postbox-sync', ok: false, error: "Couldn't sort any of 3 new emails: Anthropic 529", last_ok_at: '2026-12-12T01:45:00Z' };
    assert.deepEqual(syncLine([ok('calendar-sync'), postbox], NOW), {
      bad: true,
      lines: ["Postbox sync failing (last ok 15m ago): Couldn't sort any of 3 new emails: Anthropic 529."],
    });
  });

  it('gives each failing sync its own line', () => {
    const down = (worker: string) => ({ worker, ok: false, error: 'no answer', last_ok_at: null });
    assert.deepEqual(syncLine([down('media-sync'), down('calendar-sync')], NOW).lines, ['Media sync failing: no answer.', 'Calendar sync failing: no answer.']);
  });

  it('puts a refused key in words, and manages without a reason', () => {
    assert.equal(syncLine([{ worker: 'postbox-sync', ok: false, error: '[auth] Fastmail session 401', last_ok_at: null }], NOW).lines[0], 'Postbox sync failing: Its key was refused. Fastmail session 401.');
    assert.equal(syncLine([{ worker: 'postbox-sync', ok: false, error: null, last_ok_at: null }], NOW).lines[0], 'Postbox sync failing');
  });

  it('keeps what a service said and drops the JSON around it', () => {
    const why = (error: string) => syncLine([{ worker: 'postbox-sync', ok: false, error, last_ok_at: null }], NOW).lines[0];
    assert.equal(why('Anthropic 401: {"type":"error","error":{"message":"invalid x-api-key"}}. Couldn\'t file'), 'Postbox sync failing: Anthropic 401: invalid x-api-key.');
    assert.equal(why('Fastmail API 503: {"status":503'), 'Postbox sync failing: Fastmail API 503.');
  });

  it("when the calendar's guard is holding, says so in full and doesn't call it failing", () => {
    const words = "15 of 20 lessons have gone missing, and were kept in case that's a mistake. If nothing changes, they'll be removed on Sunday 13 December at 8:15 am.";
    const held = { worker: 'calendar-sync', ok: false, error: `[holding] ${words} ${words}`, last_ok_at: '2026-12-12T01:45:00Z' };
    assert.deepEqual(syncLine([held, ok('postbox-sync')], NOW), { bad: true, lines: [`Calendar: ${words} ${words}`] });
  });

  it('when it has let go, says what went, and stays healthy', () => {
    const told = { ...ok('calendar-sync'), error: 'Removed 15 lessons that had been missing for 24 hours.' };
    assert.deepEqual(syncLine([told], NOW), { bad: false, lines: ['Syncs healthy', 'Calendar: Removed 15 lessons that had been missing for 24 hours.'] });
    const down = { worker: 'media-sync', ok: false, error: 'no answer', last_ok_at: null };
    assert.deepEqual(syncLine([told, down], NOW).lines, ['Media sync failing: no answer.', 'Calendar: Removed 15 lessons that had been missing for 24 hours.']);
  });

  it("doesn't pour a page of error into the drawer", () => {
    const [line] = syncLine([{ worker: 'media-sync', ok: false, error: `plex\n  said: ${'x'.repeat(500)}`, last_ok_at: null }], NOW).lines;
    assert.ok(line.length < 200 && line.endsWith('…'), line);
    assert.ok(line.startsWith('Media sync failing: plex said: xxx'));
  });
});
