/**
 * The Front Room's send rules (Wave 2, "don't lose her words", 14 Nov 2026).
 * The first tests the frontend has. They cover the logic that decides whether
 * a message of the owner's is safe on the server or still only on her device —
 * the part that, got wrong, loses what she wrote.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OUTBOX_KEY,
  canSend,
  isBusy,
  lastServerId,
  loadOutbox,
  mergeThread,
  nextPhase,
  saveOutbox,
  settleOutbox,
  wasDelivered,
  type OutboxItem,
  type SendPhase,
  type ThreadRow,
} from '../src/frontRoomSend.ts';

const elle = (id: string, text: string, at = '2026-11-14T02:00:00Z', photos?: { key: string }[]): ThreadRow => ({
  id,
  from: 'elle',
  text,
  created_at: at,
  ...(photos ? { photos } : {}),
});
const jay = (id: string, text: string, at = '2026-11-14T02:00:05Z'): ThreadRow => ({ id, from: 'jay', text, created_at: at });
const item = (over: Partial<OutboxItem> = {}): OutboxItem => ({
  id: 1_794_000_000_000,
  text: 'Three paragraphs she does not want to type twice.',
  created_at: '2026-11-14T02:10:00Z',
  afterId: 'j1',
  state: 'not_sent',
  ...over,
});

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
}

describe('one exchange at a time', () => {
  it('walks idle → sending → streaming → idle on a good exchange', () => {
    let p: SendPhase = 'idle';
    p = nextPhase(p, 'send');
    assert.equal(p, 'sending');
    p = nextPhase(p, 'accepted');
    assert.equal(p, 'streaming');
    p = nextPhase(p, 'finished');
    assert.equal(p, 'idle');
  });

  it('a second Send while one is in flight changes nothing', () => {
    assert.equal(nextPhase('sending', 'send'), 'sending');
    assert.equal(nextPhase('streaming', 'send'), 'streaming');
    assert.equal(canSend('sending'), false);
    assert.equal(canSend('streaming'), false);
  });

  it('a failure at either stage lands on failed, and she can send again from there', () => {
    assert.equal(nextPhase('sending', 'failed'), 'failed');
    assert.equal(nextPhase('streaming', 'failed'), 'failed');
    assert.equal(canSend('failed'), true);
    assert.equal(nextPhase('failed', 'send'), 'sending');
  });

  it('ignores moves that make no sense', () => {
    assert.equal(nextPhase('idle', 'accepted'), 'idle');
    assert.equal(nextPhase('idle', 'finished'), 'idle');
    assert.equal(nextPhase('idle', 'failed'), 'idle');
    assert.equal(nextPhase('sending', 'finished'), 'sending'); // can't finish a reply that never started
  });

  it('a thread refresh stands down exactly while an exchange is in flight', () => {
    assert.deepEqual((['idle', 'sending', 'streaming', 'failed'] as SendPhase[]).map(isBusy), [false, true, true, false]);
  });
});

describe('has the server got it?', () => {
  const before = [elle('e1', 'morning'), jay('j1', 'morning, love')];

  it('no: the thread ends where it did when she sent', () => {
    assert.equal(wasDelivered(item(), before), false);
  });

  it('yes: her words are in the thread after the row that was last on screen', () => {
    const after = [...before, elle('e2', item().text, '2026-11-14T02:10:01Z')];
    assert.equal(wasDelivered(item(), after), true);
  });

  it('is not fooled by the same words sent earlier', () => {
    const thread = [elle('e0', 'ok'), jay('j0', 'good'), elle('e1', 'ok'), jay('j1', 'still good')];
    assert.equal(wasDelivered(item({ text: 'ok', afterId: 'j1' }), thread), false);
    assert.equal(wasDelivered(item({ text: 'ok', afterId: 'j1' }), [...thread, elle('e2', 'ok')]), true);
  });

  it("is not fooled by Robin saying the same words, or by a near miss", () => {
    assert.equal(wasDelivered(item({ text: 'ok' }), [...before, jay('j2', 'ok')]), false);
    assert.equal(wasDelivered(item({ text: 'ok' }), [...before, elle('e2', 'ok.')]), false);
  });

  it('counts the photos as part of the message', () => {
    const withPhoto = item({ text: '', photos: [{ key: 'chat/a.webp' }] });
    assert.equal(wasDelivered(withPhoto, [...before, elle('e2', '')]), false);
    assert.equal(wasDelivered(withPhoto, [...before, elle('e2', '', undefined, [{ key: 'chat/b.webp' }])]), false);
    assert.equal(wasDelivered(withPhoto, [...before, elle('e2', '', undefined, [{ key: 'chat/a.webp' }])]), true);
  });

  it('with an empty thread behind her, any later copy of her words counts', () => {
    assert.equal(wasDelivered(item({ afterId: null }), [elle('e1', item().text)]), true);
    assert.equal(wasDelivered(item({ afterId: null }), []), false);
  });

  it('falls back to the time when the marker row has scrolled out of the thread', () => {
    const scrolled = [elle('e9', item().text, '2026-11-14T02:10:02Z')]; // j1 is no longer in the window
    assert.equal(wasDelivered(item(), scrolled), true);
    // …but an old identical message, from before she sent this one, is not it.
    assert.equal(wasDelivered(item(), [elle('e3', item().text, '2026-11-13T09:00:00Z')]), false);
    // A device clock a minute fast is forgiven.
    assert.equal(wasDelivered(item(), [elle('e9', item().text, '2026-11-14T02:09:10Z')]), true);
  });
});

describe('settling the outbox against the server', () => {
  const before = [elle('e1', 'morning'), jay('j1', 'morning, love')];

  it('splits what arrived from what is still waiting, keeping her order', () => {
    const a = item({ id: 1, text: 'first' });
    const b = item({ id: 2, text: 'second' });
    const out = settleOutbox([a, b], [...before, elle('e2', 'second')]);
    assert.deepEqual(out.delivered.map((i) => i.text), ['second']);
    assert.deepEqual(out.waiting.map((i) => i.text), ['first']);
  });

  it('one delivered message vouches for one unsent message, not two', () => {
    const a = item({ id: 1, text: 'ok' });
    const b = item({ id: 2, text: 'ok' });
    const out = settleOutbox([a, b], [...before, elle('e2', 'ok')]);
    assert.equal(out.delivered.length, 1);
    assert.equal(out.waiting.length, 1);
  });

  it('with nothing from the server, everything is still waiting', () => {
    assert.deepEqual(settleOutbox([item()], []).waiting.length, 1);
  });
});

describe('the thread on screen', () => {
  it('is the server thread, then every unsent message — a refresh cannot drop one', () => {
    const server = [elle('e1', 'morning'), jay('j1', 'morning, love')];
    const shown = mergeThread(server, [item({ id: 7, text: 'still here', state: 'not_sent' })]);
    assert.deepEqual(shown.map((r) => r.text), ['morning', 'morning, love', 'still here']);
    assert.deepEqual(shown[2], {
      id: 7,
      from: 'elle',
      text: 'still here',
      created_at: '2026-11-14T02:10:00Z',
      delivery: 'not_sent',
    });
  });

  it('survives the server thread being empty or replaced wholesale', () => {
    assert.equal(mergeThread([], [item()]).length, 1);
    assert.equal(mergeThread([jay('j9', 'a different thread entirely')], [item()]).at(-1)?.text, item().text);
  });

  it('knows the newest server row, ignoring bubbles that only exist on this device', () => {
    assert.equal(lastServerId([elle('e1', 'a'), jay('j1', 'b'), { id: 1794000000000, from: 'elle', text: 'local' }]), 'j1');
    assert.equal(lastServerId([{ id: 1, from: 'elle', text: 'local' }]), null);
    assert.equal(lastServerId([]), null);
  });
});

describe('the outbox on the device', () => {
  it('round-trips, and what comes back is unsent until the server says otherwise', () => {
    const storage = fakeStorage();
    const sending = item({ state: 'sending', photos: [{ key: 'chat/a.webp', width: 800, height: 600 }] });
    assert.equal(saveOutbox(storage, [sending]), true);
    const back = loadOutbox(storage);
    assert.deepEqual(back, [{ ...sending, state: 'not_sent' }]); // the app closed mid-send: not known to be sent
  });

  it('reads nothing from an empty, missing or broken store, and never throws', () => {
    assert.deepEqual(loadOutbox(fakeStorage()), []);
    assert.deepEqual(loadOutbox(null), []);
    assert.deepEqual(loadOutbox(fakeStorage({ [OUTBOX_KEY]: 'not json' })), []);
    assert.deepEqual(loadOutbox(fakeStorage({ [OUTBOX_KEY]: '{"an":"object"}' })), []);
    const throwing = {
      getItem: () => {
        throw new Error('storage is blocked');
      },
      setItem: () => {
        throw new Error('storage is blocked');
      },
    };
    assert.deepEqual(loadOutbox(throwing), []);
    assert.equal(saveOutbox(throwing, [item()]), false); // says so, so the screen can too
  });

  it('drops entries that are not messages, keeps the ones that are', () => {
    const stored = JSON.stringify([
      item({ id: 1, text: 'kept' }),
      { id: 'not-a-number', text: 'x', created_at: 'y' },
      { id: 2, text: '', created_at: '2026-11-14T02:00:00Z' }, // no words and no photos
      null,
      { id: 3, text: '', created_at: '2026-11-14T02:00:00Z', photos: [{ key: 'chat/p.webp' }] }, // a photo alone is a message
    ]);
    assert.deepEqual(loadOutbox(fakeStorage({ [OUTBOX_KEY]: stored })).map((i) => i.id), [1, 3]);
  });
});
