/**
 * The stale ribbon's one rule (Wave 3, audit improvement 2): when a room
 * should own up that what it shows is old.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { agoWords, isStale, staleAfter } from '../src/staleness.ts';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

describe('should the room say its data is old', () => {
  it('never before the first good read: nothing on screen to be stale', () => {
    assert.equal(isStale(null, false, NOW, MIN), false);
    assert.equal(isStale(null, true, NOW, MIN), false); // the room's own "didn't answer" line covers this
  });

  it('not while it is fresh and refreshing', () => {
    assert.equal(isStale(NOW - 20_000, false, NOW, MIN), false);
  });

  it('yes as soon as the refresh is failing, however recent the last good read', () => {
    assert.equal(isStale(NOW - 5_000, true, NOW, MIN), true);
  });

  it('yes once the last good read is too old, even if nothing reported a failure', () => {
    // The poll stopped, the tab slept, or she was in another room.
    assert.equal(isStale(NOW - 61_000, false, NOW, MIN), true);
    assert.equal(isStale(NOW - 60_000, false, NOW, MIN), false); // exactly on the line is not yet over it
  });
});

describe('how long ago, in the ribbon', () => {
  it('says it the way the rooms already did', () => {
    assert.equal(agoWords(NOW - 10_000, NOW), 'just now');
    assert.equal(agoWords(NOW - 4 * MIN, NOW), '4m ago');
    assert.equal(agoWords(NOW - 2 * 60 * MIN, NOW), '2h ago');
  });

  it('goes to days instead of "71h ago", and never says a time in the future', () => {
    assert.equal(agoWords(NOW - 71 * 60 * MIN, NOW), '3d ago');
    assert.equal(agoWords(NOW + 5_000, NOW), 'just now'); // a clock that jumped
  });
});

describe('how old is too old for a room', () => {
  it('two and a half refreshes, so one late refresh does not flicker the ribbon', () => {
    assert.equal(staleAfter(60_000), 150_000);
    assert.equal(staleAfter(120_000), 300_000);
  });

  it('never less than a minute, for rooms that refresh fast', () => {
    assert.equal(staleAfter(10_000), 60_000);
  });
});
