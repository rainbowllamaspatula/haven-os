/**
 * The house's own light scenes, as chips among the Hearth's quick actions
 * (backend/src/light-scenes.ts). They're made in the Fuse Box. A tap sets them;
 * none of them is ever shown as "on".
 */
import { useState } from 'react';
import { api } from '../api';
import { useVisiblePoll } from '../hooks';

type Scene = { name: string; icon: string };
const POLL_MS = 60_000;

export function LightScenes({ active }: { active: boolean }) {
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  // A read that fails leaves the chips as they were.
  async function load(): Promise<boolean> {
    try {
      const data = await (await api('/home/scenes')).json();
      if (!data.ok || !Array.isArray(data.scenes)) return false;
      setScenes(data.scenes);
      return true;
    } catch {
      return false;
    }
  }
  useVisiblePoll(load, POLL_MS, active);

  async function tap(name: string) {
    setFlash(name);
    setTimeout(() => setFlash((s) => (s === name ? null : s)), 500);
    setBusy(name);
    setFailed(null);
    try {
      const res = await api('/home/scene', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene: name }) });
      const data = await res.json();
      if (!data.ok) setFailed(name);
    } catch {
      setFailed(name);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {scenes.map((s) => (
        <button
          key={`scene:${s.name}`}
          className={`hh-chip ${flash === s.name ? 'hh-chip--flash' : ''} ${busy === s.name ? 'hh-busy' : ''}`}
          disabled={busy !== null}
          title="Sets this house's own light scene"
          onClick={() => void tap(s.name)}
        >
          <i className={`ti ${s.icon}`} aria-hidden="true" /> {s.name}
        </button>
      ))}
      {failed && <div className="hh-glance__fail">{failed} didn't take</div>}
    </>
  );
}
