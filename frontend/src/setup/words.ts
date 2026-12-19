/** The rooms and extras a new house offers, and what a key is for, in words. */
import { HOUSE_ROOMS } from '../../../shared/house-rooms';
import type { Ask } from './shared';

/** What's needed to say what a key is for: the wizard's asks have it, and the Fuse Box's. */
type For = Pick<Ask, 'rooms' | 'extra'>;

/** Things a companion can do that aren't a room, and need a key all the same (backend house-asks.ts). */
export const EXTRAS = [
  {
    id: 'memory',
    name: 'A memory',
    what: 'Your companion keeps memories, and finds the right one again later.',
    needs: "Needs an OpenRouter key. Without it, your companion can't save new memories.",
  },
  { id: 'voice', name: 'A voice', what: 'Your companion can send you voice notes.', needs: 'Needs an ElevenLabs key.' },
];

const roomName = (id: string) => HOUSE_ROOMS.find((r) => r.id === id)?.name.replace(/^The /, 'the ') ?? id;
const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** "the Gallery", "the Workshop and the Hearth", "your companion's voice". */
export const isFor = (a: For): string => (a.extra ? `your companion's ${a.extra}` : a.rooms.length ? listed(a.rooms.map(roomName)) : 'the whole house');
