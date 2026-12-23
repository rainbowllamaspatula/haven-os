/**
 * The Décor circuit: themes as data. Colours, fonts, versions.
 */
import { useState, useCallback, type ReactNode } from 'react';
import { useRun, useOnLeave } from '../hooks';
import { setDecorPreview, DECOR_CHANGED_EVENT } from '../decor';
import { without } from '../without.ts';
import { Labelled } from './Labelled';
import { fbFetch, type CircuitProps } from './shared';
import { place } from '../../../shared/place';
import { KEEPS_ITS_COLOURS } from '../this-house';


// ── Décor circuit types (mirror backend/src/decor.ts, the source of truth) ──
type DecorPair = { dark: string; light: string };
type DecorTokensDraft = { colors: Record<string, DecorPair>; fonts: Record<string, string> };
type DecorSlot = { key: string; label: string; group: string; neutral: DecorPair };
type DecorFontSlot = { key: string; label: string; neutral: string };
type DecorRegistry = {
  colors: DecorSlot[];
  fonts: DecorFontSlot[];
  font_options: Array<{ key: string; stack: string }>;
};
type DecorVersionMeta = {
  id: string;
  name: string;
  note: string | null;
  is_active: boolean;
  created_at: string;
};
type DecorImportReport = {
  colors: Record<string, { dark: string; light: string; source: string }>;
  fonts: Record<string, { pick: string; source: string }>;
  unmapped: string[];
  unfilled: string[];
  modes: 'both' | 'single';
};

