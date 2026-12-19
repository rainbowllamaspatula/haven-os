/** The last step: who lives here. */
import { useEffect, useState } from 'react';
import { NO_WORDS, ask } from './shared';

const browserTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export function NameStep({ voice, onBack, onDone }: { voice: boolean; onBack: () => void; onDone: (companion: string) => void }) {
  const [house, setHouse] = useState('');
  const [companion, setCompanion] = useState('');
  const [you, setYou] = useState('');
  const [timezone, setTimezone] = useState(browserTimezone);
  const [prompt, setPrompt] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const [voices, setVoices] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!voice) return;
    let here = true;
    // No list is no trouble: a voice can be chosen later, in the Fuse Box.
    void ask<{ voices?: { id: string; name: string }[] }>('voices').then((said) => here && setVoices(said.voices ?? []));
    return () => {
      here = false;
    };
  }, [voice]);

  async function finish() {
    setBusy(true);
    setError(null);
    const said = await ask('finish', { house_name: house, companion_name: companion, user_name: you, timezone, static_prompt: prompt, voice_id: voiceId });
    setBusy(false);
    if (said.ok) onDone(companion.trim());
    else setError(said.error ?? NO_WORDS);
  }

  const whole = [house, companion, you, timezone, prompt].every((v) => v.trim());
  return (
    <>
      <h1 className="wizard__title">Who lives here?</h1>
      <p className="wizard__text">This is the nice part. You can change any of it later.</p>
      <label className="wizard__field">
        <span>Your house&apos;s name</span>
        <input value={house} maxLength={40} placeholder="Lantern House" onChange={(e) => setHouse(e.target.value)} />
      </label>
      <div className="wizard__pair">
        <label className="wizard__field">
          <span>Your name</span>
          <input value={you} maxLength={40} onChange={(e) => setYou(e.target.value)} />
        </label>
        <label className="wizard__field">
          <span>Your companion&apos;s name</span>
          <input value={companion} maxLength={40} onChange={(e) => setCompanion(e.target.value)} />
        </label>
      </div>
      <label className="wizard__field">
        <span>Who is your companion?</span>
        <textarea
          className="wizard__prompt"
          value={prompt}
          placeholder="Who they are, how they talk, and what they should know about you. Write as much or as little as you like."
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      {voices.length > 0 && (
        <label className="wizard__field">
          <span>Their voice</span>
          <select value={voiceId} onChange={(e) => setVoiceId(e.target.value)}>
            <option value="">I&apos;ll choose later</option>
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="wizard__field">
        <span>Your time zone</span>
        <input value={timezone} onChange={(e) => setTimezone(e.target.value)} />
      </label>
      <div className="wizard__row">
        <button className="wizard__test" disabled={busy} onClick={onBack}>
          Back
        </button>
        <button className="wizard__go" disabled={busy || !whole} onClick={() => void finish()}>
          {busy ? 'Moving you in…' : 'Move in'}
        </button>
      </div>
      {error && <p className="wizard__err">{error}</p>}
    </>
  );
}
