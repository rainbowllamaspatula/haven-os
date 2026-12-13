/**
 * The Workshop's Projects: a live, read-only list from the owner's Notion. The
 * Worker stays a thin data route; sorting and the status→pill mapping live here,
 * where the colours and the order can move together.
 */
import { useEffect, useState } from 'react';
import { api } from './api';
import { monthDay } from './monthDay.ts';

export type Project = {
  id: string;
  project: string;
  status: string | null;
  priority: string | null;
  category: string[];
  target: string | null;
  completion_date: string | null;
  url: string;
};

// The five live Status values in display order: the active and the stuck float
// up, the finished sinks. One array — reorder here if Blocked should ever top In
// progress (the brief flags that as a likely future tweak). Anything
// unrecognised sorts to the end rather than vanishing.
const PROJECT_STATUS_ORDER = [
  'In progress',
  'Blocked',
  'Not started',
  'Parked',
  'Done',
];

// Priority order within a status — High before Medium before Low.
const PROJECT_PRIORITY_ORDER = ['High', 'Medium', 'Low'];

// Status → pill-colour class. Bronze for the live work,
// teal for queued, red for blocked (it earns the alarm colour), muted grey for
// parked, sage for done. An unknown status falls back to muted.
export function projectPill(status: string | null): string {
  switch (status) {
    case 'In progress':
      return 'pill--bronze';
    case 'Not started':
      return 'pill--teal';
    case 'Blocked':
      return 'pill--red';
    case 'Parked':
      return 'pill--muted';
    case 'Done':
      return 'pill--sage';
    default:
      return 'pill--muted';
  }
}

// Sort by status (the order above), then Priority (High→Low) within a status.
// Unknown values sort to the end of their bracket. Pure — returns a new array.
export function sortProjects(projects: Project[]): Project[] {
  const rank = (value: string | null, order: string[]) => {
    const i = order.indexOf(value ?? '');
    return i === -1 ? order.length : i;
  };
  return [...projects].sort(
    (a, b) =>
      rank(a.status, PROJECT_STATUS_ORDER) - rank(b.status, PROJECT_STATUS_ORDER) ||
      rank(a.priority, PROJECT_PRIORITY_ORDER) - rank(b.priority, PROJECT_PRIORITY_ORDER),
  );
}

// The quiet secondary line: category tags, then priority, then the target date
// if set. All quiet text — the pill carries the colour, this carries the detail.
export function projectMeta(p: Project): string {
  const parts: string[] = [];
  if (p.category.length) parts.push(p.category.join(', '));
  if (p.priority) parts.push(p.priority);
  const target = monthDay(p.target);
  if (target) parts.push(`→ ${target}`);
  return parts.join(' · ');
}

/** Loaded whenever the Workshop is open, because its card wants it too. A failed refresh keeps the last good list. */
export function useNotionProjects(open: boolean) {
  const [list, setList] = useState<Project[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const load = () =>
      api('/projects')
        .then((res) => res.json())
        .then((data) => {
          if (cancelled) return;
          const good = data.ok && Array.isArray(data.projects);
          if (good) setList(data.projects);
          setFailed(!good);
        })
        .catch((err) => {
          if (cancelled) return;
          console.error('Failed to load projects:', err);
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
  return { list, failed };
}

/** The card's line: what's in progress, or the neutral label until there's something true to say. */
export function projectsCardSub(list: Project[] | null, fallback: string): string {
  if (list === null) return fallback;
  const going = list.filter((p) => p.status === 'In progress');
  return going.length === 0 ? 'Nothing in progress' : going.map((p) => p.project).join(' · ');
}
