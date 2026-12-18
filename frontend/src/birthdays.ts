// The Workshop's birthdays: their shape, how they're worded, and the read that
// App owns so the card can show whose is next. The tool itself is
// WorkshopBirthdays.tsx.

import { useCallback, useState } from 'react';
import { api } from './api';
import { useVisiblePoll } from './hooks';

export const BIRTHDAYS_POLL_MS = 300_000;

export type Birthday = {
  id: string;
  name: string;
  month: number;
  day: number;
  year: number | null;
  note: string;
  next: string;
  in_days: number;
  turns: number | null;
};

/** "Today", "Tomorrow", "in 12 days", "Sat 31 Oct". */
export function whenLabel(b: Birthday): string {
  if (b.in_days === 0) return 'Today';
  if (b.in_days === 1) return 'Tomorrow';
  if (b.in_days < 14) return `in ${b.in_days} days`;
  const [y, m, d] = b.next.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** The Workshop card's line: whose is next. */
export function birthdaysCardSub(list: Birthday[] | null, fallback: string): string {
  if (!list) return fallback;
  if (!list.length) return 'No birthdays yet';
  const b = list[0];
  return `${b.name.split(' ')[0]} · ${whenLabel(b)}`;
}

/** The read, owned by App so the Workshop card can show whose is next. */
export function useBirthdays(active: boolean) {
  const [data, setData] = useState<Birthday[] | null>(null);
  const [failed, setFailed] = useState(false);
  const reload = useCallback(async () => {
    try {
      const res = await api('/birthdays');
      const d = await res.json();
      if (!d?.ok) throw new Error(d?.error ?? 'failed');
      setData(d.birthdays as Birthday[]);
      setFailed(false);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  }, []);
  const { lastSuccessAt, failing } = useVisiblePoll(reload, BIRTHDAYS_POLL_MS, active);
  return { data, failed, reload, lastSuccessAt, failing };
}
