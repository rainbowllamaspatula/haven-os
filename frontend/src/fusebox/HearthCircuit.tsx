/**
 * The Hearth registry circuit: Goodnight, the vacuums and the speakers, as data.
 */
import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { useOnLeave } from '../hooks';
import { Labelled } from './Labelled';
import { fbFetch, useSavedCopies, type CircuitProps } from './shared';
import { UnsavedMark } from './UnsavedMark';


// Phase 4 of the HA overhaul (7 Nov 2026) retired the brightness-row scenes:
// HA's own scenes and scripts are the chips, picked in Hearth house. The
// registry keeps Goodnight (an old row's scene fields are dropped on save).
type HearthRegistry = {
  goodnight: { light: string; brightness: number };
};
// The registry extension (18 Jul brief): vacuum + audio rosters. HA can't
// list a vacuum's cleanable areas (verified live), so vacuum areas are typed
// and checked against the rail's area oracle before they're accepted.
type VacuumDef = { name: string; areas: string[] };
type AudioRoster = {
  everywhere: string | null;
  areas: Array<{ area: string; speakers: string[] }>;
};
// What a new house starts from: nothing saved is not a fault, so the forms open empty.
const NO_GOODNIGHT: HearthRegistry = { goodnight: { light: '', brightness: 20 } };
const NO_SPEAKERS: AudioRoster = { everywhere: null, areas: [] };
/** `more`: wiring of this house's own (circuits.tsx). */
export function HearthCircuit({ open, ready, onBack, more }: CircuitProps & { more?: ReactNode }) {
  const { markSaved, arrive, unsaved, discard } = useSavedCopies();

  // ── Hearth + Workshop circuit state ───────────────────────────────────────
  const [hearthReg, setHearthReg] = useState<HearthRegistry | null>(null);
  const [hearthMsg, setHearthMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [hearthBusy, setHearthBusy] = useState(false);
  const [haLights, setHaLights] = useState<Array<{ name: string; area: string | null }> | null>(null);
  // The roster halves (18 Jul extension) — each saves independently.
  const [vacRoster, setVacRoster] = useState<VacuumDef[] | null>(null);
  const [vacMsg, setVacMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [vacBusy, setVacBusy] = useState(false);
  const [areaDrafts, setAreaDrafts] = useState<Record<number, string>>({});
  const [areaChecking, setAreaChecking] = useState<number | null>(null);
  const [audioRoster, setAudioRoster] = useState<AudioRoster | null>(null);
  const [audioMsg, setAudioMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [audioBusy, setAudioBusy] = useState(false);
  const [speakerDrafts, setSpeakerDrafts] = useState<Record<number, string>>({});
  const [newAreaDraft, setNewAreaDraft] = useState('');
  const [newSpeakerDraft, setNewSpeakerDraft] = useState('');
  // What the fetch-from-HA read saw beyond lights — feeds both roster editors.
  const [haMedia, setHaMedia] = useState<Array<{ name: string; area: string | null }> | null>(null);
  const [haVacuums, setHaVacuums] = useState<Array<{ name: string }> | null>(null);
  useEffect(() => {
    if (!open || !ready) return;
    fbFetch('/fusebox/hearth')
      .then((r) => r.json())
      .then((d) => {
        if (d.ok) arrive('hearth', d.registry ?? NO_GOODNIGHT, setHearthReg);
        else setHearthMsg({ ok: false, text: d.error ?? "Couldn't read the Goodnight settings." });
      })
      .catch(() => setHearthMsg({ ok: false, text: "Couldn't read the Goodnight settings." }));
    fbFetch('/fusebox/hearth/vacuums')
      .then((r) => r.json())
      .then((d) => {
        if (d.ok) arrive('vacuums', d.vacuums ?? [], setVacRoster);
        else setVacMsg({ ok: false, text: d.error ?? "Couldn't read the vacuums." });
      })
      .catch(() => setVacMsg({ ok: false, text: "Couldn't read the vacuums." }));
    fbFetch('/fusebox/hearth/audio')
      .then((r) => r.json())
      .then((d) => {
        if (d.ok) arrive('audio', d.audio ?? NO_SPEAKERS, setAudioRoster);
        else setAudioMsg({ ok: false, text: d.error ?? "Couldn't read the speakers." });
      })
      .catch(() => setAudioMsg({ ok: false, text: "Couldn't read the speakers." }));
  }, [open, ready, arrive]);
  useOnLeave(open, () => {
    setHearthMsg(null);
    setHaLights(null);
    setVacMsg(null);
    setAudioMsg(null);
    setHaMedia(null);
    setHaVacuums(null);
  });

  const fetchHaLights = useCallback(async () => {
    setHaLights(null);
    setHearthMsg({ ok: true, text: 'Asking the house what it has…' });
    try {
      const res = await fbFetch('/fusebox/hearth/available');
      const data = await res.json();
      if (data.ok) {
        setHaLights(data.lights);
        // The same read feeds the roster editors — one rail, one fetch.
        setHaMedia(data.media ?? null);
        setHaVacuums(data.vacuums ?? null);
        setHearthMsg(null);
      } else {
        setHearthMsg({ ok: false, text: data.error ?? 'Home Assistant did not answer.' });
      }
    } catch {
      setHearthMsg({ ok: false, text: 'Home Assistant did not answer.' });
    }
  }, []);

  const saveHearth = useCallback(async () => {
    if (!hearthReg || hearthBusy) return;
    setHearthBusy(true);
    setHearthMsg(null);
    try {
      const res = await fbFetch('/fusebox/hearth/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goodnight: hearthReg.goodnight }),
      });
      const data = await res.json();
      if (data.ok) markSaved('hearth', hearthReg);
      setHearthMsg(
        data.ok
          ? { ok: true, text: 'Saved. Tonight’s goodnight uses it.' }
          : { ok: false, text: data.error ?? 'Save failed.' },
      );
    } catch {
      setHearthMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setHearthBusy(false);
    }
  }, [hearthReg, hearthBusy, markSaved]);

  // ── Vacuum roster handlers ────────────────────────────────────────────────

  // The typed-area gate: a name only enters the roster once the rail confirms
  // the area exists (side-effect-free probe). Rail down reads as "couldn't
  // check", never as "invalid" — the server keeps those distinct.
  const addVacuumArea = useCallback(
    async (vi: number) => {
      const draft = (areaDrafts[vi] ?? '').trim();
      if (!draft || areaChecking !== null) return;
      const vac = vacRoster?.[vi];
      if (!vac) return;
      if (vac.areas.some((a) => a.toLowerCase() === draft.toLowerCase())) {
        setVacMsg({ ok: false, text: `${vac.name} already has "${draft}".` });
        return;
      }
      setAreaChecking(vi);
      setVacMsg({ ok: true, text: `Asking the house if "${draft}" exists…` });
      try {
        const res = await fbFetch('/fusebox/hearth/validate-area', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ area: draft }),
        });
        const data = await res.json();
        if (data.ok && data.valid) {
          setVacRoster((r) => {
            if (!r) return r;
            const next = [...r];
            next[vi] = { ...next[vi], areas: [...next[vi].areas, draft] };
            return next;
          });
          setAreaDrafts((d) => ({ ...d, [vi]: '' }));
          setVacMsg({ ok: true, text: `Home Assistant knows "${draft}". Save to add its button.` });
        } else if (data.ok) {
          setVacMsg({ ok: false, text: data.reason ?? `The house has no room called "${draft}".` });
        } else {
          setVacMsg({ ok: false, text: data.error ?? "Couldn't check. Home Assistant didn't answer." });
        }
      } catch {
        setVacMsg({ ok: false, text: "Couldn't check. Home Assistant didn't answer." });
      } finally {
        setAreaChecking(null);
      }
    },
    [areaDrafts, areaChecking, vacRoster],
  );

  const saveVacuums = useCallback(async () => {
    if (!vacRoster || vacBusy) return;
    setVacBusy(true);
    setVacMsg(null);
    try {
      const res = await fbFetch('/fusebox/hearth/vacuums/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(vacRoster),
      });
      const data = await res.json();
      if (data.ok) markSaved('vacuums', vacRoster);
      setVacMsg(
        data.ok
          ? { ok: true, text: 'Saved. The Hearth shows it in a moment.' }
          : { ok: false, text: data.error ?? 'Save failed.' },
      );
    } catch {
      setVacMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setVacBusy(false);
    }
  }, [vacRoster, vacBusy, markSaved]);

  // ── Audio roster handlers ─────────────────────────────────────────────────

  // A fetched speaker lands under its HA area, creating the area row if this
  // is its first speaker — the two-level shape assembling itself.
  const addFetchedSpeaker = useCallback((name: string, area: string) => {
    setAudioRoster((r) => {
      if (!r) return r;
      const ai = r.areas.findIndex((a) => a.area.toLowerCase() === area.toLowerCase());
      if (ai === -1) return { ...r, areas: [...r.areas, { area, speakers: [name] }] };
      if (r.areas[ai].speakers.some((s) => s.toLowerCase() === name.toLowerCase())) return r;
      const areas = [...r.areas];
      areas[ai] = { ...areas[ai], speakers: [...areas[ai].speakers, name] };
      return { ...r, areas };
    });
  }, []);

  const saveAudio = useCallback(async () => {
    if (!audioRoster || audioBusy) return;
    setAudioBusy(true);
    setAudioMsg(null);
    try {
      const res = await fbFetch('/fusebox/hearth/audio/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(audioRoster),
      });
      const data = await res.json();
      if (data.ok) markSaved('audio', audioRoster);
      setAudioMsg(
        data.ok
          ? { ok: true, text: 'Saved. The Hearth shows it in a moment.' }
          : { ok: false, text: data.error ?? 'Save failed.' },
      );
    } catch {
      setAudioMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setAudioBusy(false);
    }
  }, [audioRoster, audioBusy, markSaved]);

  if (!open) return null;
  return (
    <div className="fusebox__hearth">
      <button className="fusebox__back" onClick={onBack}>
        <i className="ti ti-arrow-left" aria-hidden="true" /> board
      </button>

      {!hearthReg && <div className="fusebox__checking">Reading the Goodnight settings…</div>}

      {hearthReg && (
        <>
          <div className="fusebox__seclabel">Scenes</div>
          <div className="fusebox__edithint">
            {more
              ? "Home Assistant's scenes and scripts are buttons in the Hearth. Choose them in Hearth house, under Quick actions. This house's own are below."
              : "The Hearth's scene buttons are Home Assistant's own scenes and scripts. Choose them in Hearth house, under Quick actions."}
          </div>

          <div className="fusebox__seclabel">Goodnight</div>
          <div className="fusebox__memformrow">
            <Labelled as="Path-to-bed light">
              <input
                className="fusebox__keyinput"
                list="fusebox-ha-lights"
                value={hearthReg.goodnight.light}
                onChange={(e) =>
                  setHearthReg((r) => r && { ...r, goodnight: { ...r.goodnight, light: e.target.value } })
                }
              />
            </Labelled>
            <input
              type="number"
              min={0}
              max={100}
              className="fusebox__sceneval"
              value={hearthReg.goodnight.brightness}
              onChange={(e) =>
                setHearthReg(
                  (r) =>
                    r && { ...r, goodnight: { ...r.goodnight, brightness: Number(e.target.value) } },
                )
              }
            />
            <span className="fusebox__edithint">% bright, after everything else is off</span>
            {!haLights && !hearthReg.goodnight.light && (
              <button className="fusebox__keybtn" onClick={() => void fetchHaLights()}>
                Look in Home Assistant
              </button>
            )}
            {haLights && (
              <datalist id="fusebox-ha-lights">
                {haLights.map((l) => (
                  <option key={l.name} value={l.name} />
                ))}
              </datalist>
            )}
            <span className="fusebox__memformspacer" />
            <UnsavedMark show={unsaved('hearth', hearthReg)} onDiscard={() => discard('hearth', setHearthReg)} />
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={hearthBusy || !hearthReg.goodnight.light.trim()}
              onClick={saveHearth}
            >
              {hearthBusy ? 'Saving…' : 'Save Goodnight'}
            </button>
          </div>
          {!hearthReg.goodnight.light.trim() && (
            <div className="fusebox__edithint">
              {haLights
                ? 'Press the light box and pick the light to leave on, then save.'
                : "Pick the light that stays on when you press Goodnight. Until you do, Goodnight can't work."}
            </div>
          )}
          {hearthMsg && (
            <div className={`fusebox__keynote ${hearthMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
              {hearthMsg.text}
            </div>
          )}
        </>
      )}

      {more}

      {/* ── Vacuum roster (18 Jul extension) ─────────────────────── */}
      <div className="fusebox__seclabel">
        Vacuums, and the rooms each one can clean
      </div>
      {!vacRoster && <div className="fusebox__checking">Reading the vacuums…</div>}
      {vacRoster && (
        <>
          {vacRoster.map((vac, vi) => (
            <div key={vi} className="fusebox__roster">
              <div className="fusebox__memformrow fusebox__lightrow">
                <input
                  className="fusebox__keyinput"
                  value={vac.name}
                  onChange={(e) =>
                    setVacRoster((r) => {
                      if (!r) return r;
                      const next = [...r];
                      next[vi] = { ...next[vi], name: e.target.value };
                      return next;
                    })
                  }
                />
                <button
                  className="fusebox__keybtn"
                  disabled={vacRoster.length <= 1}
                  onClick={() => setVacRoster((r) => r && r.filter((_, i) => i !== vi))}
                >
                  Remove
                </button>
              </div>
              <div className="fusebox__halights">
                {vac.areas.map((a) => (
                  <button
                    key={a}
                    className="fusebox__keybtn"
                    title="Remove. Its button goes when you save"
                    onClick={() =>
                      setVacRoster((r) => {
                        if (!r) return r;
                        const next = [...r];
                        next[vi] = { ...next[vi], areas: next[vi].areas.filter((x) => x !== a) };
                        return next;
                      })
                    }
                  >
                    {a} ×
                  </button>
                ))}
                {vac.areas.length === 0 && (
                  <span className="fusebox__edithint">no rooms yet, so it can only clean the whole house</span>
                )}
              </div>
              <div className="fusebox__memformrow">
                <input
                  className="fusebox__keyinput"
                  placeholder="Add a room (like Study)"
                  value={areaDrafts[vi] ?? ''}
                  onChange={(e) => setAreaDrafts((d) => ({ ...d, [vi]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void addVacuumArea(vi);
                  }}
                />
                <button
                  className="fusebox__keybtn"
                  disabled={areaChecking !== null || !(areaDrafts[vi] ?? '').trim()}
                  onClick={() => void addVacuumArea(vi)}
                >
                  {areaChecking === vi ? 'Checking…' : 'Check & add'}
                </button>
              </div>
            </div>
          ))}
          {vacRoster.length === 0 && (
            <div className="fusebox__edithint">
              {haVacuums?.length === 0
                ? "Home Assistant isn't showing any vacuums. Tick yours in Hearth house first."
                : 'No vacuums here yet. Press Look in Home Assistant, then pick yours.'}
            </div>
          )}
          {haVacuums && (
            <div className="fusebox__halights">
              {haVacuums.map((v) => (
                <button
                  key={v.name}
                  className="fusebox__keybtn"
                  disabled={
                    vacRoster.some((x) => x.name.toLowerCase() === v.name.toLowerCase()) ||
                    vacRoster.length >= 4
                  }
                  onClick={() => setVacRoster((r) => r && [...r, { name: v.name, areas: [] }])}
                >
                  + {v.name}
                </button>
              ))}
            </div>
          )}
          <div className="fusebox__memformrow">
            <button className="fusebox__keybtn" onClick={fetchHaLights}>
              Look in Home Assistant
            </button>
            <span className="fusebox__edithint">
              Home Assistant can't list a vacuum's rooms, so type each one. The house checks it's real
              before adding it.
            </span>
            <span className="fusebox__memformspacer" />
            <UnsavedMark show={unsaved('vacuums', vacRoster)} onDiscard={() => discard('vacuums', setVacRoster)} />
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={vacBusy || vacRoster.length === 0}
              onClick={saveVacuums}
            >
              {vacBusy ? 'Saving…' : 'Save vacuums'}
            </button>
          </div>
        </>
      )}
      {vacMsg && (
        <div className={`fusebox__keynote ${vacMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
          {vacMsg.text}
        </div>
      )}

      {/* ── Audio roster (18 Jul extension) ──────────────────────── */}
      <div className="fusebox__seclabel">
        Speakers, room by room
      </div>
      {!audioRoster && <div className="fusebox__checking">Reading the speakers…</div>}
      {audioRoster && (
        <>
          <div className="fusebox__memformrow">
            <Labelled as="Plays everywhere">
              <input
                className="fusebox__keyinput"
                placeholder="blank for none"
                value={audioRoster.everywhere ?? ''}
                onChange={(e) =>
                  setAudioRoster((r) => r && { ...r, everywhere: e.target.value || null })
                }
              />
            </Labelled>
            <span className="fusebox__edithint">
              the one that plays on every speaker at once
            </span>
          </div>
          {audioRoster.areas.map((a, ai) => (
            <div key={ai} className="fusebox__memformrow fusebox__lightrow">
              <span className="fusebox__rosterarea">{a.area}</span>
              <div className="fusebox__halights fusebox__halights--inline">
                {a.speakers.map((s) => (
                  <button
                    key={s}
                    className="fusebox__keybtn"
                    title="Remove. A room with no speakers left goes too"
                    onClick={() =>
                      setAudioRoster((r) => {
                        if (!r) return r;
                        const areas = r.areas
                          .map((x, i) =>
                            i === ai
                              ? { ...x, speakers: x.speakers.filter((y) => y !== s) }
                              : x,
                          )
                          .filter((x) => x.speakers.length > 0);
                        return { ...r, areas };
                      })
                    }
                  >
                    {s} ×
                  </button>
                ))}
              </div>
              <input
                className="fusebox__keyinput"
                placeholder="Add speaker"
                value={speakerDrafts[ai] ?? ''}
                onChange={(e) => setSpeakerDrafts((d) => ({ ...d, [ai]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (speakerDrafts[ai] ?? '').trim()) {
                    addFetchedSpeaker((speakerDrafts[ai] ?? '').trim(), a.area);
                    setSpeakerDrafts((d) => ({ ...d, [ai]: '' }));
                  }
                }}
              />
              <button
                className="fusebox__keybtn"
                disabled={!(speakerDrafts[ai] ?? '').trim()}
                onClick={() => {
                  addFetchedSpeaker((speakerDrafts[ai] ?? '').trim(), a.area);
                  setSpeakerDrafts((d) => ({ ...d, [ai]: '' }));
                }}
              >
                Add
              </button>
            </div>
          ))}
          <div className="fusebox__memformrow">
            <Labelled as="New room">
              <input
                className="fusebox__keyinput"
                value={newAreaDraft}
                onChange={(e) => setNewAreaDraft(e.target.value)}
              />
            </Labelled>
            <Labelled as="Its first speaker">
              <input
                className="fusebox__keyinput"
                value={newSpeakerDraft}
                onChange={(e) => setNewSpeakerDraft(e.target.value)}
              />
            </Labelled>
            <button
              className="fusebox__keybtn"
              disabled={!newAreaDraft.trim() || !newSpeakerDraft.trim()}
              onClick={() => {
                addFetchedSpeaker(newSpeakerDraft.trim(), newAreaDraft.trim());
                setNewAreaDraft('');
                setNewSpeakerDraft('');
              }}
            >
              + Add room
            </button>
            <span className="fusebox__edithint">a room needs at least one speaker</span>
          </div>
          {haMedia && (
            <div className="fusebox__halights">
              {haMedia
                .filter((m) => m.area !== null)
                .map((m) => (
                  <button
                    key={m.name}
                    className="fusebox__keybtn"
                    disabled={audioRoster.areas.some((a) =>
                      a.speakers.some((s) => s.toLowerCase() === m.name.toLowerCase()),
                    )}
                    onClick={() => addFetchedSpeaker(m.name, m.area as string)}
                  >
                    + {m.name} ({m.area})
                  </button>
                ))}
              {haMedia
                .filter((m) => m.area === null)
                .map((m) => (
                  <button
                    key={m.name}
                    className="fusebox__keybtn"
                    disabled={audioRoster.everywhere === m.name}
                    onClick={() =>
                      setAudioRoster((r) => r && { ...r, everywhere: m.name })
                    }
                  >
                    {m.name} → Everywhere
                  </button>
                ))}
            </div>
          )}
          <div className="fusebox__memformrow">
            <button className="fusebox__keybtn" onClick={fetchHaLights}>
              Look in Home Assistant
            </button>
            <span className="fusebox__edithint">
              Speakers come with their room from Home Assistant. One with no room is taken as the one that
              plays everywhere.
            </span>
            <span className="fusebox__memformspacer" />
            <UnsavedMark show={unsaved('audio', audioRoster)} onDiscard={() => discard('audio', setAudioRoster)} />
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={audioBusy}
              onClick={saveAudio}
            >
              {audioBusy ? 'Saving…' : 'Save speakers'}
            </button>
          </div>
        </>
      )}
      {audioMsg && (
        <div className={`fusebox__keynote ${audioMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
          {audioMsg.text}
        </div>
      )}
    </div>
  );
}
