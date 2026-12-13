import { useRef } from 'react';
import { ORIGIN_LABEL, extOf, fileUrl, madeAt, type ImageRow, type ModelSpec, type Reference } from './rows';
import type { ImageEdit } from './useImageEdit';

const SWIPE_MIN_PX = 50;

/** Where this picture sits in the grid's list. `index` is -1 for one opened on its own, from a link. */
export type DetailNav = { index: number; total: number; hasMore: boolean; hasPrev: boolean; hasNext: boolean; canNext: boolean; loadingMore: boolean };

/** The open picture: the image, its prompt, its details, and what can be done with it. */
export function ImageDetail({ row, nav, edit, models, references, sourceLabel: SOURCE_LABEL, dayFmt, onClose, onPrev, onNext, onFavourite, onUsePrompt, onUseSettings }: {
  row: ImageRow;
  nav: DetailNav;
  edit: ImageEdit;
  models: ModelSpec[];
  references: Reference[];
  sourceLabel: Record<ImageRow['source'], string>;
  dayFmt: Intl.DateTimeFormat;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onFavourite: () => void;
  onUsePrompt: () => void;
  onUseSettings: () => void;
}) {
  const { armedDelete, armDelete, copied, copyText, editing, setEditing, startEdit, saveEdit, editError, saving } = edit;
  const characters = references.filter((r) => r.kind === 'character');
  const touchRef = useRef<{ x: number; y: number } | null>(null);

  // Swipe on the image: a clear horizontal flick steps; vertical scrolls as normal.
  function onTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    touchRef.current = { x: t.clientX, y: t.clientY };
  }
  function onTouchEnd(e: React.TouchEvent) {
    const start = touchRef.current;
    touchRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx < 0) onNext();
    else onPrev();
  }

  const refs = (row.reference_images ?? []).map((r) => r.slug);
  const made = new Date(madeAt(row));
  const imported = row.source === 'import';
  const subjectName = (slug: string) => characters.find((c) => c.slug === slug)?.display_name ?? slug;
  const params = row.generation_params && Object.keys(row.generation_params).length ? row.generation_params : null;
  // A second prompt box only when it says something the first doesn't
  // (Cadence's "composed" prompt is often the prompt again).
  const flat = (t: string | null) => (t ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const showRendered = !!row.prompt_rendered && flat(row.prompt_rendered) !== flat(row.prompt_raw);
  // The Details line says each thing once: no model that just repeats the
  // origin ("Sora … sora"), no tag that's just the aspect ratio.
  const originLabel = ORIGIN_LABEL[row.origin] ?? row.origin;
  const modelLabel = models.find((m) => m.id === row.model)?.label ?? row.model;
  const showModel =
    row.model !== 'unknown' && ![row.origin, originLabel].some((o) => o.toLowerCase() === row.model.toLowerCase());
  const tags = (row.tags ?? []).filter((t) => t !== row.aspect_ratio && !/^\d+(\.\d+)?:\d+(\.\d+)?$/.test(t));
  return (
    <div className="gal-detail">
      <div className="gal-detail__top">
        <button className="gal-detail__back" onClick={onClose}>
          <i className="ti ti-arrow-left" aria-hidden="true" /> Gallery
        </button>
        {nav.index >= 0 && (
          <span className="gal-detail__count">
            {nav.index + 1} of {nav.total}
            {nav.hasMore ? '+' : ''}
          </span>
        )}
      </div>

      {row.title && <div className="gal-detail__title">{row.title}</div>}

      <div className="gal-detail__imgwrap" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {row.storage_path && (
          <img key={row.id} src={fileUrl(row.storage_path)} alt={(row.title ?? row.prompt_raw).slice(0, 80)} />
        )}
        {nav.index >= 0 && (
          <>
            <button
              className="gal-nav gal-nav--prev"
              aria-label="Previous image"
              disabled={!nav.hasPrev}
              onClick={onPrev}
            >
              <i className="ti ti-chevron-left" aria-hidden="true" />
            </button>
            <button
              className="gal-nav gal-nav--next"
              aria-label="Next image"
              disabled={!nav.canNext || (nav.loadingMore && !nav.hasNext)}
              onClick={onNext}
            >
              <i className={`ti ${nav.loadingMore && !nav.hasNext ? 'ti-loader-2' : 'ti-chevron-right'}`} aria-hidden="true" />
            </button>
          </>
        )}
      </div>

      <div className="gal-detail__actions">
        <button onClick={onFavourite}>
          <i
            className={`ti ti-heart ${row.favourite ? 'gal-fav--on' : ''}`}
            aria-hidden="true"
          />
          {row.favourite ? 'Loved' : 'Love it'}
        </button>
        {row.storage_path && (
          <a href={fileUrl(row.storage_path)} download={`${row.id}.${extOf(row.storage_path)}`}>
            <i className="ti ti-download" aria-hidden="true" /> Download
          </a>
        )}
        {row.prompt_known && (
          <button
            onClick={onUsePrompt}
          >
            <i className="ti ti-pencil" aria-hidden="true" /> Use prompt
          </button>
        )}
        {!imported && (
          <button onClick={onUseSettings}>
            <i className="ti ti-adjustments" aria-hidden="true" /> Use settings
          </button>
        )}
        {!editing && (
          <button onClick={() => startEdit(row)}>
            <i className="ti ti-edit" aria-hidden="true" /> Edit
          </button>
        )}
      </div>

      {editing ? (
        <div className="gal-card gal-edit">
          <label className="gal-edit__field">
            <span className="gal-card__label">Title</span>
            <input
              value={editing.title}
              maxLength={200}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
            />
          </label>
          {imported && (
            <label className="gal-edit__field">
              <span className="gal-card__label">Prompt</span>
              <textarea
                rows={4}
                maxLength={4096}
                placeholder="What was this made from?"
                value={editing.prompt_raw}
                onChange={(e) => setEditing({ ...editing, prompt_raw: e.target.value })}
              />
            </label>
          )}
          <label className="gal-edit__field">
            <span className="gal-card__label">Prompt by</span>
            <input
              value={editing.prompt_author}
              maxLength={200}
              placeholder="Who wrote the prompt"
              onChange={(e) => setEditing({ ...editing, prompt_author: e.target.value })}
            />
          </label>
          {characters.length > 0 && (
            <div className="gal-edit__field">
              <span className="gal-card__label">Who's in it</span>
              <div className="gal-chips">
                {characters.map((c) => {
                  const on = editing.subjects.includes(c.slug);
                  return (
                    <button
                      key={c.slug}
                      className={`gal-chip ${on ? 'gal-chip--on' : ''}`}
                      onClick={() =>
                        setEditing({
                          ...editing,
                          subjects: on
                            ? editing.subjects.filter((x) => x !== c.slug)
                            : [...editing.subjects, c.slug],
                        })
                      }
                    >
                      <i className="ti ti-user" aria-hidden="true" /> {c.display_name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <label className="gal-edit__field">
            <span className="gal-card__label">Tags</span>
            <input
              value={editing.tags}
              placeholder="comma, separated"
              onChange={(e) => setEditing({ ...editing, tags: e.target.value })}
            />
          </label>
          <div className="gal-composer__row">
            <button className="gal-clear" onClick={() => setEditing(null)} disabled={saving}>
              Cancel
            </button>
            <button className="gal-generate" onClick={() => void saveEdit(row)} disabled={saving}>
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
          {editError && <div className="gal-composer__err">{editError}</div>}
        </div>
      ) : (
        <div className="gal-card">
          {row.prompt_known ? (
            <>
              <div className="gal-card__head">
                <div className="gal-card__label">
                  Prompt{row.path === 'authored' ? ' (before Polish)' : ''}
                  {row.prompt_author ? ` · by ${row.prompt_author}` : ''}
                </div>
                <button
                  className="gal-copy"
                  aria-label="Copy prompt"
                  onClick={() => copyText('raw', row.prompt_raw)}
                >
                  <i className={`ti ${copied === 'raw' ? 'ti-check' : 'ti-copy'}`} aria-hidden="true" />
                  {copied === 'raw' ? 'copied' : 'copy'}
                </button>
              </div>
              <div className="gal-card__body">{row.prompt_raw}</div>
            </>
          ) : (
            <button className="gal-unknown" onClick={() => startEdit(row)}>
              <i className="ti ti-help-circle" aria-hidden="true" />
              Prompt unknown — add it
            </button>
          )}
          {showRendered && (
            <>
              <div className="gal-card__head">
                <div className="gal-card__label">
                  {imported ? 'Composed — what the generator received' : 'Polished — what getimg received'}
                </div>
                <button
                  className="gal-copy"
                  aria-label="Copy polished prompt"
                  onClick={() => copyText('rendered', row.prompt_rendered!)}
                >
                  <i className={`ti ${copied === 'rendered' ? 'ti-check' : 'ti-copy'}`} aria-hidden="true" />
                  {copied === 'rendered' ? 'copied' : 'copy'}
                </button>
              </div>
              <div className="gal-card__body gal-card__body--muted">{row.prompt_rendered}</div>
            </>
          )}
        </div>
      )}

      <div className="gal-card">
        <div className="gal-card__label">Details</div>
        <div className="gal-meta">
          <span>{originLabel}</span>
          <span>by {SOURCE_LABEL[row.source]}</span>
          {showModel && <span>{modelLabel}</span>}
          {row.aspect_ratio && <span>{row.aspect_ratio}</span>}
          {row.resolution && <span>{row.resolution}</span>}
          {row.width && row.height && <span>{row.width}×{row.height}</span>}
          {row.cost !== null && <span>${Number(row.cost).toFixed(3)}</span>}
          <span>{imported ? 'made ' : ''}{dayFmt.format(made)}</span>
          {row.subjects?.length > 0 && <span>with {row.subjects.map(subjectName).join(' & ')}</span>}
          {refs.length > 0 && <span>refs: {refs.join(', ')}</span>}
          {tags.length > 0 && <span>#{tags.join(' #')}</span>}
        </div>
        {row.oneoff_reference?.path && (
          <div className="gal-oneoff gal-oneoff--detail">
            <a href={fileUrl(row.oneoff_reference.path)} target="_blank" rel="noreferrer">
              <img src={fileUrl(row.oneoff_reference.path)} alt="One-off reference" loading="lazy" />
            </a>
            <span>
              One-off reference{row.oneoff_reference.note ? ` · ${row.oneoff_reference.note}` : ''}
            </span>
          </div>
        )}
        {params && (
          <details className="gal-params">
            <summary>Generation settings</summary>
            <div className="gal-meta">
              {Object.entries(params).map(([k, v]) => (
                <span key={k}>
                  {k}: {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                </span>
              ))}
            </div>
          </details>
        )}
      </div>

      {row.notes && (
        <div className="gal-card">
          <div className="gal-card__label">Notes</div>
          <div className="gal-card__body gal-card__body--muted">{row.notes}</div>
        </div>
      )}

      <button
        className={`gal-delete ${armedDelete ? 'gal-delete--armed' : ''}`}
        onClick={() => armDelete(row.id)}
      >
        <i className="ti ti-trash" aria-hidden="true" />
        {armedDelete ? 'Sure? Gone for good' : 'Delete'}
      </button>
    </div>
  );
}
