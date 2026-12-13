import type { ComponentType } from 'react';

// The event as the details view reads it (GET /api/calendar/events/:id).
export type EventView = {
  id: number;
  title: string;
  all_day: boolean;
  date: string;
  end_date: string;
  start: string | null;
  end: string | null;
  location: string | null;
  notes: string | null;
  repeats: boolean;
  editable: boolean;
  why: string | null;
};

export type CalActions = { onDeleted: (title: string) => void; onEdit: (v: EventView) => void };

/** What a house that can write to the calendar brings to it. Without this it's a window: nothing opens, nothing is added. */
export type CalendarWrites = {
  /** One of her own events, opened under its line. */
  Details: ComponentType<{ item: { id: number; title: string } } & CalActions>;
  /** A new event on `day`, or (with `editing`) a change to one. */
  Form: ComponentType<{ day: string; editing?: EventView; onCancel: () => void; onDone: (title: string) => void }>;
};
