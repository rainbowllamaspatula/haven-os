/**
 * The Workshop's Notion finder: what was edited lately, or a search, each row
 * spined by where it lives. A row opens in Notion. It reads; it never writes.
 */
import { useEffect, useState } from 'react';
import { api } from './api';

type NotionArea = 'journal' | 'companion' | 'project-child' | 'else';
export type NotionResult = {
  id: string;
  title: string;
  url: string;
  last_edited_time: string;
  area: NotionArea;
  breadcrumb: string | null;
};

// The journal's sage, the companion's own pages bronze, project docs amber, everything else quiet.
export function notionSpine(area: NotionArea): string {
  switch (area) {
    case 'journal':
      return 'notion__spine--sage';
    case 'companion':
      return 'notion__spine--bronze';
    case 'project-child':
      return 'notion__spine--amber';
    default:
      return 'notion__spine--muted';
  }
}

// "2h ago" — a compact relative last-edited time. Stays relative all the way up
// (a finder wants "how recent", not a calendar date); coarsens as it ages.
export function relativeTime(iso: string, now: number): string {
  const sec = Math.round((now - new Date(iso).getTime()) / 1000);
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 7) return `${day}d ago`;
  const wk = Math.round(day / 7);
  if (wk < 5) return `${wk}w ago`;
  const mo = Math.round(day / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.round(day / 365)}y ago`;
}

/** The recent list, loaded whenever the Workshop is open: it's what the tool opens on, and its card's line. */
export function useNotionRecent(open: boolean) {
  const [list, setList] = useState<NotionResult[] | null>(null);
  const [failed, setFailed] = useState(false);
  // When the list was read: what "2h ago" is counted from.
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const load = () =>
      api('/notion')
        .then((res) => res.json())
        .then((data) => {
          if (cancelled) return;
          const good = data.ok && Array.isArray(data.results);
          if (good) {
            setList(data.results);
            setAt(Date.now());
          }
          setFailed(!good);
        })
        .catch((err) => {
          if (cancelled) return;
          console.error('Failed to load recent Notion:', err);
          setFailed(true);
        });
    void load();
    const again = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', again);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', again);
    };
  }, [open]);
  return { list, failed, at };
}

/** The card's line: the newest page, or the neutral label until there's one to name. */
export const finderCardSub = (list: NotionResult[] | null, fallback: string): string => (list === null ? fallback : list.length === 0 ? 'Nothing recent' : list[0].title);
