/**
 * The Fuse Box's draft rule (Wave 2, audit 3.7): a reload never replaces
 * something she has typed and not saved.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formHeld, isUnsaved, onArrival, sameValue } from '../src/fuseboxDraft.ts';

describe('a fresh copy arriving from the server', () => {
  it('the first copy always goes in: nothing of hers is there yet', () => {
    assert.equal(onArrival('', undefined, 'You are Robin.'), 'You are Robin.');
    assert.equal(onArrival(null, undefined, { goodnight: 'Lamp' }).goodnight, 'Lamp');
  });

  it('an untouched editor takes the fresh copy (someone else changed it, or a restore)', () => {
    assert.equal(onArrival('You are Robin.', 'You are Robin.', 'You are Robin, v2.'), 'You are Robin, v2.');
  });

  it('the lock fires mid-sentence: unlocking reloads, and her draft stays', () => {
    const saved = 'You are Robin.';
    const draft = 'You are Robin. And you never give time estim';
    assert.equal(onArrival(draft, saved, saved), draft);
  });

  it('her draft stays even when the server copy has moved on underneath it', () => {
    const draft = 'You are Robin. My half-written line';
    assert.equal(onArrival(draft, 'You are Robin.', 'You are Robin, restored from Tuesday.'), draft);
  });

  it('works the same for structured editors, and never hands back a mix of the two', () => {
    const saved = { house_name: 'Rowan House', timezone: 'Europe/London' };
    const draft = { house_name: 'Rowan House East', timezone: 'Europe/London' };
    const fresh = { house_name: 'Rowan House', timezone: 'Europe/London' };
    assert.equal(onArrival(draft, saved, fresh), draft);
    assert.equal(onArrival({ ...saved }, saved, fresh), fresh);
  });
});

describe('unsaved changes', () => {
  it('nothing loaded yet is not unsaved', () => {
    assert.equal(isUnsaved('', undefined), false);
    assert.equal(isUnsaved(null, undefined), false);
  });

  it('any difference from the saved copy is unsaved; typing it back is not', () => {
    assert.equal(isUnsaved('You are Robin. ', 'You are Robin.'), true);
    assert.equal(isUnsaved('You are Robin.', 'You are Robin.'), false);
    assert.equal(isUnsaved(['a', 'b'], ['b', 'a']), true); // order is part of a list
    assert.equal(isUnsaved(['a', 'b'], ['a', 'b']), false);
  });

  it('after a save, the saved words are the new baseline', () => {
    const typed = 'You are Robin. Warm, with teeth.';
    assert.equal(isUnsaved(typed, 'You are Robin.'), true);
    const savedNow = typed; // what the save sent
    assert.equal(isUnsaved(typed, savedNow), false);
  });

  it('compares plain data by what it says, not by which object it is', () => {
    assert.equal(sameValue({ a: 1, b: [2, 3] }, { a: 1, b: [2, 3] }), true);
    assert.equal(sameValue({ a: 1 }, { a: 2 }), false);
    assert.equal(sameValue(null, null), true);
  });
});

describe('a half-written memory', () => {
  const opened = { id: null, title: '', content: '', core: false };

  it('is held once she has changed anything', () => {
    assert.equal(formHeld({ ...opened, content: 'She loves' }, opened), true);
    assert.equal(formHeld({ ...opened, core: true }, opened), true);
  });

  it('is not held if she only looked, or put it back as it was', () => {
    assert.equal(formHeld(opened, opened), false);
    assert.equal(formHeld({ ...opened }, opened), false);
  });

  it('a form she has closed or saved holds nothing', () => {
    assert.equal(formHeld(null, opened), false);
    assert.equal(formHeld(null, null), false);
  });
});
