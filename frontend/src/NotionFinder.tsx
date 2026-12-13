/** The Workshop's Notion finder, on screen (notionPages.ts has the reading). */
import { useEffect, useState } from 'react';
import { api } from './api';
import { notionSpine, relativeTime, type NotionResult, type useNotionRecent } from './notionPages.ts';

export function NotionFinder({ recent }: { recent: ReturnType<typeof useNotionRecent> }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ q: string; results: NotionResult[] | null; failed: boolean; at: number } | null>(null);
  const q = query.trim();

  // A search as it's typed, after a short pause. The answer is kept with its question, so an old one never shows under a new one.
  useEffect(() => {
    if (!q) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api(`/notion?q=${encodeURIComponent(q)}`)
        .then((res) => res.json())
        .then((data) => {
          if (cancelled) return;
          const good = data.ok && Array.isArray(data.results);
          setFound({ q, results: good ? data.results : null, failed: !good, at: Date.now() });
        })
        .catch((err) => {
          if (cancelled) return;
          console.error('Failed to search Notion:', err);
          setFound({ q, results: null, failed: true, at: 0 });
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q]);

  const searching = q !== '';
  const answer = found?.q === q ? found : null;
  const list = searching ? (answer?.results ?? null) : recent.list;
  const listFailed = searching ? (answer?.failed ?? false) : recent.failed;
  const at = searching ? (answer?.at ?? 0) : recent.at;
  return (
    <div className="notion">
      <div className="notion__search">
        <i
          className="ti ti-search notion__search-icon"
          aria-hidden="true"
        />
        <input
          className="notion__input"
          type="text"
          placeholder="search Notion…"
          aria-label="Search Notion"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button
            className="notion__clear"
            aria-label="Clear search"
            onClick={() => setQuery('')}
          >
            <i className="ti ti-x" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="notion__list">
        {list === null ? (
          <div className="notion__state">
            {listFailed
              ? searching
                ? "Couldn't search Notion"
                : "Couldn't load recent"
              : searching
                ? 'Searching…'
                : 'Loading…'}
          </div>
        ) : list.length === 0 ? (
          <div className="notion__state">
            {searching ? 'No results' : 'Nothing recent'}
          </div>
        ) : (
          list.map((r) => (
            <a
              className="notion__row"
              key={r.id}
              href={r.url}
              target="_blank"
              rel="noreferrer"
            >
              <span
                className={`notion__spine ${notionSpine(r.area)}`}
              />
              <span className="notion__body">
                <span className="notion__title">{r.title}</span>
                {r.breadcrumb && (
                  <span className="notion__crumb">
                    {r.breadcrumb}
                  </span>
                )}
              </span>
              <span className="notion__time">
                {relativeTime(r.last_edited_time, at)}
              </span>
            </a>
          ))
        )}
      </div>
    </div>
  );
}
