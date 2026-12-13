/**
 * The shared slider rules: the Hearth's dimmers and volumes. A fake house that answers when the test
 * says so, so the order of things can be pinned down exactly.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeSliders, type SliderView } from '../src/sliderCommit.ts';

/** A promise the test resolves or rejects by hand. */
function gate() {
  let open!: () => void;
  let fail!: (e: Error) => void;
  const done = new Promise<void>((res, rej) => {
    open = res;
    fail = rej;
  });
  return { done, open, fail };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

function house() {
  const sent: number[] = [];
  const sends: ReturnType<typeof gate>[] = [];
  const settles: ReturnType<typeof gate>[] = [];
  let view: SliderView = { drafts: {}, sending: {}, failed: {} };
  const sliders = makeSliders({
    send: (_key, value) => {
      sent.push(value);
      const g = gate();
      sends.push(g);
      return g.done;
    },
    settle: () => {
      const g = gate();
      settles.push(g);
      return g.done;
    },
    show: (v) => {
      view = v;
    },
  });
  return { sliders, sent, sends, settles, view: () => view };
}

describe('one change', () => {
  it('shows her value from the first touch until the house has been read again', async () => {
    const h = house();
    h.sliders.drag('lamp', 40);
    assert.equal(h.view().drafts.lamp, 40); // dragging: shown, nothing sent
    assert.deepEqual(h.sent, []);

    const done = h.sliders.commit('lamp', 55);
    await tick();
    assert.deepEqual(h.sent, [55]);
    assert.equal(h.view().sending.lamp, true);

    h.sends[0].open(); // the house took it…
    await tick();
    assert.equal(h.view().drafts.lamp, 55); // …but has not been read again: still her value, no jump back

    h.settles[0].open(); // read again
    await done;
    assert.equal(h.view().drafts.lamp, undefined); // now the slider follows the house
    assert.equal(h.view().sending.lamp, undefined);
  });
});

describe('a second change before the first has settled', () => {
  it('is not dropped: it goes as soon as the first has gone, and her value never snaps back', async () => {
    const h = house();
    void h.sliders.commit('lamp', 30);
    await tick();
    void h.sliders.commit('lamp', 80); // while 30 is on its way
    await tick();
    assert.deepEqual(h.sent, [30]); // not yet
    assert.equal(h.view().drafts.lamp, 80); // the slider shows where she left it

    h.sends[0].open();
    await tick();
    assert.deepEqual(h.sent, [30, 80]); // sent, not dropped
    assert.equal(h.view().drafts.lamp, 80);

    h.sends[1].open();
    await tick();
    h.settles[0].open();
    await tick();
    assert.equal(h.view().drafts.lamp, undefined);
  });

  it('latest wins: of several piled up, only the newest is sent', async () => {
    const h = house();
    void h.sliders.commit('vol', 10);
    await tick();
    void h.sliders.commit('vol', 20);
    void h.sliders.commit('vol', 35);
    void h.sliders.commit('vol', 50);
    h.sends[0].open();
    await tick();
    assert.deepEqual(h.sent, [10, 50]);
  });

  it('a change made while the house is settling goes too', async () => {
    const h = house();
    void h.sliders.commit('lamp', 30);
    await tick();
    h.sends[0].open();
    await tick();
    void h.sliders.commit('lamp', 60); // the request is back, the re-read is not
    await tick();
    assert.equal(h.view().drafts.lamp, 60);
    h.settles[0].open();
    await tick();
    assert.deepEqual(h.sent, [30, 60]);
    assert.equal(h.view().drafts.lamp, 60); // still held: 60 has not settled yet
    h.sends[1].open();
    await tick();
    h.settles[1].open();
    await tick();
    assert.equal(h.view().drafts.lamp, undefined);
  });
});

describe('when it goes wrong, or she keeps going', () => {
  it('a failed send lets go of her value and flags the slider', async () => {
    const h = house();
    const done = h.sliders.commit('lamp', 70);
    await tick();
    h.sends[0].fail(new Error('Home Assistant said no'));
    await tick();
    h.settles[0].open();
    await done;
    assert.equal(h.view().drafts.lamp, undefined); // shows what the house really has
    assert.equal(h.view().failed.lamp, true);
    h.sliders.clearFailed('lamp');
    assert.equal(h.view().failed.lamp, undefined);
  });

  it('nothing queued goes out on the back of a failure', async () => {
    const h = house();
    void h.sliders.commit('lamp', 70);
    await tick();
    void h.sliders.commit('lamp', 90);
    h.sends[0].fail(new Error('unreachable'));
    await tick();
    h.settles[0].open();
    await tick();
    assert.deepEqual(h.sent, [70]);
  });

  it('a drag in progress when a send settles is kept', async () => {
    const h = house();
    void h.sliders.commit('lamp', 30);
    await tick();
    h.sends[0].open();
    await tick();
    h.sliders.drag('lamp', 45); // finger back on the slider, not let go yet
    h.settles[0].open();
    await tick();
    assert.equal(h.view().drafts.lamp, 45);
  });

  it('a failed re-read does not strand the slider as "sending"', async () => {
    const h = house();
    const done = h.sliders.commit('lamp', 30);
    await tick();
    h.sends[0].open();
    await tick();
    h.settles[0].fail(new Error('could not read the house'));
    await done;
    assert.equal(h.view().sending.lamp, undefined);
  });

  it('sliders do not interfere with each other', async () => {
    const h = house();
    void h.sliders.commit('lamp', 30);
    void h.sliders.commit('desk', 90);
    await tick();
    assert.deepEqual(h.sent, [30, 90]); // desk was not held up behind lamp
    assert.equal(h.view().drafts.lamp, 30);
    assert.equal(h.view().drafts.desk, 90);
  });
});
