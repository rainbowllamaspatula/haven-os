import { useRef } from 'react';
import type { ModelSpec, Reference } from './rows';
import type { OneoffPicker } from './picker';
import type { ComposerState } from './useComposer';

/** Where a picture is asked for. Collapsible, so the grid gets the room when she's browsing. */
export function Composer({ composer, models, references, usePicker }: { composer: ComposerState; models: ModelSpec[]; references: Reference[]; usePicker: OneoffPicker }) {
  const {
    prompt, setPrompt, polish, setPolish, model, pickModel, aspect, setAspect, resolution, setResolution,
    selRefs, toggleRef, oneoff, setOneoff, oneoffBlocked, attachOneoff, attachFrom,
    composeError, generating, generate, clearComposer, composerFolded, toggleComposer,
  } = composer;
  const picker = usePicker(attachFrom);
  const oneoffInputRef = useRef<HTMLInputElement>(null);
  const characters = references.filter((r) => r.kind === 'character');
  const locations = references.filter((r) => r.kind === 'location');
  return (
    <div className="gal-composer">
      <button
        className="gal-fold"
        aria-expanded={!composerFolded}
        onClick={toggleComposer}
      >
        <span className="gal-fold__name">
          <i className="ti ti-brush" aria-hidden="true" /> Composer
        </span>
        <span className="gal-fold__meta">
          {composerFolded && model
            ? `${model.label} · ${aspect} · ${resolution} · Polish ${polish ? 'on' : 'off'}`
            : ''}
          <i
            className={`ti ${composerFolded ? 'ti-chevron-right' : 'ti-chevron-down'}`}
            aria-hidden="true"
          />
        </span>
      </button>
      {!composerFolded && (
      <>
      <textarea
        className="gal-composer__text"
        placeholder="What shall we make?"
        value={prompt}
        rows={3}
        maxLength={4096}
        onChange={(e) => setPrompt(e.target.value)}
        onPaste={(e) => {
          // A pasted image becomes the one-off reference; text pastes as normal.
          const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'));
          if (file) {
            e.preventDefault();
            void attachOneoff(file);
          }
        }}
      />

      {models.length > 1 && (
        <div className="gal-opt">
          <span className="gal-opt__label">Model</span>
          <div className="gal-chips">
            {models.map((m) => (
              <button
                key={m.id}
                className={`gal-chip ${model?.id === m.id ? 'gal-chip--on' : ''}`}
                onClick={() => pickModel(m)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {model && (
        <>
          <div className="gal-opt">
            <span className="gal-opt__label">Ratio</span>
            <div className="gal-chips">
              {model.aspectRatios.map((a) => (
                <button
                  key={a}
                  className={`gal-chip ${aspect === a ? 'gal-chip--on' : ''}`}
                  onClick={() => setAspect(a)}
                >
                  {a}
                </button>
              ))}
            </div>
          </div>
          <div className="gal-opt">
            <span className="gal-opt__label">Size</span>
            <div className="gal-chips">
              {model.resolutions.map((r) => (
                <button
                  key={r}
                  className={`gal-chip ${resolution === r ? 'gal-chip--on' : ''}`}
                  onClick={() => setResolution(r)}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      {references.length > 0 && model && model.maxRefs > 0 && (
        <div className="gal-opt">
          <span className="gal-opt__label">Refs</span>
          <div className="gal-chips">
            {[...characters, ...locations].map((r) => (
              <button
                key={r.slug}
                className={`gal-chip ${selRefs.includes(r.slug) ? 'gal-chip--on' : ''}`}
                onClick={() => toggleRef(r.slug)}
              >
                <i
                  className={`ti ${r.kind === 'character' ? 'ti-user' : 'ti-home'}`}
                  aria-hidden="true"
                />{' '}
                {r.display_name}
              </button>
            ))}
          </div>
        </div>
      )}

      {model && (model.maxRefs > 0 || oneoff) && (
        <div className="gal-opt">
          <span className="gal-opt__label">One-off</span>
          <div className="gal-chips">
            {oneoff ? (
              <div className={`gal-oneoff ${oneoff.status === 'error' ? 'gal-oneoff--error' : ''}`}>
                <img src={oneoff.previewUrl} alt="One-off reference" />
                <span>
                  {oneoff.status === 'uploading'
                    ? 'Uploading…'
                    : oneoff.status === 'error'
                      ? `Didn't upload: ${oneoff.error}`
                      : oneoff.note
                        ? `This generation only · ${oneoff.note}`
                        : 'This generation only'}
                </span>
                <button aria-label="Remove the one-off reference" onClick={() => setOneoff(null)}>
                  <i className="ti ti-x" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <>
                <button className="gal-chip" onClick={() => oneoffInputRef.current?.click()}>
                  <i className="ti ti-photo-plus" aria-hidden="true" /> Add image
                </button>
                {picker.chip}
              </>
            )}
            <input
              ref={oneoffInputRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                void attachOneoff(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
          {!oneoff && picker.panel}
        </div>
      )}
      {oneoffBlocked && (
        <div className="gal-composer__hint">
          {model!.label} can't take reference images. Pick another model, or remove the one-off.
        </div>
      )}

      <div className="gal-composer__row">
        <button
          className="gal-clear"
          aria-label="Clear the composer"
          disabled={!prompt && selRefs.length === 0 && !polish && !oneoff}
          onClick={clearComposer}
        >
          <i className="ti ti-eraser" aria-hidden="true" />
          Clear
        </button>
        {/* Polish — the fence, visible. Off = your words verbatim. */}
        <button
          className={`gal-polish ${polish ? 'gal-polish--on' : ''}`}
          aria-pressed={polish}
          onClick={() => setPolish((p) => !p)}
        >
          <i className="ti ti-wand" aria-hidden="true" />
          Polish {polish ? 'on' : 'off'}
        </button>
        <button
          className="gal-generate"
          disabled={generating || !prompt.trim() || (!!oneoff && oneoff.status !== 'ready') || oneoffBlocked}
          onClick={() => void generate()}
        >
          {generating ? 'Starting…' : 'Generate'}
        </button>
      </div>
      {polish && (
        <div className="gal-composer__hint">
          Polish rewrites your prompt through the render pass — refs picked above ride along.
        </div>
      )}
      {composeError && <div className="gal-composer__err">{composeError}</div>}
      </>
      )}
    </div>
  );
}
