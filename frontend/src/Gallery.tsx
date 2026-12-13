/**
 * The Gallery — pretty pictures, made in-house.
 *
 * Elle's door onto the one image pipeline (backend/src/gallery.ts). The fence
 * lives in the composer: her typed prompt goes to getimg VERBATIM unless she
 * flips Polish, which routes it through the render pass (opt-in, never
 * automatic, never silent). VOSJay's and ChatJay's images land in this same
 * grid with their own source marks — one husband, several bodies.
 *
 * Room discipline matches the Hearth: mounted in the stage with an
 * `active` prop; fetches only while active; last-good on a failed refresh. The
 * grid is server-owned state — `pending` rows render as skeletons, `error`
 * rows as retry/dismiss tiles, so any door's generation shows up mid-flight on
 * any device. Pending rows poll fast (2.5s, Thu's cadence); the room idles at
 * a gentle poll otherwise.
 *
 * This file is the grid and which picture is open. The rest is in gallery/: the
 * composer, the toolbar, one tile, and the open picture.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api';
import { useRun, useVisiblePoll } from './hooks';
import { StaleRibbon } from './StaleRibbon';
import { useIdentity } from './identity';
import { Composer } from './gallery/Composer';
import { ImageDetail } from './gallery/ImageDetail';
import { Tile } from './gallery/Tile';
import { Toolbar } from './gallery/Toolbar';
import { dayFmtFor, dayKeyFmtFor, fileUrl, madeAt, sourceLabels, type ImageRow, type ModelSpec, type Reference } from './gallery/rows';
import { useComposer } from './gallery/useComposer';
import { useNoPicker, type OneoffPicker } from './gallery/picker';
import { useImageEdit } from './gallery/useImageEdit';
import { PAGE_SIZE, useToolbar } from './gallery/useToolbar';

const POLL_MS = 30_000; // idle grid poll; pending rows get their own 2.5s loop
const PENDING_POLL_MS = 2_500;
const STALE_MS = 60_000;

// Each open image has its own address: ?room=gallery&image=<id>. Refresh or a
// pasted link reopens it; the phone's Back button closes the overlay.
const IMAGE_PARAM = 'image';
function urlForImage(id: string | null): string {
  const u = new URL(window.location.href);
  if (id) {
    u.searchParams.set('room', 'gallery');
    u.searchParams.set(IMAGE_PARAM, id);
  } else {
    u.searchParams.delete(IMAGE_PARAM);
  }
  return u.pathname + u.search + u.hash;
}
const imageFromUrl = () => new URLSearchParams(window.location.search).get(IMAGE_PARAM);

const PRELOAD_PAGE_WITHIN = 3; // fetch the next page this close to the loaded end

/** `usePicker`: another room's pictures as the one-off (rooms.tsx). */
export function Gallery({ active, usePicker = useNoPicker }: { active: boolean; usePicker?: OneoffPicker }) {
  const identity = useIdentity();
  const SOURCE_LABEL = sourceLabels(identity.user_name, identity.companion_name);
  const dayFmt = useMemo(() => dayFmtFor(identity.timezone), [identity.timezone]);
  const dayKeyFmt = useMemo(() => dayKeyFmtFor(identity.timezone), [identity.timezone]);
  // ── Server-owned grid state ────────────────────────────────────────────────
  const [images, setImages] = useState<ImageRow[] | null>(null);
  const imagesRef = useRef<ImageRow[] | null>(null);
  useEffect(() => {
    imagesRef.current = images;
  }, [images]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [hasMore, setHasMore] = useState(false);

  // ── The reference picker + model catalog (loaded on first activation) ─────
  const [references, setReferences] = useState<Reference[]>([]);
  const [models, setModels] = useState<ModelSpec[]>([]);

  // ── The composer and the toolbar ───────────────────────────────────────────
  // Prepend regardless of view — she just made it; she should see it.
  const composer = useComposer(models, references, (made) => setImages((prev) => [made, ...(prev ?? []).filter((i) => i.id !== made.id)]));
  const toolbar = useToolbar();
  const { sort, toolbarActive, filterKey, listPath } = toolbar;

  // ── Detail overlay ─────────────────────────────────────────────────────────
  // The detail opens OVER the grid, never instead of it: the grid stays
  // mounted underneath, so search, filters, loaded pages and the scroll
  // position are exactly where she left them when it closes.
  // A URL naming an image (refresh, or a pasted link) opens it from the start.
  const [detailId, setDetailId] = useState<string | null>(imageFromUrl);
  // The open image, held by the overlay itself: the grid's list can change
  // under it (a refresh, a delete) and the overlay must never go blank. A
  // cold link or an image outside the loaded grid is fetched into it too, and
  // shown on its own without prev/next.
  const [heldRow, setHeldRow] = useState<ImageRow | null>(null);
  const fetchingRef = useRef<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [awaitNext, setAwaitNext] = useState(false);
  const pushedRef = useRef(false); // did opening push a history entry Back should pop?
  const openedIdRef = useRef<string | null>(detailId);

  const merge = useCallback((prev: ImageRow[] | null, incoming: ImageRow[]): ImageRow[] => {
    const byId = new Map((prev ?? []).map((i) => [i.id, i]));
    for (const row of incoming) byId.set(row.id, row);
    // When it was MADE — imports sit in their real place in time. (Stamps
    // compare as strings only while formats agree; Date math is the safe way.)
    return [...byId.values()].sort((a, b) => Date.parse(madeAt(b)) - Date.parse(madeAt(a)));
  }, []);

  // Update rows in place by id WITHOUT re-sorting — the server owns the order
  // whenever the toolbar is active (a cost-sorted page must stay cost-sorted).
  const updateById = useCallback((prev: ImageRow[] | null, incoming: ImageRow[]): ImageRow[] => {
    const byId = new Map(incoming.map((i) => [i.id, i]));
    return (prev ?? []).map((r) => byId.get(r.id) ?? r);
  }, []);

  const refresh = useCallback(async (): Promise<boolean> => {
    try {
      const res = await api(listPath(0));
      const data = await res.json();
      if (data.ok) {
        // Toolbar views REPLACE (server order + server filter are the truth);
        // the default view merges so load-more pages survive the idle poll.
        // A refresh only ever re-reads page one. Toolbar views take the
        // server's order for it but KEEP every page loaded beyond it — the
        // replace-everything poll used to drop them every 30s, and with the
        // overlay open deep in a filtered list the open image vanished.
        const deep = (imagesRef.current?.length ?? 0) > PAGE_SIZE;
        setImages((prev) => {
          if (!toolbarActive) return merge(prev, data.images);
          const fresh = new Set((data.images as ImageRow[]).map((r) => r.id));
          return [...data.images, ...(prev ?? []).slice(PAGE_SIZE).filter((r) => !fresh.has(r.id))];
        });
        // Only page one's length speaks for hasMore when page one is all there is.
        if (!deep) setHasMore(data.images.length === PAGE_SIZE);
        setLoadFailed(false);
        return true;
      }
      setLoadFailed(true);
      return false;
    } catch (err) {
      console.error('Failed to load gallery:', err);
      setLoadFailed(true);
      return false;
    }
  }, [merge, listPath, toolbarActive]);

  const { lastSuccessAt, failing } = useVisiblePoll(refresh, POLL_MS, active);

  // A toolbar change is a new view: show the loading state once and refetch
  // now rather than waiting for the poll's next tick.
  const firstFilterRun = useRef(true);
  useRun(() => {
    if (firstFilterRun.current) {
      firstFilterRun.current = false;
      return;
    }
    if (!active) return;
    setImages(null);
    void refresh();
  }, `${active}|${filterKey}`);

  // References + model chips, re-read each time the room opens: both are
  // Fuse Box edits now (the model picks since 24 Oct), so a session-long
  // cache would hide a change until a reload.
  useEffect(() => {
    if (!active) return;
    void (async () => {
      try {
        const res = await api(`/gallery/references`);
        const data = await res.json();
        if (data.ok) {
          setReferences(data.references);
          setModels(data.models);
        }
      } catch (err) {
        console.error('Failed to load references:', err);
      }
    })();
  }, [active]);

  // The fast lane: while any row is pending, poll just those ids at 2.5s. The
  // 15-minute ceiling is the server's (a pending row older than that is dead
  // to the concurrency gate and will land as error or stay skeleton until
  // refresh); the loop itself stops the moment nothing is pending.
  const pendingKey = (images ?? [])
    .filter((i) => i.status === 'pending')
    .map((i) => i.id)
    .join(',');
  useEffect(() => {
    if (!active || !pendingKey) return;
    const t = window.setInterval(() => {
      void (async () => {
        try {
          const res = await api(`/gallery/images?ids=${pendingKey}`);
          const data = await res.json();
          // In-place when the toolbar owns the order; merge in the default view.
          if (data.ok) {
            setImages((prev) => (toolbarActive ? updateById(prev, data.images) : merge(prev, data.images)));
          }
        } catch {
          /* the idle poll will catch up */
        }
      })();
    }, PENDING_POLL_MS);
    return () => clearInterval(t);
  }, [active, pendingKey, merge, updateById, toolbarActive]);

  // ── Actions ────────────────────────────────────────────────────────────────

  async function retry(id: string) {
    try {
      const res = await api(`/gallery/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json();
      if (data.ok) setImages((prev) => merge(prev, [data.image]));
    } catch (err) {
      console.error('Retry failed:', err);
    }
  }

  async function remove(id: string) {
    // Optimistic removal with rollback — the row is small, the regret is smaller.
    const prev = images;
    setImages((p) => (p ?? []).filter((i) => i.id !== id));
    if (detailId === id) closeDetail();
    try {
      const res = await api(`/gallery/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json();
      if (!data.ok) setImages(prev);
    } catch {
      setImages(prev);
    }
  }

  async function toggleFavourite(row: ImageRow) {
    const next = !row.favourite;
    const mark = (fav: boolean) => {
      setImages((p) => (p ?? []).map((i) => (i.id === row.id ? { ...i, favourite: fav } : i)));
      setHeldRow((h) => (h?.id === row.id ? { ...h, favourite: fav } : h));
    };
    mark(next);
    try {
      const res = await api(`/gallery/favourite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, favourite: next }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
    } catch {
      mark(row.favourite);
    }
  }

  async function loadMore() {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await api(listPath((images ?? []).length));
      const data = await res.json();
      if (data.ok) {
        // Append preserving server order in toolbar views; merge otherwise.
        setImages((prev) => {
          if (!toolbarActive) return merge(prev, data.images);
          const seen = new Set((prev ?? []).map((i) => i.id));
          return [...(prev ?? []), ...(data.images as ImageRow[]).filter((i) => !seen.has(i.id))];
        });
        setHasMore(data.images.length === PAGE_SIZE);
      }
    } catch (err) {
      console.error('Load more failed:', err);
      setAwaitNext(false);
    } finally {
      setLoadingMore(false);
    }
  }

  const edit = useImageEdit(detailId, {
    onSaved: (row) => {
      setImages((prev) => updateById(prev, [row]));
      setHeldRow((h) => (h?.id === row.id ? row : h));
    },
    onDelete: (id) => void remove(id),
  });

  // ── Derived grid: date groups, newest first ────────────────────────────────
  const groups = useMemo(() => {
    const map = new Map<string, { label: string; rows: ImageRow[] }>();
    for (const row of images ?? []) {
      const d = new Date(madeAt(row));
      const key = dayKeyFmt.format(d);
      if (!map.has(key)) map.set(key, { label: dayFmt.format(d).toUpperCase(), rows: [] });
      map.get(key)!.rows.push(row);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([, g]) => g);
  }, [images, dayFmt, dayKeyFmt]);

  // ── The overlay's list: exactly what the grid shows, in its order ─────────
  // (the default view's day groups flatten back to this same sort_at order).
  const navList = useMemo(() => (images ?? []).filter((r) => r.status === 'complete'), [images]);
  const navIndex = detailId ? navList.findIndex((r) => r.id === detailId) : -1;
  const detail =
    (detailId && ((images ?? []).find((i) => i.id === detailId) ?? (heldRow?.id === detailId ? heldRow : null))) ||
    null;
  const prevRow = navIndex > 0 ? navList[navIndex - 1] : null;
  const nextRow = navIndex >= 0 && navIndex < navList.length - 1 ? navList[navIndex + 1] : null;
  const canNext = !!nextRow || (navIndex >= 0 && hasMore);

  function openDetail(row: ImageRow) {
    const id = row.id;
    openedIdRef.current = id;
    setHeldRow(row);
    setDetailId(id);
    if (!pushedRef.current) {
      window.history.pushState({ ...window.history.state, galleryImage: id }, '', urlForImage(id));
      pushedRef.current = true;
    } else {
      window.history.replaceState({ ...window.history.state, galleryImage: id }, '', urlForImage(id));
    }
  }

  // Stepping REPLACES the entry: Back goes to the grid, not through every image.
  function stepTo(row: ImageRow) {
    const id = row.id;
    setHeldRow(row);
    setDetailId(id);
    window.history.replaceState({ ...window.history.state, galleryImage: id }, '', urlForImage(id));
  }

  function goPrev() {
    if (prevRow) stepTo(prevRow);
  }
  function goNext() {
    if (nextRow) stepTo(nextRow);
    else if (navIndex >= 0 && hasMore) {
      setAwaitNext(true); // step as soon as the next page lands
      void loadMore();
    }
  }

  // Closing clears state and brings the last-viewed tile into view if she
  // stepped away from where she opened (block 'nearest': no jump if visible).
  function finishClose(lastId: string | null) {
    setDetailId(null);
    setHeldRow(null);
    setAwaitNext(false);
    if (lastId && lastId !== openedIdRef.current) {
      requestAnimationFrame(() =>
        document.querySelector(`[data-gal-id="${lastId}"]`)?.scrollIntoView({ block: 'nearest' }),
      );
    }
  }
  function closeDetail() {
    if (pushedRef.current) {
      pushedRef.current = false;
      window.history.back(); // the popstate below finishes the close
    } else {
      window.history.replaceState(window.history.state, '', urlForImage(null));
      finishClose(detailId);
    }
  }

  // Back/forward: an image in the URL opens it, none closes the overlay.
  const detailIdRef = useRef(detailId);
  useEffect(() => {
    detailIdRef.current = detailId;
  }, [detailId]);
  useEffect(() => {
    const onPop = () => {
      const id = imageFromUrl();
      if (id) {
        pushedRef.current = true;
        openedIdRef.current = id;
        setDetailId(id);
      } else {
        pushedRef.current = false;
        finishClose(detailIdRef.current);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Whenever the overlay names an image nobody holds — a cold link, a
  // refresh, Back/Forward to one — fetch it by id rather than waiting forever.
  useEffect(() => {
    if (!active || !detailId || detail || fetchingRef.current === detailId) return;
    const id = detailId;
    fetchingRef.current = id;
    void (async () => {
      try {
        const res = await api(`/gallery/images?ids=${encodeURIComponent(id)}`);
        const data = await res.json();
        const row = data.ok ? (data.images as ImageRow[])[0] : undefined;
        if (row) setHeldRow(row);
        else if (detailIdRef.current === id) closeDetail(); // deleted, or a bad link — back to the grid
      } catch {
        /* offline: the overlay shows its loading state; Back still closes */
      } finally {
        if (fetchingRef.current === id) fetchingRef.current = null;
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, detailId, detail]);

  // Past the loaded end: step the moment the next page arrives.
  useRun(
    () => {
      setAwaitNext(false);
      if (nextRow) stepTo(nextRow);
    },
    awaitNext && !loadingMore ? 'landed' : null,
  );

  // Near the loaded end, fetch the next page ahead of her so stepping on
  // never waits.
  // (loadMore turns a second ask away while one is running. A page that failed
  // is asked for again when she moves, not over and over.)
  const nearEnd = navIndex >= 0 && hasMore && navIndex >= navList.length - PRELOAD_PAGE_WITHIN;
  useRun(() => void loadMore(), nearEnd ? `${navIndex}|${navList.length}` : null);

  // Preload the neighbours' full images so a step is instant.
  useEffect(() => {
    for (const r of [nextRow, prevRow]) {
      if (r?.storage_path) new Image().src = fileUrl(r.storage_path);
    }
  }, [nextRow, prevRow]);

  // Keys: ← → step, Esc closes — never while she's typing in the edit form.
  useEffect(() => {
    if (!detailId || !active) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === 'ArrowLeft') goPrev();
      else if (e.key === 'ArrowRight') goNext();
      else if (e.key === 'Escape') closeDetail();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const tile = (row: ImageRow) => (
    <Tile key={row.id} row={row} onOpen={() => openDetail(row)} onRetry={() => void retry(row.id)} onDismiss={() => void remove(row.id)} />
  );

  // ── Render ─────────────────────────────────────────────────────────────────

  // The overlay: portalled to <body> so no room transition can trap it, and
  // the grid below keeps its scroll untouched.
  const overlay =
    detailId && active
      ? createPortal(
          <div className="gal-overlay" role="dialog" aria-modal="true" aria-label="Image">
            <div className="gal-overlay__inner">
              {detail ? (
                <ImageDetail
                  row={detail}
                  nav={{ index: navIndex, total: navList.length, hasMore, hasPrev: !!prevRow, hasNext: !!nextRow, canNext, loadingMore }}
                  edit={edit}
                  models={models}
                  references={references}
                  sourceLabel={SOURCE_LABEL}
                  dayFmt={dayFmt}
                  onClose={closeDetail}
                  onPrev={goPrev}
                  onNext={goNext}
                  onFavourite={() => void toggleFavourite(detail)}
                  onUsePrompt={() => {
                    composer.applyPrompt(detail);
                    closeDetail();
                  }}
                  onUseSettings={() => {
                    composer.applyPromptSettings(detail);
                    closeDetail();
                  }}
                />
              ) : (
                <div className="gal-state">
                  <button className="gal-detail__back" onClick={closeDetail}>
                    <i className="ti ti-arrow-left" aria-hidden="true" /> Gallery
                  </button>
                  Opening the image…
                </div>
              )}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="gallery">
      <StaleRibbon lastSuccessAt={lastSuccessAt} failing={failing} staleMs={STALE_MS} />

      <Composer composer={composer} models={models} references={references} usePicker={usePicker} />

      <Toolbar toolbar={toolbar} models={models} references={references} sourceLabel={SOURCE_LABEL} />

      {/* ── Grid — date-grouped on the default sort, flat when the server
             ordering is by anything else (cost/size groups by date lie) ── */}
      {images === null ? (
        <div className="gal-state">{loadFailed ? "Couldn't reach the Gallery" : 'Opening the Gallery…'}</div>
      ) : images.length === 0 ? (
        <div className="gal-state">
          <i className="ti ti-photo" aria-hidden="true" />
          {toolbarActive ? 'Nothing matches — loosen the search or filters.' : 'No images yet. Make the first one.'}
        </div>
      ) : (
        <>
          {sort === 'created_at' ? (
            groups.map((g) => (
              <div key={g.label} className="gal-group">
                <div className="gal-group__head">{g.label}</div>
                <div className="gal-grid">{g.rows.map(tile)}</div>
              </div>
            ))
          ) : (
            <div className="gal-grid">{images.map(tile)}</div>
          )}
          {hasMore && (
            <button className="gal-more" onClick={() => void loadMore()}>
              {loadingMore ? 'Loading…' : 'Load more'}
            </button>
          )}
        </>
      )}
      {overlay}
    </div>
  );
}
