import { useCallback, useEffect, useState } from 'react';
import type { Origin } from './rows';

export const PAGE_SIZE = 100;
const SEARCH_DEBOUNCE_MS = 350;

export type SortKey = 'created_at' | 'cost' | 'resolution';

// ── The toolbar: search + sort + filters, all SERVER-side ─────────────────
// (Thu's own known limitation was client-side filtering over loaded rows —
// her handover says move it into the query; we start there.)
export function useToolbar() {
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<SortKey>('created_at');
  const [dirAsc, setDirAsc] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [fSource, setFSource] = useState<string | null>(null);
  const [fModel, setFModel] = useState<string | null>(null);
  const [fRatio, setFRatio] = useState<string | null>(null);
  const [fRef, setFRef] = useState<string | null>(null);
  const [fFav, setFFav] = useState(false);
  const [fOrigin, setFOrigin] = useState<Origin | null>(null);
  const [fSubjects, setFSubjects] = useState<string[]>([]);

  useEffect(() => {
    const t = window.setTimeout(() => setQ(qInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [qInput]);

  const anyFilter = !!fSource || !!fModel || !!fRatio || !!fRef || fFav || !!fOrigin || fSubjects.length > 0;
  const toolbarActive = !!q || sort !== 'created_at' || dirAsc || anyFilter;
  // One string capturing the whole toolbar state — refresh keys off it.
  const filterKey = [q, sort, dirAsc ? 'asc' : 'desc', fSource, fModel, fRatio, fRef, fFav, fOrigin, fSubjects.join('+')]
    .map((v) => String(v ?? ''))
    .join('|');

  const listPath = useCallback(
    (offset: number) => {
      const p = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (offset) p.set('offset', String(offset));
      if (q) p.set('q', q);
      if (sort !== 'created_at') p.set('sort', sort);
      if (dirAsc) p.set('dir', 'asc');
      if (fSource) p.set('source', fSource);
      if (fModel) p.set('model', fModel);
      if (fRatio) p.set('aspect_ratio', fRatio);
      if (fRef) p.set('ref', fRef);
      if (fFav) p.set('favourite', 'true');
      if (fOrigin) p.set('origin', fOrigin);
      for (const s of fSubjects) p.append('subject', s);
      return `/gallery/images?${p.toString()}`;
    },
    [q, sort, dirAsc, fSource, fModel, fRatio, fRef, fFav, fOrigin, fSubjects],
  );

  return {
    qInput, setQInput, sort, setSort, dirAsc, setDirAsc, filtersOpen, setFiltersOpen,
    fSource, setFSource, fModel, setFModel, fRatio, setFRatio, fRef, setFRef, fFav, setFFav, fOrigin, setFOrigin, fSubjects, setFSubjects,
    anyFilter, toolbarActive, filterKey, listPath,
  };
}

export type ToolbarState = ReturnType<typeof useToolbar>;
