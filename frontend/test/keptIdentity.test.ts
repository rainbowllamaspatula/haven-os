// Where this device thinks the house is, before and after it answers
// (shared/place.ts does the sums).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { houseMoney, place, stamp } from '../../shared/place';

const NAMES = { house_name: 'Rowan House', companion_name: 'Robin', user_name: 'Alex', companion_role: 'companion' };
const HERE = { timezone: 'Europe/London', locale: 'en-GB', currency: 'GBP' };

let visits = 0;
/** Open the app on a device that kept this last time (or nothing). */
async function open(kept: object | null) {
  const store = new Map(kept ? [['vale-identity', JSON.stringify(kept)]] : []);
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
  const identity = (await import(`../src/keptIdentity?visit=${++visits}`)) as typeof import('../src/keptIdentity');
  return { identity, store };
}

describe('where this device thinks the house is', () => {
  it('a copy kept from before the update still knows its dates and its money', async () => {
    const { identity } = await open({ ...NAMES, timezone: 'Europe/London' });
    assert.deepEqual(place(), HERE);
    assert.deepEqual(identity.storedIdentity(), { ...NAMES, ...HERE });
    assert.equal(stamp('2026-12-13', '12:00'), '2026-12-13T12:00:00+00:00');
    assert.equal(houseMoney(1200, { minimumFractionDigits: 0 }), '£1,200');
  });

  it("a first visit goes by the device's own clock until the house answers, then keeps the answer", async () => {
    const { identity, store } = await open(null);
    assert.equal(place().timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.equal(identity.storedIdentity(), identity.NEUTRAL_IDENTITY);

    const tokyo = { ...NAMES, timezone: 'Asia/Tokyo', locale: 'en-GB', currency: 'JPY' };
    identity.keepIdentity(tokyo);
    assert.equal(place().timezone, 'Asia/Tokyo');
    assert.deepEqual(JSON.parse(store.get('vale-identity')!), tokyo);
  });

  it('a spoiled copy is as good as none', async () => {
    const { identity } = await open({ timezone: 'Europe/London' });
    assert.equal(identity.storedIdentity(), identity.NEUTRAL_IDENTITY);
  });
});
