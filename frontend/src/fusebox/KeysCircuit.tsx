/**
 * The Keys circuit: what's set, whether it passed its test, and changing one. Values go in,
 * never come out.
 */
import { useState, useCallback, type ReactNode } from 'react';
import { useRun, useOnLeave, agoLabel } from '../hooks';
import { fbFetch, type CircuitProps } from './shared';


// One managed key's status row, as /api/fusebox/keys reports it. Metadata
// only — a value can never appear here because no value can ever come back.
// `tested` is the recorded verdict of the last real API test (F7/F8): "set"
// alone only means a secret exists, which on a button-deployed install is
// true of every key before any of them holds a real value.
type KeyRow = {
  name: string;
  secret_name: string;
  consumer: string;
  testable: boolean;
  set: boolean;
  modified: string | null;
  tested: { ok: boolean; tested_at: string; detail?: string } | null;
};
/**
 * What a house adds to it (circuits.tsx). `connections`: what a room connects some other way than
 * with a key. `first`: something above the list, given the way to read it again. `elsewhere`:
 * keys that are asked for up there, so the list leaves them out.
 */
export function KeysCircuit({
  open,
  ready,
  onBack,
  connections,
  first,
  elsewhere,
}: CircuitProps & { connections?: ReactNode; first?: (reload: () => void) => ReactNode; elsewhere?: readonly string[] }) {

  // ── Keys circuit state ────────────────────────────────────────────────────
  const [keys, setKeys] = useState<KeyRow[] | null>(null);
  const [keysErr, setKeysErr] = useState('');
  // Which key's rotate input is open, and its draft value.
  const [rotating, setRotating] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [keyBusy, setKeyBusy] = useState<string | null>(null);
  // Per-key result line: save confirmations and test verdicts, honest either way.
  const [keyNotes, setKeyNotes] = useState<Record<string, { ok: boolean; text: string }>>({});

  const note = (name: string, ok: boolean, text: string) =>
    setKeyNotes((prev) => ({ ...prev, [name]: { ok, text } }));

  const loadKeys = useCallback(async () => {
    setKeysErr('');
    try {
      const res = await fbFetch('/fusebox/keys');
      const data = await res.json();
      if (data.ok) setKeys(data.keys);
      else setKeysErr(data.error ?? 'The keys circuit is not answering.');
    } catch {
      setKeysErr('The keys circuit is not answering.');
    }
  }, []);

  // Entering the keys view fetches fresh status; leaving clears transient UI.
  useRun(loadKeys, open && ready ? 'open' : null);
  useOnLeave(open, () => {
    setRotating(null);
    setDraft('');
    setKeyNotes({});
  });

  const saveDraft = useCallback(
    async (name: string) => {
      if (!draft.trim() || keyBusy) return;
      setKeyBusy(name);
      try {
        const res = await fbFetch(`/fusebox/keys/${name}/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ value: draft }),
        });
        const data = await res.json();
        if (data.ok) {
          // The save now carries its own live-test verdict (F7/F8) — show it
          // honestly: a stored-but-failing key must never read as a win.
          const saved = data.created ? 'Created in the store' : 'Rotated in the store';
          if (data.test?.ok) note(name, true, `${saved} — verified: ${data.test.detail}`);
          else if (data.test) note(name, false, `${saved}, but the test failed: ${data.test.detail}`);
          else note(name, true, `${saved}.`);
          setRotating(null);
          setDraft('');
          loadKeys();
        } else {
          note(name, false, data.error ?? 'Save failed.');
        }
      } catch {
        note(name, false, 'Save failed — the store is not answering.');
      } finally {
        setKeyBusy(null);
      }
    },
    [draft, keyBusy, loadKeys],
  );

  const runTest = useCallback(
    async (name: string) => {
      if (keyBusy) return;
      setKeyBusy(name);
      note(name, true, 'Testing…');
      try {
        const res = await fbFetch(`/fusebox/keys/${name}/test`, { method: 'POST' });
        const data = await res.json();
        note(name, !!data.ok, data.detail ?? 'No verdict.');
        // The verdict is recorded server-side as the key's health flag —
        // refresh so the row's verified state matches what readiness now sees.
        loadKeys();
      } catch {
        note(name, false, 'Test failed — the panel is not answering.');
      } finally {
        setKeyBusy(null);
      }
    },
    [keyBusy, loadKeys],
  );

  if (!open) return null;
  return (
    <div className="fusebox__keys">
      <button className="fusebox__back" onClick={onBack}>
        <i className="ti ti-arrow-left" aria-hidden="true" /> board
      </button>

      {keysErr && <div className="fusebox__keyserr">{keysErr}</div>}
      {!keys && !keysErr && <div className="fusebox__checking">Reading the registry…</div>}
      {first?.(loadKeys)}

      {keys?.filter((k) => !elsewhere?.includes(k.name)).map((k) => (
        <div key={k.name} className="fusebox__keyrow">
          <div className="fusebox__keymain">
            <span
              className={`fusebox__keydot ${
                k.tested?.ok
                  ? 'fusebox__keydot--set'
                  : k.set && k.tested
                    ? 'fusebox__keydot--failing'
                    : k.set
                      ? 'fusebox__keydot--unverified'
                      : ''
              }`}
              title={
                k.tested?.ok
                  ? 'Tested and passed'
                  : k.set && k.tested
                    ? 'In the store, but failing its test'
                    : k.set
                      ? 'In the store, never tested — could be a deploy-time placeholder'
                      : 'Not set yet'
              }
            />
            <div className="fusebox__keyid">
              <span className="fusebox__keyname">{k.name}</span>
              <span className="fusebox__keyconsumer">{k.consumer}</span>
            </div>
            <span className="fusebox__keymeta">
              {k.tested?.ok
                ? `verified ${agoLabel(new Date(k.tested.tested_at).getTime())}`
                : k.set && k.tested
                  ? 'failing its test'
                  : k.set
                    ? 'set, unverified'
                    : 'not set'}
            </span>
            <div className="fusebox__keyactions">
              {k.testable && (
                <button
                  className="fusebox__keybtn"
                  disabled={keyBusy !== null}
                  onClick={() => runTest(k.name)}
                >
                  Test
                </button>
              )}
              <button
                className="fusebox__keybtn fusebox__keybtn--primary"
                disabled={keyBusy !== null}
                onClick={() => {
                  setRotating(rotating === k.name ? null : k.name);
                  setDraft('');
                }}
              >
                {k.set ? 'Rotate' : 'Set'}
              </button>
            </div>
          </div>

          {rotating === k.name && (
            <div className="fusebox__keyedit">
              <input
                type="password"
                className="fusebox__keyinput"
                placeholder={`New ${k.name} value`}
                value={draft}
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveDraft(k.name);
                  if (e.key === 'Escape') setRotating(null);
                }}
              />
              <button
                className="fusebox__keybtn fusebox__keybtn--primary"
                disabled={!draft.trim() || keyBusy !== null}
                onClick={() => saveDraft(k.name)}
              >
                {keyBusy === k.name ? 'Saving…' : 'Save'}
              </button>
            </div>
          )}

          {keyNotes[k.name] && (
            <div
              className={`fusebox__keynote ${keyNotes[k.name].ok ? '' : 'fusebox__keynote--bad'}`}
            >
              {keyNotes[k.name].text}
            </div>
          )}
        </div>
      ))}

      {keys && connections}

      <div className="fusebox__foot">
        Tests run against the value the house actually runs on, and every verdict is
        recorded: rooms light only on a key that has passed. Rotation is live on the
        next call; no deploy.
      </div>
    </div>
  );
}
