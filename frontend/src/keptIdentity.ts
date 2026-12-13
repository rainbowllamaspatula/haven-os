/**
 * The last-good copy of the house's identity, kept on the device, so a reload
 * paints with the right names, dates and money before the fetch lands.
 */
import { NEUTRAL_PLACE, placeOf, settle, type Place } from '../../shared/place';

export type Identity = {
  house_name: string;
  companion_name: string;
  user_name: string;
  companion_role: string;
} & Place;

/** What an undecorated house answers to — matches the backend's neutral. */
export const NEUTRAL_IDENTITY: Identity = {
  house_name: 'Haven OS',
  companion_name: 'your companion',
  user_name: 'you',
  companion_role: 'companion',
  ...NEUTRAL_PLACE,
};

const STORAGE_KEY = 'vale-identity';

function lastGood(): Identity | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Identity>;
      if (parsed.house_name && parsed.companion_name && parsed.user_name) {
        // A copy kept from before there was a locale or a currency gets its timezone's.
        return { ...NEUTRAL_IDENTITY, ...parsed, ...placeOf(parsed) };
      }
    }
  } catch {
    /* storage unavailable — neutral is fine */
  }
  return null;
}

/** The last-good copy, for first paint. Neutral when none stored. */
export const storedIdentity = (): Identity => lastGood() ?? NEUTRAL_IDENTITY;

/** The house has answered: keep its copy, and go by its clock from here on. */
export function keepIdentity(identity: Identity): void {
  settle(identity);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
  } catch {
    /* storage unavailable */
  }
}

// Every date and price is written where the house is (shared/place.ts), so that
// has to be known before anything is drawn. On a device's very first visit there
// is no copy yet: it goes by the device's own clock until the house answers.
settle(lastGood() ?? { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
