import { HAS_IMPORTS, ORIGIN_LABEL, type ImageRow, type ModelSpec, type Reference } from './rows';
import type { SortKey, ToolbarState } from './useToolbar';

const SORT_LABEL: Record<SortKey, string> = {
  created_at: 'Date',
  cost: 'Cost',
  resolution: 'Size',
};

/** Search, sort and filters. The query does the work (useToolbar.ts). */
export function Toolbar({ toolbar, models, references, sourceLabel: SOURCE_LABEL }: {
  toolbar: ToolbarState;
  models: ModelSpec[];
  references: Reference[];
  sourceLabel: Record<ImageRow['source'], string>;
}) {
  const {
    qInput, setQInput, sort, setSort, dirAsc, setDirAsc, filtersOpen, setFiltersOpen,
    fSource, setFSource, fModel, setFModel, fRatio, setFRatio, fRef, setFRef, fFav, setFFav, fOrigin, setFOrigin, fSubjects, setFSubjects,
    anyFilter,
  } = toolbar;
  const characters = references.filter((r) => r.kind === 'character');
  return (
    <div className="gal-toolbar">
      <div className="gal-search">
        <i className="ti ti-search" aria-hidden="true" />
        <input
          value={qInput}
          placeholder="Search prompts"
          onChange={(e) => setQInput(e.target.value)}
        />
        {qInput && (
          <button aria-label="Clear search" onClick={() => setQInput('')}>
            <i className="ti ti-x" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="gal-sortrow">
        {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
          <button
            key={k}
            className={`gal-chip ${sort === k ? 'gal-chip--on' : ''}`}
            onClick={() => {
              if (sort === k) setDirAsc((d) => !d);
              else {
                setSort(k);
                setDirAsc(false);
              }
            }}
          >
            {SORT_LABEL[k]}
            {sort === k && (
              <i className={`ti ${dirAsc ? 'ti-arrow-up' : 'ti-arrow-down'}`} aria-hidden="true" />
            )}
          </button>
        ))}
        <button
          className={`gal-chip gal-chip--filters ${filtersOpen || anyFilter ? 'gal-chip--on' : ''}`}
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((o) => !o)}
        >
          <i className="ti ti-filter" aria-hidden="true" /> Filters
        </button>
      </div>
      {filtersOpen && (
        <div className="gal-filters">
          {HAS_IMPORTS && (
            <div className="gal-opt">
              <span className="gal-opt__label">From</span>
              <div className="gal-chips">
                {Object.keys(ORIGIN_LABEL).map((o) => (
                  <button
                    key={o}
                    className={`gal-chip ${fOrigin === o ? 'gal-chip--on' : ''}`}
                    onClick={() => setFOrigin((v) => (v === o ? null : o))}
                  >
                    {ORIGIN_LABEL[o]}
                  </button>
                ))}
              </div>
            </div>
          )}
          {characters.length > 0 && (
            <div className="gal-opt">
              <span className="gal-opt__label">With</span>
              <div className="gal-chips">
                {characters.map((c) => (
                  <button
                    key={c.slug}
                    className={`gal-chip ${fSubjects.includes(c.slug) ? 'gal-chip--on' : ''}`}
                    onClick={() =>
                      setFSubjects((v) => (v.includes(c.slug) ? v.filter((x) => x !== c.slug) : [...v, c.slug]))
                    }
                  >
                    {c.display_name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="gal-opt">
            <span className="gal-opt__label">By</span>
            <div className="gal-chips">
              {(['elle', 'vosjay', 'chatjay', ...(HAS_IMPORTS ? (['import'] as const) : [])] as const).map((s) => (
                <button
                  key={s}
                  className={`gal-chip ${fSource === s ? 'gal-chip--on' : ''}`}
                  onClick={() => setFSource((v) => (v === s ? null : s))}
                >
                  {SOURCE_LABEL[s]}
                </button>
              ))}
              <button
                className={`gal-chip ${fFav ? 'gal-chip--on' : ''}`}
                onClick={() => setFFav((v) => !v)}
              >
                <i className="ti ti-heart" aria-hidden="true" /> Loved
              </button>
            </div>
          </div>
          {models.length > 1 && (
            <div className="gal-opt">
              <span className="gal-opt__label">Model</span>
              <div className="gal-chips">
                {models.map((m) => (
                  <button
                    key={m.id}
                    className={`gal-chip ${fModel === m.id ? 'gal-chip--on' : ''}`}
                    onClick={() => setFModel((v) => (v === m.id ? null : m.id))}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="gal-opt">
            <span className="gal-opt__label">Ratio</span>
            <div className="gal-chips">
              {[...new Set(models.flatMap((m) => m.aspectRatios))].map((a) => (
                <button
                  key={a}
                  className={`gal-chip ${fRatio === a ? 'gal-chip--on' : ''}`}
                  onClick={() => setFRatio((v) => (v === a ? null : a))}
                >
                  {a}
                </button>
              ))}
            </div>
          </div>
          {references.length > 0 && (
            <div className="gal-opt">
              <span className="gal-opt__label">Refs</span>
              <div className="gal-chips">
                {references.map((r) => (
                  <button
                    key={r.slug}
                    className={`gal-chip ${fRef === r.slug ? 'gal-chip--on' : ''}`}
                    onClick={() => setFRef((v) => (v === r.slug ? null : r.slug))}
                  >
                    {r.display_name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
