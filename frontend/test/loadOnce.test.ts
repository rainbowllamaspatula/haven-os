import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { onDemand } from '../src/loadOnce.ts';

// A room's code, fetched when it's first opened (Wave 6, item 5).

describe('onDemand', () => {
  it('fetches nothing until it is asked', () => {
    let fetched = 0;
    const l = onDemand(async () => ++fetched);
    assert.equal(l.ready(), null);
    assert.equal(fetched, 0);
  });

  it('fetches once, however often it is asked, and has it ready from then on', async () => {
    let fetched = 0;
    const l = onDemand(async () => {
      fetched++;
      return 'the Kitchen';
    });
    assert.deepEqual(await Promise.all([l.load(), l.load()]), ['the Kitchen', 'the Kitchen']);
    assert.equal(await l.load(), 'the Kitchen');
    assert.equal(l.ready(), 'the Kitchen');
    assert.equal(fetched, 1);
  });

  it('forgets a failure, so trying again really tries again', async () => {
    let signal = false;
    const l = onDemand(async () => {
      if (!signal) throw new Error('no signal');
      return 'the Kitchen';
    });
    await assert.rejects(l.load(), /no signal/);
    assert.equal(l.ready(), null);
    await assert.rejects(l.load(), /no signal/);
    signal = true;
    assert.equal(await l.load(), 'the Kitchen');
    assert.equal(l.ready(), 'the Kitchen');
  });
});
