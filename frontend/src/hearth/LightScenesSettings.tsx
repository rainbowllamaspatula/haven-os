/**
 * Where the house's own light scenes are made, on the Hearth registry's panel: the
 * lights they use, and a brightness for each light in each scene. Home Assistant's
 * own scenes and scripts are picked in Hearth house; these sit beside them.
 */
import { useCallback, useEffect, useState } from 'react';
import { fbFetch, useSavedCopies, type CircuitProps } from '../fusebox/shared';
import { UnsavedMark } from '../fusebox/UnsavedMark';

type Scene = { name: string; icon: string; values: number[] };
type LightScenes = { scene_lights: string[]; scenes: Scene[] };

const ICONS = ['ti-bulb', 'ti-bulb-off', 'ti-movie', 'ti-flame', 'ti-moon', 'ti-sun', 'ti-sparkles', 'ti-book', 'ti-music', 'ti-coffee'];

export function LightScenesSettings({ open, ready }: Pick<CircuitProps, 'open' | 'ready'>) {
  const { markSaved, arrive, unsaved, discard } = useSavedCopies();
  const [it, setIt] = useState<LightScenes | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState<Array<{ name: string; area: string | null }> | null>(null);

  useEffect(() => {
    if (!open || !ready) return;
    fbFetch('/fusebox/hearth/scenes')
      .then((r) => r.json())
      .then((d) => {
        if (d.ok) arrive('scenes', { scene_lights: d.scene_lights, scenes: d.scenes }, setIt);
        else setMsg({ ok: false, text: d.error ?? "Couldn't read the light scenes." });
      })
      .catch(() => setMsg({ ok: false, text: "Couldn't read the light scenes." }));
  }, [open, ready, arrive]);

  const change = (f: (s: LightScenes) => LightScenes) => setIt((s) => s && f(s));
  const scene = (i: number, f: (s: Scene) => Scene) => change((s) => ({ ...s, scenes: s.scenes.map((x, k) => (k === i ? f(x) : x)) }));
  const addLight = (name: string) =>
    change((s) => (s.scene_lights.includes(name) || s.scene_lights.length >= 10 ? s : { scene_lights: [...s.scene_lights, name], scenes: s.scenes.map((x) => ({ ...x, values: [...x.values, 0] })) }));
  const dropLight = (i: number) =>
    change((s) => ({ scene_lights: s.scene_lights.filter((_, k) => k !== i), scenes: s.scenes.map((x) => ({ ...x, values: x.values.filter((_, k) => k !== i) })) }));

  const ask = useCallback(async () => {
    setMsg({ ok: true, text: 'Asking Home Assistant…' });
    try {
      const d = await (await fbFetch('/fusebox/hearth/available')).json();
      if (d.ok) setSeen(d.lights);
      setMsg(d.ok ? null : { ok: false, text: d.error ?? 'Home Assistant did not answer.' });
    } catch {
      setMsg({ ok: false, text: 'Home Assistant did not answer.' });
    }
  }, []);

  const save = useCallback(async () => {
    if (!it || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const d = await (await fbFetch('/fusebox/hearth/scenes/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(it) })).json();
      if (d.ok) markSaved('scenes', it);
      setMsg(d.ok ? { ok: true, text: 'Saved. The scene uses it from now on.' } : { ok: false, text: d.error ?? 'Save failed.' });
    } catch {
      setMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setBusy(false);
    }
  }, [it, busy, markSaved]);

  if (!open) return null;
  return (
    <>
      <div className="fusebox__seclabel">Light scenes of your own</div>
      <div className="fusebox__edithint">Each one is a button in the Hearth. Pick the lights first, then a brightness for each, 0 to 100.</div>
      {!it && !msg && <div className="fusebox__checking">Reading the scenes…</div>}
      {it && (
        <>
          {it.scene_lights.map((name, i) => (
            <div key={i} className="fusebox__memformrow fusebox__lightrow">
              <input
                className="fusebox__keyinput"
                value={name}
                aria-label={`Light ${i + 1}`}
                onChange={(e) => change((s) => ({ ...s, scene_lights: s.scene_lights.map((l, k) => (k === i ? e.target.value : l)) }))}
              />
              <button className="fusebox__keybtn" onClick={() => dropLight(i)}>
                Remove
              </button>
            </div>
          ))}
          <div className="fusebox__memformrow">
            <button className="fusebox__keybtn" onClick={() => void ask()}>
              Look in Home Assistant
            </button>
            <span className="fusebox__edithint">shows the lights the house can use. Press one to add it.</span>
          </div>
          {seen && (
            <div className="fusebox__halights">
              {seen.map((l) => (
                <button key={l.name} className="fusebox__keybtn" disabled={it.scene_lights.includes(l.name)} onClick={() => addLight(l.name)}>
                  + {l.name}
                  {l.area ? ` (${l.area})` : ''}
                </button>
              ))}
            </div>
          )}

          <div className="fusebox__scenes">
            {it.scenes.length > 0 && (
              <div className="fusebox__scenerow fusebox__scenerow--head">
                <span />
                <span className="fusebox__sceneicon" />
                {it.scene_lights.map((n, i) => (
                  <span key={i} className="fusebox__scenelight">
                    {n}
                  </span>
                ))}
                <span />
              </div>
            )}
            {it.scenes.map((s, si) => (
              <div key={si} className="fusebox__scenerow">
                <input className="fusebox__scenename fusebox__scenenameinput" placeholder="Name" value={s.name} onChange={(e) => scene(si, (x) => ({ ...x, name: e.target.value }))} />
                <select className="fusebox__select fusebox__sceneicon" value={s.icon} aria-label="Icon" onChange={(e) => scene(si, (x) => ({ ...x, icon: e.target.value }))}>
                  {[...new Set([s.icon, ...ICONS])].map((ic) => (
                    <option key={ic} value={ic}>
                      {ic.replace('ti-', '')}
                    </option>
                  ))}
                </select>
                {s.values.map((v, i) => (
                  <input
                    key={i}
                    type="number"
                    min={0}
                    max={100}
                    className="fusebox__sceneval"
                    aria-label={`${it.scene_lights[i]}, percent`}
                    value={v}
                    onChange={(e) => scene(si, (x) => ({ ...x, values: x.values.map((y, k) => (k === i ? Number(e.target.value) : y)) }))}
                  />
                ))}
                <button className="fusebox__keybtn" aria-label={`Remove ${s.name || 'this scene'}`} onClick={() => change((x) => ({ ...x, scenes: x.scenes.filter((_, k) => k !== si) }))}>
                  ×
                </button>
              </div>
            ))}
            <div className="fusebox__scenerow">
              <button
                className="fusebox__keybtn"
                disabled={it.scenes.length >= 12 || it.scene_lights.length === 0}
                onClick={() => change((s) => ({ ...s, scenes: [...s.scenes, { name: '', icon: 'ti-bulb', values: s.scene_lights.map(() => 0) }] }))}
              >
                + Add scene
              </button>
            </div>
          </div>
          <div className="fusebox__memformrow">
            <span className="fusebox__memformspacer" />
            <UnsavedMark show={unsaved('scenes', it)} onDiscard={() => discard('scenes', setIt)} />
            <button className="fusebox__keybtn fusebox__keybtn--primary" disabled={busy} onClick={() => void save()}>
              {busy ? 'Saving…' : 'Save scenes'}
            </button>
          </div>
        </>
      )}
      {msg && <div className={`fusebox__keynote ${msg.ok ? '' : 'fusebox__keynote--bad'}`}>{msg.text}</div>}
    </>
  );
}
