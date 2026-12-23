/**
 * The Identity circuit: the static core prompt and its versions, who lives here, the voice,
 * where the house opens, and which Claude he thinks with.
 */
import { useState, useCallback, type ReactNode } from 'react';
import { useRun, useOnLeave } from '../hooks';
import { useIdentity, IDENTITY_CHANGED_EVENT } from '../identity';
import { Labelled } from './Labelled';
import { fbFetch, useSavedCopies, type CircuitProps } from './shared';
import { UnsavedMark } from './UnsavedMark';
import { houseFormat } from '../../../shared/place';
import { inWords } from '../this-house';

const VERSION_TIME = houseFormat({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });


type PromptVersion = {
  id: string;
  note: string | null;
  created_at: string;
  chars: number;
  is_active: boolean;
};
type PromptData = {
  active: { id: string; content: string; note: string | null; created_at: string } | null;
  versions: PromptVersion[];
};
/** `thinksWith`: a house where the owner can choose who does the thinking brings its own section for it. */
export function IdentityCircuit({ open, ready, onBack, thinksWith }: CircuitProps & { thinksWith?: ReactNode }) {
  const onlyClaude = !thinksWith;
  const { markSaved, arrive, unsaved, discard } = useSavedCopies();
  const houseIdentity = useIdentity();
  const said = inWords(houseIdentity.companion_name);

  // ── Identity circuit state ────────────────────────────────────────────────
  const [promptData, setPromptData] = useState<PromptData | null>(null);
  const [promptErr, setPromptErr] = useState('');
  const [promptDraft, setPromptDraft] = useState('');
  const [draftNote, setDraftNote] = useState('');
  const [identityBusy, setIdentityBusy] = useState(false);
  const [promptMsg, setPromptMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [preview, setPreview] = useState<{ id: string; content: string } | null>(null);
  const [voiceId, setVoiceId] = useState('');
  const [modelId, setModelId] = useState('');
  const [voiceMsg, setVoiceMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // The names half of the circuit (Haven fork): who lives here.
  const [profileDraft, setProfileDraft] = useState({
    house_name: '',
    companion_name: '',
    user_name: '',
    companion_role: '',
    timezone: '',
    locale: '',
    currency: '',
  });
  const [profileMsg, setProfileMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Where the house opens (17 Oct 2026) — the landing_room preference. Its
  // own fetch, so a missing migration only quiets this row.
  const [landing, setLanding] = useState<string | null>(null);
  const [landingRooms, setLandingRooms] = useState<{ name: string; display_name: string }[]>([]);
  const [landingMsg, setLandingMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const loadLanding = useCallback(async () => {
    try {
      const d = await (await fbFetch('/fusebox/landing')).json();
      if (d.ok) {
        setLanding(d.landing_room);
        setLandingRooms(Array.isArray(d.rooms) ? d.rooms : []);
      } else {
        setLandingMsg({ ok: false, text: d.error ?? 'The landing setting is not answering.' });
      }
    } catch {
      setLandingMsg({ ok: false, text: 'The landing setting is not answering.' });
    }
  }, []);
  const saveLanding = useCallback(async (room: string) => {
    setLanding(room);
    setLandingMsg(null);
    try {
      const d = await (
        await fbFetch('/fusebox/landing/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ landing_room: room }),
        })
      ).json();
      setLandingMsg(
        d.ok
          ? { ok: true, text: 'Saved. The house opens there from the next load.' }
          : { ok: false, text: d.error ?? 'Save failed.' },
      );
    } catch {
      setLandingMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    }
  }, []);

  // Which Claude Jay thinks with (24 Oct 2026) — the brain.model preference,
  // picked from the models the Anthropic key can reach. Its own fetch too.
  const [brainModel, setBrainModel] = useState<string | null>(null);
  const [brainDefault, setBrainDefault] = useState('');
  const [brainModels, setBrainModels] = useState<{ id: string; display_name: string }[]>([]);
  const [brainMsg, setBrainMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const loadBrainModel = useCallback(async () => {
    try {
      const d = await (await fbFetch('/fusebox/brain-model')).json();
      if (d.ok) {
        setBrainModel(d.model);
        setBrainDefault(d.default ?? '');
        setBrainModels(Array.isArray(d.models) ? d.models : []);
      } else {
        setBrainMsg({ ok: false, text: d.error ?? 'The model list is not answering.' });
      }
    } catch {
      setBrainMsg({ ok: false, text: 'The model list is not answering.' });
    }
  }, []);
  const saveBrainModel = useCallback(async (model: string) => {
    const was = brainModel;
    setBrainModel(model);
    setBrainMsg(null);
    try {
      const d = await (
        await fbFetch('/fusebox/brain-model/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model }),
        })
      ).json();
      if (d.ok) {
        setBrainMsg({ ok: true, text: `Saved. ${said.His} next reply uses it — no deploy.` });
      } else {
        setBrainModel(was);
        setBrainMsg({ ok: false, text: d.error ?? 'Save failed.' });
      }
    } catch {
      setBrainModel(was);
      setBrainMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    }
  }, [brainModel]);

  const loadIdentity = useCallback(async () => {
    setPromptErr('');
    void loadLanding();
    if (onlyClaude) void loadBrainModel();
    try {
      const [pRes, vRes, iRes] = await Promise.all([
        fbFetch('/fusebox/prompt'),
        fbFetch('/fusebox/voice'),
        fbFetch('/fusebox/identity'),
      ]);
      const p = await pRes.json();
      const v = await vRes.json();
      const i = await iRes.json();
      if (p.ok) {
        setPromptData({ active: p.active, versions: p.versions });
        // The editor takes the live version — unless she has unsaved text in
        // it. (It used to reset on every entry, unlock and room return, which
        // is how a half-written prompt was lost to the 15-minute lock.)
        arrive('prompt', p.active?.content ?? '', setPromptDraft);
      } else {
        setPromptErr(p.error ?? 'The identity circuit is not answering.');
      }
      if (v.ok) {
        arrive('voiceId', v.voice_id, setVoiceId);
        arrive('modelId', v.model_id, setModelId);
      }
      if (i.ok && i.identity) {
        arrive(
          'profile',
          {
            house_name: i.identity.house_name ?? '',
            companion_name: i.identity.companion_name ?? '',
            user_name: i.identity.user_name ?? '',
            companion_role: i.identity.companion_role ?? '',
            timezone: i.identity.timezone ?? '',
            locale: i.identity.locale ?? '',
            currency: i.identity.currency ?? '',
          },
          setProfileDraft,
        );
      }
    } catch {
      setPromptErr('The identity circuit is not answering.');
    }
  }, [loadLanding, loadBrainModel, onlyClaude, arrive]);

  const saveProfile = useCallback(async () => {
    if (identityBusy) return;
    setIdentityBusy(true);
    setProfileMsg(null);
    try {
      const res = await fbFetch('/fusebox/identity/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(profileDraft),
      });
      const data = await res.json();
      if (data.ok) {
        setProfileMsg({ ok: true, text: 'Saved. Every surface follows — no deploy.' });
        markSaved('profile', profileDraft);
        window.dispatchEvent(new Event(IDENTITY_CHANGED_EVENT));
      } else {
        setProfileMsg({ ok: false, text: data.error ?? 'Save failed.' });
      }
    } catch {
      setProfileMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setIdentityBusy(false);
    }
  }, [identityBusy, profileDraft, markSaved]);

  useRun(loadIdentity, open && ready ? 'open' : null);
  useOnLeave(open, () => {
    setLandingMsg(null);
    setBrainMsg(null);
    setPromptMsg(null);
    setVoiceMsg(null);
    setPreview(null);
    setDraftNote('');
  });

  const savePrompt = useCallback(async () => {
    if (identityBusy || !promptDraft.trim()) return;
    setIdentityBusy(true);
    setPromptMsg(null);
    try {
      const res = await fbFetch('/fusebox/prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: promptDraft, note: draftNote }),
      });
      const data = await res.json();
      if (data.ok) {
        setPromptMsg({ ok: true, text: 'Saved as the new active version. The next reply uses it.' });
        markSaved('prompt', promptDraft);
        setDraftNote('');
        loadIdentity();
      } else {
        setPromptMsg({ ok: false, text: data.error ?? 'Save failed.' });
      }
    } catch {
      setPromptMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setIdentityBusy(false);
    }
  }, [identityBusy, promptDraft, draftNote, loadIdentity, markSaved]);

  const restoreVersion = useCallback(
    async (id: string) => {
      if (identityBusy) return;
      setIdentityBusy(true);
      setPromptMsg(null);
      try {
        const res = await fbFetch(`/fusebox/prompt/${id}/restore`, { method: 'POST' });
        const data = await res.json();
        if (data.ok) {
          setPromptMsg({ ok: true, text: 'Restored. The next reply reverts to this version.' });
          setPreview(null);
          loadIdentity();
        } else {
          setPromptMsg({ ok: false, text: data.error ?? 'Restore failed.' });
        }
      } catch {
        setPromptMsg({ ok: false, text: 'Restore failed — the panel is not answering.' });
      } finally {
        setIdentityBusy(false);
      }
    },
    [identityBusy, loadIdentity],
  );

  const togglePreview = useCallback(
    async (id: string) => {
      if (preview?.id === id) {
        setPreview(null);
        return;
      }
      try {
        const res = await fbFetch(`/fusebox/prompt/${id}`);
        const data = await res.json();
        if (data.ok) setPreview({ id, content: data.version.content });
      } catch {
        /* preview is best-effort */
      }
    },
    [preview],
  );

  const saveVoice = useCallback(async () => {
    if (identityBusy || !voiceId.trim() || !modelId.trim()) return;
    setIdentityBusy(true);
    setVoiceMsg(null);
    try {
      const res = await fbFetch('/fusebox/voice/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voice_id: voiceId, model_id: modelId }),
      });
      const data = await res.json();
      if (data.ok) {
        markSaved('voiceId', voiceId);
        markSaved('modelId', modelId);
      }
      setVoiceMsg(
        data.ok
          ? { ok: true, text: 'Saved. The next voice note uses it.' }
          : { ok: false, text: data.error ?? 'Save failed.' },
      );
    } catch {
      setVoiceMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setIdentityBusy(false);
    }
  }, [identityBusy, voiceId, modelId, markSaved]);

  const validateVoice = useCallback(async () => {
    if (identityBusy) return;
    setIdentityBusy(true);
    setVoiceMsg({ ok: true, text: 'Checking against ElevenLabs…' });
    try {
      const res = await fbFetch('/fusebox/voice/validate', { method: 'POST' });
      const data = await res.json();
      setVoiceMsg({ ok: !!data.valid, text: data.detail ?? 'No verdict.' });
    } catch {
      setVoiceMsg({ ok: false, text: 'Validate failed — the panel is not answering.' });
    } finally {
      setIdentityBusy(false);
    }
  }, [identityBusy]);

  if (!open) return null;
  return (
    <div className="fusebox__identity">
      <button className="fusebox__back" onClick={onBack}>
        <i className="ti ti-arrow-left" aria-hidden="true" /> board
      </button>

      {promptErr && <div className="fusebox__keyserr">{promptErr}</div>}
      {!promptData && !promptErr && (
        <div className="fusebox__checking">Reading the identity circuit…</div>
      )}

      {promptData && (
        <>
          <div className="fusebox__seclabel">Static core prompt</div>
          <textarea
            className="fusebox__editor"
            aria-label="Static core prompt"
            value={promptDraft}
            spellCheck={false}
            onChange={(e) => setPromptDraft(e.target.value)}
          />
          <div className="fusebox__editmeta">
            <span>
              {promptDraft.length.toLocaleString()} chars · ≈{Math.round(promptDraft.length / 3.7).toLocaleString()} tokens
            </span>
            <span className="fusebox__edithint">
              {promptData.active && promptDraft === promptData.active.content
                ? 'unchanged from the active version'
                : 'edited — save to make it live'}
            </span>
          </div>
          <div className="fusebox__saverow">
            <Labelled as="Note about this version (optional)">
              <input
                className="fusebox__keyinput"
                placeholder="Why this change"
                value={draftNote}
                onChange={(e) => setDraftNote(e.target.value)}
              />
            </Labelled>
            <UnsavedMark show={unsaved('prompt', promptDraft)} onDiscard={() => discard('prompt', setPromptDraft)} />
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={
                identityBusy ||
                !promptDraft.trim() ||
                (promptData.active !== null && promptDraft === promptData.active.content)
              }
              onClick={savePrompt}
            >
              {identityBusy ? 'Working…' : 'Save as new version'}
            </button>
          </div>
          {promptMsg && (
            <div className={`fusebox__keynote ${promptMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
              {promptMsg.text}
            </div>
          )}

          <div className="fusebox__seclabel">Versions</div>
          {promptData.versions.map((v) => (
            <div key={v.id} className="fusebox__keyrow">
              <div className="fusebox__keymain">
                <span
                  className={`fusebox__keydot ${v.is_active ? 'fusebox__keydot--set' : ''}`}
                  title={v.is_active ? `Active — this is what ${houseIdentity.companion_name} runs on` : 'History'}
                />
                <div className="fusebox__keyid">
                  <span className="fusebox__keyname">
                    {VERSION_TIME.format(new Date(v.created_at))}
                    {v.is_active && <span className="fusebox__activetag">ACTIVE</span>}
                  </span>
                  <span className="fusebox__keyconsumer">
                    {v.note ?? 'no note'} · {v.chars.toLocaleString()} chars
                  </span>
                </div>
                <div className="fusebox__keyactions">
                  <button className="fusebox__keybtn" onClick={() => togglePreview(v.id)}>
                    {preview?.id === v.id ? 'Hide' : 'Preview'}
                  </button>
                  {!v.is_active && (
                    <button
                      className="fusebox__keybtn fusebox__keybtn--primary"
                      disabled={identityBusy}
                      onClick={() => restoreVersion(v.id)}
                    >
                      Restore
                    </button>
                  )}
                </div>
              </div>
              {preview?.id === v.id && (
                <pre className="fusebox__preview">{preview.content}</pre>
              )}
            </div>
          ))}

          <div className="fusebox__seclabel">Voice</div>
          <div className="fusebox__voicerow">
            <Labelled as="ElevenLabs voice ID">
              <input
                className="fusebox__keyinput"
                value={voiceId}
                onChange={(e) => setVoiceId(e.target.value)}
              />
            </Labelled>
            <Labelled as="ElevenLabs model ID">
              <input
                className="fusebox__keyinput fusebox__voicemodel"
                placeholder="like eleven_v3"
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
              />
            </Labelled>
            <UnsavedMark
              show={unsaved('voiceId', voiceId) || unsaved('modelId', modelId)}
              onDiscard={() => {
                discard('voiceId', setVoiceId);
                discard('modelId', setModelId);
              }}
            />
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={identityBusy || !voiceId.trim() || !modelId.trim()}
              onClick={saveVoice}
            >
              Save
            </button>
            <button className="fusebox__keybtn" disabled={identityBusy} onClick={validateVoice}>
              Validate
            </button>
          </div>
          <div className="fusebox__foot">
            Validate checks the SAVED voice id against the ElevenLabs account — save
            first, then validate. The next voice note uses whatever is saved here.
          </div>
          {voiceMsg && (
            <div className={`fusebox__keynote ${voiceMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
              {voiceMsg.text}
            </div>
          )}

          <div className="fusebox__seclabel">The names</div>
          <div className="fusebox__foot">
            Who lives here — the house, the companion, you. Every surface
            (composer, bubbles, labels, the launcher) follows a save with
            no deploy.
          </div>
          <div className="fusebox__voicerow">
            <Labelled as="House's name">
              <input
                className="fusebox__keyinput"
                value={profileDraft.house_name}
                onChange={(e) =>
                  setProfileDraft((d) => ({ ...d, house_name: e.target.value }))
                }
              />
            </Labelled>
            <Labelled as="Companion's name">
              <input
                className="fusebox__keyinput"
                value={profileDraft.companion_name}
                onChange={(e) =>
                  setProfileDraft((d) => ({ ...d, companion_name: e.target.value }))
                }
              />
            </Labelled>
            <Labelled as="Your name">
              <input
                className="fusebox__keyinput"
                value={profileDraft.user_name}
                onChange={(e) =>
                  setProfileDraft((d) => ({ ...d, user_name: e.target.value }))
                }
              />
            </Labelled>
          </div>
          <div className="fusebox__voicerow">
            <Labelled as="How dates are written">
              <input
                className="fusebox__keyinput"
                placeholder="like en-GB"
                value={profileDraft.locale}
                onChange={(e) =>
                  setProfileDraft((d) => ({ ...d, locale: e.target.value }))
                }
              />
            </Labelled>
            <Labelled as="Currency">
              <input
                className="fusebox__keyinput"
                placeholder="like GBP"
                value={profileDraft.currency}
                onChange={(e) =>
                  setProfileDraft((d) => ({ ...d, currency: e.target.value }))
                }
              />
            </Labelled>
          </div>
          <div className="fusebox__voicerow">
            <Labelled as="What your companion is to you">
              <input
                className="fusebox__keyinput"
                placeholder="husband, companion…"
                value={profileDraft.companion_role}
                onChange={(e) =>
                  setProfileDraft((d) => ({ ...d, companion_role: e.target.value }))
                }
              />
            </Labelled>
            <Labelled as="Time zone">
              <input
                className="fusebox__keyinput"
                placeholder="like Europe/London"
                value={profileDraft.timezone}
                onChange={(e) =>
                  setProfileDraft((d) => ({ ...d, timezone: e.target.value }))
                }
              />
            </Labelled>
            <UnsavedMark show={unsaved('profile', profileDraft)} onDiscard={() => discard('profile', setProfileDraft)} />
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={
                identityBusy ||
                !profileDraft.house_name.trim() ||
                !profileDraft.companion_name.trim() ||
                !profileDraft.user_name.trim()
              }
              onClick={saveProfile}
            >
              Save
            </button>
          </div>
          {profileMsg && (
            <div className={`fusebox__keynote ${profileMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
              {profileMsg.text}
            </div>
          )}

          <div className="fusebox__seclabel">Where the house opens</div>
          <div className="fusebox__foot">
            The room every device lands on, and where Back returns to. A ?room= link
            still opens its own room. If this can&apos;t be read, the house opens on
            the Front Room.
          </div>
          {landing && (
            <div className="fusebox__voicerow">
              <select
                className="fusebox__select"
                aria-label="Where the house opens"
                value={landing}
                onChange={(e) => void saveLanding(e.target.value)}
              >
                {!landingRooms.some((r) => r.name === landing) && (
                  <option value={landing}>{landing} (not live)</option>
                )}
                {landingRooms.map((r) => (
                  <option key={r.name} value={r.name}>
                    {r.display_name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {landingMsg && (
            <div className={`fusebox__keynote ${landingMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
              {landingMsg.text}
            </div>
          )}

          {thinksWith ?? (
            <>
              <div className="fusebox__seclabel">Which Claude {said.he} thinks with</div>
              <div className="fusebox__foot">
                The model behind {said.his} Front Room replies, from the models your Anthropic key
                can use. Voice notes, the gallery and the little helpers keep their own. If
                the pick is ever retired, {said.he} falls back to {brainDefault || 'the default'}.
              </div>
              {brainModel && (
                <div className="fusebox__voicerow">
                  <select
                    className="fusebox__select"
                    aria-label={`Which Claude ${said.he} thinks with`}
                    value={brainModel}
                    onChange={(e) => void saveBrainModel(e.target.value)}
                  >
                    {!brainModels.some((m) => m.id === brainModel) && (
                      <option value={brainModel}>{brainModel} (not on the key's list)</option>
                    )}
                    {brainModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.display_name} · {m.id}
                        {m.id === brainDefault ? ' (default)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {brainMsg && (
                <div className={`fusebox__keynote ${brainMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
                  {brainMsg.text}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
