/**
 * A trip's form, in its shapes (TripForm in Trips.tsx is the screen):
 *
 *   TripValues  what the form's boxes hold (an empty box is '')
 *   TripShape   what is compared to see what she changed (an empty box is null)
 *   TripFields  what the house holds and a save sends
 *
 * The form sends only what she changed (changedFields.ts), worked out by
 * comparing two TripShapes: the one the form opened with and the one it
 * holds now. So an untouched form must come out the same both ways.
 *
 * Two things in a trip are pairs that only mean something together: where
 * it is on the map (latitude and longitude) and its calendar link (which
 * calendar, and which event). The Worker refuses half a pair. So here each
 * pair is ONE thing, `coords` and `link`: it is changed as a whole, sent as
 * a whole, and if it clashes she chooses it as a whole. `wireOf` splits them
 * back out for sending.
 *
 * No screen in this file, so it can be tested.
 */
import type { Trip, TripFields } from './data';

export type Coords = { lat: number; lon: number };

export type TripValues = {
  name: string;
  kind: 'trip' | 'move';
  starts: string;
  ends: string;
  place: string;
  coords: Coords | null;
  /** "source:id" of the linked calendar event, or ''. */
  link: string;
  notes: string;
};

export type TripShape = {
  name: string;
  kind: 'trip' | 'move';
  starts_on: string | null;
  ends_on: string | null;
  place: string | null;
  coords: Coords | null;
  link: string | null;
  notes: string | null;
};

/** The form for a trip, or a blank one. */
export const valuesOfTrip = (trip: Trip | null): TripValues => ({
  name: trip?.name ?? '',
  kind: trip?.kind ?? 'trip',
  starts: trip?.starts_on ?? '',
  ends: trip?.ends_on ?? '',
  place: trip?.place ?? '',
  coords: trip?.place_lat != null && trip?.place_lon != null ? { lat: trip.place_lat, lon: trip.place_lon } : null,
  link: trip?.calendar_source_id ? `${trip.calendar_source}:${trip.calendar_source_id}` : '',
  notes: trip?.notes ?? '',
});

/** That form, in the terms it is compared in. A place with no name has no spot on the map. */
export const shapeOf = (v: TripValues): TripShape => ({
  name: v.name.trim(),
  kind: v.kind,
  starts_on: v.starts || null,
  ends_on: v.ends || null,
  place: v.place.trim() || null,
  coords: v.place.trim() && v.coords ? v.coords : null,
  link: v.link || null,
  notes: v.notes.trim() || null,
});

/** A trip as the house holds it, in the terms it is compared in. */
export const shapeOfTrip = (trip: Trip): TripShape => shapeOf(valuesOfTrip(trip));

/** Back into the form (after she has chosen between hers and the latest). */
export const valuesOfShape = (s: TripShape): TripValues => ({
  name: s.name,
  kind: s.kind,
  starts: s.starts_on ?? '',
  ends: s.ends_on ?? '',
  place: s.place ?? '',
  coords: s.coords,
  link: s.link ?? '',
  notes: s.notes ?? '',
});

/** Some or all of a shape, as the house's own fields: each pair split back in two. */
export function wireOf(s: Partial<TripShape>): TripFields {
  const { coords, link, ...rest } = s;
  const out: TripFields = { ...rest };
  if ('coords' in s) {
    out.place_lat = coords ? coords.lat : null;
    out.place_lon = coords ? coords.lon : null;
  }
  if ('link' in s) {
    // The id may itself hold colons; the calendar's name never does.
    const [source, ...id] = link ? link.split(':') : [];
    out.calendar_source = link ? source : null;
    out.calendar_source_id = link ? id.join(':') : null;
  }
  return out;
}

/** Each part in plain words, for "… changed while you had it open". */
export const TRIP_WORDS: Record<keyof TripShape, string> = {
  name: 'the name',
  kind: 'the kind',
  starts_on: 'the start date',
  ends_on: 'the end date',
  place: 'the place',
  coords: 'where the place is',
  link: 'the calendar link',
  notes: 'the notes',
};