const decorWhen = (iso: string) =>
  new Date(iso).toLocaleString(place().locale, {
    timeZone: place().timezone,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
/** `pinned`: what else no theme reaches, for the rooms this house has (circuits.tsx). */
export function DecorCircuit({ open, ready, onBack, pinned }: CircuitProps & { pinned?: ReactNode }) {

  // ── Décor circuit state ───────────────────────────────────────────────────
  const [decorData, setDecorData] = useState<{
    versions: DecorVersionMeta[];
    registry: DecorRegistry;
  } | null>(null);
  const [decorErr, setDecorErr] = useState('');
  const [decorMsg, setDecorMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [decorBusy, setDecorBusy] = useState(false);
  // null = the theme list; a string = the editor, open on that theme name
  // ('' = a brand-new theme with no saved versions yet).
  const [themeOpen, setThemeOpen] = useState<string | null>(null);
  const [decorName, setDecorName] = useState('');
  const [decorDraft, setDecorDraft] = useState<DecorTokensDraft>({ colors: {}, fonts: {} });
  const [decorNote, setDecorNote] = useState('');
  // What the in-session preview is wearing: 'draft', a version id, or null.
  const [decorPreviewing, setDecorPreviewing] = useState<string | null>(null);
  const [confirmNeutral, setConfirmNeutral] = useState(false);
  const [decorImportText, setDecorImportText] = useState('');
  const [decorImportReport, setDecorImportReport] = useState<DecorImportReport | null>(null);

  const loadDecor = useCallback(async () => {
    setDecorErr('');
    try {
      const res = await fbFetch('/fusebox/decor');
      const data = await res.json();
      if (data.ok) setDecorData({ versions: data.versions, registry: data.registry });
      else setDecorErr(data.error ?? 'The décor circuit is not answering.');
    } catch {
      setDecorErr('The décor circuit is not answering.');
    }
  }, []);

  useRun(loadDecor, open && ready ? 'open' : null);
  // Leaving the circuit drops the preview — it is session dressing, never
  // state — and resets the editor (service panel, not a draft box).
  useOnLeave(open, () => {
    setDecorPreview(null);
    setDecorPreviewing(null);
    setThemeOpen(null);
    setDecorMsg(null);
    setDecorImportReport(null);
    setDecorImportText('');
    setConfirmNeutral(false);
  });

  // Resolve a slot through the draft, falling back to the compiled neutral —
  // the same resolution order the engine applies server-side.
  const decorResolved = useCallback(
    (slot: DecorSlot): DecorPair => decorDraft.colors[slot.key] ?? slot.neutral,
    [decorDraft],
  );

  // Build wearable CSS from the draft, client-side, for the in-session
  // preview. Emits from the server-sent registry, so the slot list can never
  // drift from the engine's.
  const decorDraftCss = useCallback((): string => {
    if (!decorData) return '';
    const stacks = Object.fromEntries(decorData.registry.font_options.map((f) => [f.key, f.stack]));
    const dark = decorData.registry.colors
      .map((s) => `--${s.key}: ${(decorDraft.colors[s.key] ?? s.neutral).dark};`)
      .join(' ');
    const type = decorData.registry.fonts
      .map((f) => `--${f.key}: ${stacks[decorDraft.fonts[f.key] ?? f.neutral]};`)
      .join(' ');
    return `:root { ${dark} ${type} }`;
  }, [decorData, decorDraft]);

  const setDecorSlot = useCallback(
    (slot: DecorSlot, side: 'dark' | 'light', value: string) => {
      setDecorDraft((d) => {
        const current = d.colors[slot.key] ?? slot.neutral;
        return { ...d, colors: { ...d.colors, [slot.key]: { ...current, [side]: value } } };
      });
    },
    [],
  );

  const clearDecorSlot = useCallback((key: string) => {
    setDecorDraft((d) => ({ ...d, colors: without(d.colors, key) }));
  }, []);

  // Open a theme in the editor. The basis version is the one the house wears
  // if this theme is active, else the newest — same answer the engine gives.
  const openDecorTheme = useCallback(
    async (name: string) => {
      if (!decorData) return;
      const of = decorData.versions.filter((v) => v.name === name);
      const basis = of.find((v) => v.is_active) ?? of[0];
      if (!basis) return;
      try {
        const res = await fbFetch(`/fusebox/decor/${basis.id}`);
        const data = await res.json();
        if (!data.ok) {
          setDecorMsg({ ok: false, text: data.error ?? 'Could not read that theme.' });
          return;
        }
        setDecorDraft(data.version.tokens);
        setDecorName(name);
        setDecorNote('');
        setThemeOpen(name);
        setDecorMsg(null);
        setDecorImportReport(null);
        setDecorImportText('');
      } catch {
        setDecorMsg({ ok: false, text: 'Could not read that theme — the panel is not answering.' });
      }
    },
    [decorData],
  );

  const newDecorTheme = useCallback(() => {
    setDecorDraft({ colors: {}, fonts: {} });
    setDecorName('');
    setDecorNote('');
    setThemeOpen('');
    setDecorMsg(null);
    setDecorImportReport(null);
    setDecorImportText('');
  }, []);

  const saveDecor = useCallback(async () => {
    if (decorBusy || !decorName.trim()) return;
    setDecorBusy(true);
    setDecorMsg(null);
    try {
      const res = await fbFetch('/fusebox/decor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: decorName, tokens: decorDraft, note: decorNote }),
      });
      const data = await res.json();
      if (data.ok) {
        setDecorMsg({
          ok: true,
          text: 'Saved as a new version. If this theme is what the house wears, it is live now.',
        });
        setDecorNote('');
        setThemeOpen(decorName.trim());
        window.dispatchEvent(new Event(DECOR_CHANGED_EVENT));
        loadDecor();
      } else {
        setDecorMsg({ ok: false, text: data.error ?? 'Save failed.' });
      }
    } catch {
      setDecorMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setDecorBusy(false);
    }
  }, [decorBusy, decorName, decorDraft, decorNote, loadDecor]);

  // Activate/restore — one verb, one mechanism: the house wears this version.
  const wearDecorVersion = useCallback(
    async (id: string) => {
      if (decorBusy) return;
      setDecorBusy(true);
      setDecorMsg(null);
      try {
        const res = await fbFetch(`/fusebox/decor/${id}/activate`, { method: 'POST' });
        const data = await res.json();
        if (data.ok) {
          setDecorMsg({ ok: true, text: 'The house wears it. Live everywhere — no deploy.' });
          setDecorPreview(null);
          setDecorPreviewing(null);
          window.dispatchEvent(new Event(DECOR_CHANGED_EVENT));
          loadDecor();
        } else {
          setDecorMsg({ ok: false, text: data.error ?? 'Activate failed.' });
        }
      } catch {
        setDecorMsg({ ok: false, text: 'Activate failed — the panel is not answering.' });
      } finally {
        setDecorBusy(false);
      }
    },
    [decorBusy, loadDecor],
  );

  const wearNeutral = useCallback(async () => {
    if (decorBusy) return;
    setDecorBusy(true);
    setDecorMsg(null);
    try {
      const res = await fbFetch('/fusebox/decor/deactivate', { method: 'POST' });
      const data = await res.json();
      if (data.ok) {
        setDecorMsg({ ok: true, text: 'No theme active — the house wears the neutral default.' });
        setConfirmNeutral(false);
        window.dispatchEvent(new Event(DECOR_CHANGED_EVENT));
        loadDecor();
      } else {
        setDecorMsg({ ok: false, text: data.error ?? 'Deactivate failed.' });
      }
    } catch {
      setDecorMsg({ ok: false, text: 'Deactivate failed — the panel is not answering.' });
    } finally {
      setDecorBusy(false);
    }
  }, [decorBusy, loadDecor]);

  const previewDecorDraft = useCallback(() => {
    setDecorPreview(decorDraftCss());
    setDecorPreviewing('draft');
  }, [decorDraftCss]);

  const previewDecorVersion = useCallback(
    async (id: string) => {
      if (decorPreviewing === id) {
        setDecorPreview(null);
        setDecorPreviewing(null);
        return;
      }
      try {
        const res = await fbFetch(`/fusebox/decor/${id}`);
        const data = await res.json();
        if (data.ok) {
          setDecorPreview(data.version.css);
          setDecorPreviewing(id);
        }
      } catch {
        /* preview is best-effort */
      }
    },
    [decorPreviewing],
  );

  const exitDecorPreview = useCallback(() => {
    setDecorPreview(null);
    setDecorPreviewing(null);
  }, []);

  const parseDecorPaste = useCallback(async () => {
    if (decorBusy || !decorImportText.trim()) return;
    setDecorBusy(true);
    setDecorMsg(null);
    setDecorImportReport(null);
    try {
      const res = await fbFetch('/fusebox/decor/import-parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: decorImportText }),
      });
      const data = await res.json();
      if (data.ok) setDecorImportReport(data.report);
      else setDecorMsg({ ok: false, text: data.error ?? 'Could not read that paste.' });
    } catch {
      setDecorMsg({ ok: false, text: 'Could not read that paste — the panel is not answering.' });
    } finally {
      setDecorBusy(false);
    }
  }, [decorBusy, decorImportText]);

  // Import never partially applies: the whole mapping lands in the draft in
  // one confirmed step, and nothing is stored until Save commits it.
  const applyDecorImport = useCallback(() => {
    if (!decorImportReport) return;
    setDecorDraft((d) => ({
      colors: {
        ...d.colors,
        ...Object.fromEntries(
          Object.entries(decorImportReport.colors).map(([k, v]) => [k, { dark: v.dark, light: v.light }]),
        ),
      },
      fonts: {
        ...d.fonts,
        ...Object.fromEntries(Object.entries(decorImportReport.fonts).map(([k, v]) => [k, v.pick])),
      },
    }));
    setDecorImportReport(null);
    setDecorImportText('');
    setDecorMsg({
      ok: true,
      text: 'Mapped into the draft. Nothing is saved yet — review the slots, then save.',
    });
  }, [decorImportReport]);

  if (!open) return null;
  return (
    <div className="fusebox__decor">
      <button
        className="fusebox__back"
        onClick={() => {
          if (themeOpen !== null) {
            exitDecorPreview();
            setThemeOpen(null);
            setDecorMsg(null);
          } else {
            onBack();
          }
        }}
      >
        <i className="ti ti-arrow-left" aria-hidden="true" />{' '}
        {themeOpen !== null ? 'themes' : 'board'}
      </button>

      {decorPreviewing && (
        <div className="fusebox__dpreviewbar">
          <i className="ti ti-eye" aria-hidden="true" /> Previewing in this window only —
          the house still wears its saved décor.
          <button className="fusebox__keybtn" onClick={exitDecorPreview}>
            Exit preview
          </button>
        </div>
      )}

      {decorErr && <div className="fusebox__keyserr">{decorErr}</div>}
      {!decorData && !decorErr && (
        <div className="fusebox__checking">Reading the décor circuit…</div>
      )}

      {decorData && themeOpen === null && (
        <>
          <div className="fusebox__seclabel">Wearing</div>
          {(() => {
            const worn = decorData.versions.find((v) => v.is_active);
            return (
              <div className="fusebox__keyrow">
                <div className="fusebox__keymain">
                  <span
                    className={`fusebox__keydot ${worn ? 'fusebox__keydot--set' : ''}`}
                    title={worn ? 'A theme is active' : 'Neutral default'}
                  />
                  <div className="fusebox__keyid">
                    <span className="fusebox__keyname">
                      {worn ? worn.name : 'Neutral default'}
                      {worn && <span className="fusebox__activetag">ACTIVE</span>}
                    </span>
                    <span className="fusebox__keyconsumer">
                      {worn
                        ? `version of ${decorWhen(worn.created_at)}${worn.note ? ` · ${worn.note}` : ''}`
                        : 'no theme active — the compiled-in primed wall'}
                    </span>
                  </div>
                  {worn && (
                    <div className="fusebox__keyactions">
                      {confirmNeutral ? (
                        <>
                          <button
                            className="fusebox__keybtn"
                            onClick={() => setConfirmNeutral(false)}
                          >
                            Keep it
                          </button>
                          <button
                            className="fusebox__keybtn fusebox__keybtn--primary"
                            disabled={decorBusy}
                            onClick={wearNeutral}
                          >
                            Yes — bare walls
                          </button>
                        </>
                      ) : (
                        <button
                          className="fusebox__keybtn"
                          onClick={() => setConfirmNeutral(true)}
                        >
                          Wear neutral
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          <div className="fusebox__seclabel">Themes</div>
          {[...new Set(decorData.versions.map((v) => v.name))].map((name) => {
            const of = decorData.versions.filter((v) => v.name === name);
            const isWorn = of.some((v) => v.is_active);
            return (
              <div key={name} className="fusebox__keyrow">
                <div className="fusebox__keymain">
                  <span
                    className={`fusebox__keydot ${isWorn ? 'fusebox__keydot--set' : ''}`}
                  />
                  <div className="fusebox__keyid">
                    <span className="fusebox__keyname">
                      {name}
                      {isWorn && <span className="fusebox__activetag">ACTIVE</span>}
                    </span>
                    <span className="fusebox__keyconsumer">
                      {of.length} version{of.length === 1 ? '' : 's'} · newest{' '}
                      {decorWhen(of[0].created_at)}
                    </span>
                  </div>
                  <div className="fusebox__keyactions">
                    {!isWorn && (
                      <button
                        className="fusebox__keybtn"
                        disabled={decorBusy}
                        onClick={() => wearDecorVersion(of[0].id)}
                      >
                        Wear
                      </button>
                    )}
                    <button
                      className="fusebox__keybtn fusebox__keybtn--primary"
                      onClick={() => openDecorTheme(name)}
                    >
                      Open
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          {decorData.versions.length === 0 && (
            <div className="fusebox__keyconsumer">
              No themes yet — the house wears the neutral default. Add one, or paste a
              token file into a new theme.
            </div>
          )}

          <div className="fusebox__saverow">
            <button className="fusebox__keybtn fusebox__keybtn--primary" onClick={newDecorTheme}>
              + New theme
            </button>
          </div>

          <div className="fusebox__seclabel">Deploy-bound, honestly</div>
          <div className="fusebox__dnotes">
            <div>
              These cannot follow a runtime theme change — they apply on the next deploy,
              or are deliberately outside the theme:
            </div>
            <ul>
              <li>
                PWA manifest colours (launch splash, install-time status bar) — baked at
                build; a themed install wears the neutral splash until a deploy.
              </li>
              <li>Launcher icons, favicons and the app logo — brand artwork, not tokens.</li>
              <li>
                The login page and the connector gate page — outside the theme by house
                rule (auth stays untouched).
              </li>
              {pinned}
              <li>Notion option pills — an external system's palette, kept recognisable.</li>
              {KEEPS_ITS_COLOURS.map((k) => (
                <li key={k}>{k}</li>
              ))}
            </ul>
          </div>
        </>
      )}

      {decorData && themeOpen !== null && (
        <>
          <div className="fusebox__seclabel">Theme</div>
          <div className="fusebox__saverow">
            <Labelled as="Theme name (a new name starts a new theme)">
              <input
                className="fusebox__keyinput"
                value={decorName}
                onChange={(e) => setDecorName(e.target.value)}
              />
            </Labelled>
            <button
              className="fusebox__keybtn"
              onClick={() =>
                decorPreviewing === 'draft' ? exitDecorPreview() : previewDecorDraft()
              }
            >
              {decorPreviewing === 'draft' ? 'Exit preview' : 'Preview draft'}
            </button>
          </div>

          {/* Live swatch strip — the draft, worn by a miniature room. */}
          {(() => {
            const get = (key: string, side: 'dark' | 'light' = 'dark') => {
              const slot = decorData.registry.colors.find((s) => s.key === key);
              return slot ? decorResolved(slot)[side] : '#000000';
            };
            return (
              <div
                className="fusebox__dstrip"
                style={{ background: get('bg'), borderColor: get('bd') }}
              >
                <div
                  className="fusebox__dstripcard"
                  style={{ background: get('surface'), borderColor: get('bd') }}
                >
                  <span style={{ color: get('tx') }}>Primary text</span>
                  <span style={{ color: get('tx2') }}>secondary</span>
                  <span style={{ color: get('tx3') }}>muted</span>
                </div>
                <span className="fusebox__dchip" style={{ background: get('teal'), color: get('pure') }}>
                  primary
                </span>
                <span
                  className="fusebox__dchip"
                  style={{ background: get('teal-300'), color: get('teal-ink') }}
                >
                  chip
                </span>
                <span className="fusebox__dchip" style={{ background: get('bronze'), color: get('bronze-ink') }}>
                  warm
                </span>
                <span style={{ color: get('sage') }}>sage</span>
                <span style={{ color: get('red') }}>alarm</span>
                <span style={{ color: get('amber') }}>warn</span>
              </div>
            );
          })()}

          <div className="fusebox__seclabel">Type</div>
          <div className="fusebox__voicerow">
            {decorData.registry.fonts.map((f) => (
              <label key={f.key} className="fusebox__dfont">
                <span className="fusebox__keyconsumer">
                  {f.label} <span className="fusebox__dslotkey">--{f.key}</span>
                </span>
                <select
                  className="fusebox__keyinput"
                  value={decorDraft.fonts[f.key] ?? ''}
                  onChange={(e) =>
                    setDecorDraft((d) => {
                      const fonts = { ...d.fonts };
                      if (e.target.value) fonts[f.key] = e.target.value;
                      else delete fonts[f.key];
                      return { ...d, fonts };
                    })
                  }
                >
                  <option value="">neutral ({f.neutral})</option>
                  {decorData.registry.font_options.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.key}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          {[...new Set(decorData.registry.colors.map((s) => s.group))].map((group) => (
            <div key={group}>
              <div className="fusebox__seclabel">{group}</div>
              {decorData.registry.colors
                .filter((s) => s.group === group)
                .map((slot) => {
                  const worn = decorResolved(slot);
                  const isSet = slot.key in decorDraft.colors;
                  return (
                    <div key={slot.key} className="fusebox__dslot">
                      <div className="fusebox__keyid">
                        <span className="fusebox__keyname">{slot.label}</span>
                        <span className="fusebox__keyconsumer">
                          <span className="fusebox__dslotkey">--{slot.key}</span>
                          {!isSet && ' · wears neutral'}
                        </span>
                      </div>
                      <label className="fusebox__dside">
                        <span>dark</span>
                        <input
                          type="color"
                          value={worn.dark}
                          onChange={(e) => setDecorSlot(slot, 'dark', e.target.value.toUpperCase())}
                        />
                        <span className="fusebox__dhex">{worn.dark}</span>
                      </label>
                      <label className="fusebox__dside">
                        <span>light</span>
                        <input
                          type="color"
                          value={worn.light}
                          onChange={(e) => setDecorSlot(slot, 'light', e.target.value.toUpperCase())}
                        />
                        <span className="fusebox__dhex">{worn.light}</span>
                      </label>
                      {isSet && (
                        <button
                          className="fusebox__keybtn"
                          title="Clear — fall back to neutral"
                          onClick={() => clearDecorSlot(slot.key)}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
            </div>
          ))}

          <div className="fusebox__saverow">
            <Labelled as="Note about this version (optional)">
              <input
                className="fusebox__keyinput"
                placeholder="Why this change"
                value={decorNote}
                onChange={(e) => setDecorNote(e.target.value)}
              />
            </Labelled>
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={decorBusy || !decorName.trim()}
              onClick={saveDecor}
            >
              {decorBusy ? 'Working…' : 'Save as new version'}
            </button>
          </div>
          {decorMsg && (
            <div className={`fusebox__keynote ${decorMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
              {decorMsg.text}
            </div>
          )}

          <div className="fusebox__seclabel">Import — paste a token file</div>
          <textarea
            className="fusebox__editor fusebox__dimport"
            placeholder={
              ':root-style CSS custom properties (a design-system token file is already this shape). Nothing applies until you confirm the mapping, and nothing is stored until you save.'
            }
            spellCheck={false}
            value={decorImportText}
            onChange={(e) => setDecorImportText(e.target.value)}
          />
          <div className="fusebox__saverow">
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={decorBusy || !decorImportText.trim()}
              onClick={parseDecorPaste}
            >
              Read the paste
            </button>
          </div>
          {decorImportReport && (
            <div className="fusebox__dreport">
              <div className="fusebox__keyconsumer">
                Recognised {Object.keys(decorImportReport.colors).length} colour slot
                {Object.keys(decorImportReport.colors).length === 1 ? '' : 's'} and{' '}
                {Object.keys(decorImportReport.fonts).length} font pick
                {Object.keys(decorImportReport.fonts).length === 1 ? '' : 's'}
                {decorImportReport.modes === 'single' &&
                  ' — one mode in the paste, filling both light and dark'}
                .
              </div>
              {Object.entries(decorImportReport.colors).map(([key, v]) => (
                <div key={key} className="fusebox__dmaprow">
                  <span className="fusebox__dswatch" style={{ background: v.dark }} />
                  <span className="fusebox__dswatch" style={{ background: v.light }} />
                  <span className="fusebox__dslotkey">--{key}</span>
                  <span className="fusebox__keyconsumer">← {v.source}</span>
                </div>
              ))}
              {Object.entries(decorImportReport.fonts).map(([key, v]) => (
                <div key={key} className="fusebox__dmaprow">
                  <i className="ti ti-typography" aria-hidden="true" />
                  <span className="fusebox__dslotkey">--{key}</span>
                  <span className="fusebox__keyconsumer">
                    ← {v.source} → {v.pick}
                  </span>
                </div>
              ))}
              {decorImportReport.unmapped.length > 0 && (
                <div className="fusebox__keyconsumer">
                  Nothing recognised for: {decorImportReport.unmapped.join(', ')}
                </div>
              )}
              {decorImportReport.unfilled.length > 0 && (
                <div className="fusebox__keyconsumer">
                  Wearing neutral (not in the paste):{' '}
                  {decorImportReport.unfilled.map((k: string) => `--${k}`).join(', ')}
                </div>
              )}
              <div className="fusebox__saverow">
                <button className="fusebox__keybtn" onClick={() => setDecorImportReport(null)}>
                  Discard
                </button>
                <button
                  className="fusebox__keybtn fusebox__keybtn--primary"
                  onClick={applyDecorImport}
                >
                  Apply mapping to draft
                </button>
              </div>
            </div>
          )}

          {themeOpen !== '' && (
            <>
              <div className="fusebox__seclabel">Versions</div>
              {decorData.versions
                .filter((v) => v.name === themeOpen)
                .map((v) => (
                  <div key={v.id} className="fusebox__keyrow">
                    <div className="fusebox__keymain">
                      <span
                        className={`fusebox__keydot ${v.is_active ? 'fusebox__keydot--set' : ''}`}
                        title={v.is_active ? 'The house wears this version' : 'History'}
                      />
                      <div className="fusebox__keyid">
                        <span className="fusebox__keyname">
                          {decorWhen(v.created_at)}
                          {v.is_active && <span className="fusebox__activetag">ACTIVE</span>}
                        </span>
                        <span className="fusebox__keyconsumer">{v.note ?? 'no note'}</span>
                      </div>
                      <div className="fusebox__keyactions">
                        <button
                          className="fusebox__keybtn"
                          onClick={() => previewDecorVersion(v.id)}
                        >
                          {decorPreviewing === v.id ? 'Hide' : 'Preview'}
                        </button>
                        {!v.is_active && (
                          <button
                            className="fusebox__keybtn fusebox__keybtn--primary"
                            disabled={decorBusy}
                            onClick={() => wearDecorVersion(v.id)}
                          >
                            Restore
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
            </>
          )}

          <div className="fusebox__foot">
            Every save is a new version; restore is one click; history is kept. A missing
            slot wears the neutral default — a bad paste can never brick the walls.
          </div>
        </>
      )}

      {decorMsg && themeOpen === null && (
        <div className={`fusebox__keynote ${decorMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
          {decorMsg.text}
        </div>
      )}
    </div>
  );
}
