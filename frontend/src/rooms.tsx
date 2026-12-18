/**
 * The room manifest, the app's half: the screen each room opens onto. The facts
 * about the rooms are in ../../shared/rooms.ts, and the Worker's half is
 * backend/src/rooms.ts.
 *
 * The Front Room and the Workshop aren't here: they're part of the app's own
 * frame (App.tsx). Nor is the Fuse Box, which is the service panel, not a room.
 * Every other room with a row in the `rooms` table has to be, or this won't
 * build.
 */
import type { ReactNode } from 'react';
import { ROOMS, factsOf, isOn, roomOfRow, type RoomId } from '../../shared/rooms';
import { OnDemand } from './OnDemand';
import { Noticeboard } from './Noticeboard';
import { useOwnClothes } from './wardrobe/useOwnClothes';
import { onDemand } from './loadOnce.ts';
import { LightScenes } from './hearth/LightScenes';

// Each room's code, fetched when the room is first opened. (Their stylesheets
// come with the app, in a fixed order: roomStyles.ts.)
const hearth = onDemand(() => import('./Hearth').then((m) => m.Hearth));
const gallery = onDemand(() => import('./Gallery').then((m) => m.Gallery));
const kitchen = onDemand(() => import('./kitchen/Kitchen').then((m) => m.Kitchen));
const dressingRoom = onDemand(() => import('./wardrobe/DressingRoom').then((m) => m.DressingRoom));

/** Which capabilities the install holds (GET /api/readiness). */
export type Readiness = {
  anthropic: boolean;
  elevenlabs: boolean;
  getimg: boolean;
  ha: boolean;
  notion: boolean;
  openrouter: boolean;
  hearth_rosters: boolean;
  workshop_mappings: boolean;
};

/** What a screen is given: whether it's the one on show, and the app's few shared hands. */
export type ScreenProps = {
  active: boolean;
  /** An email asked for from elsewhere in the app, for a room with mail in it. */
  openMailId: string | null;
  onOpenedMail: () => void;
  /** Go to another room (a Workshop tool, one entry). */
  onOpen: (room: string, tool?: string, journalId?: string) => void;
};

export type Screen = {
  show: (props: ScreenProps) => ReactNode;
  /** What it can't open without, and what to say instead. */
  needs?: {
    ready: keyof Readiness;
    icon: string;
    room: string;
    needs: string;
    /** Say where to go, with no button. */
    noButton?: true;
  };
  /** Leave it out of the drawer altogether until it's wired up. */
  hiddenUntilReady?: true;
};

type Row = (typeof ROOMS)[RoomId]['rows'][number];
/** A room's row in the `rooms` table, for the rooms that have a screen here. */
export type ScreenName = Exclude<Row, 'front_room' | 'workshop'>;

export const SCREENS: Record<ScreenName, Screen> = {
  // Today at a glance. A doorway: every card taps through to its own room.
  noticeboard: {
    show: ({ active, onOpen }) => <Noticeboard active={active} onOpen={onOpen} />,
  },
  // Home control.
  hearth: {
    show: ({ active }) => (
      <OnDemand name="The Hearth" loader={hearth} reloadTo="hearth">
        {(Hearth) => <Hearth active={active} more={isOn('light_scenes') && <LightScenes active={active} />} />}
      </OnDemand>
    ),
    needs: { ready: 'ha', icon: 'ti-home', room: 'The Hearth', needs: 'the Home Assistant URL and token' },
  },
  // Clothes, outfits and packing lists.
  wardrobe: {
    show: ({ active }) => (
      <OnDemand name="The Dressing Room" loader={dressingRoom} reloadTo="wardrobe">
        {(DressingRoom) => <DressingRoom active={active} />}
      </OnDemand>
    ),
  },
  // Food without the thinking.
  kitchen: {
    show: ({ active }) => (
      <OnDemand name="The Kitchen" loader={kitchen} reloadTo="kitchen">
        {(Kitchen) => <Kitchen active={active} />}
      </OnDemand>
    ),
  },
  // Pretty pictures, one pipeline, three doors.
  gallery: {
    show: ({ active }) => (
      <OnDemand name="The Gallery" loader={gallery} reloadTo="gallery">
        {(Gallery) => <Gallery active={active} usePicker={isOn('wardrobe') ? useOwnClothes : undefined} />}
      </OnDemand>
    ),
    needs: { ready: 'getimg', icon: 'ti-photo', room: 'The Gallery', needs: 'the getimg key' },
  },
};

/** The screens this house has, leaving out any room that's off. */
export const SCREEN_LIST = (Object.entries(SCREENS) as [ScreenName, Screen][]).filter(([row]) => isOn(roomOfRow(row)!));

/** The ambient bar says what's playing, in a house with a room for music. This one has none. */
export const PLAYING_TILE = false;

/** The rooms a link can open (`?room=`): all but one behind a flag, which the link shouldn't give away. */
export const LINKED_ROOMS: string[] = SCREEN_LIST.map(([row]) => row).filter((row) => !factsOf(roomOfRow(row)!).flag);

/** The screen behind a row in the drawer, if it has one here. */
export const screenOf = (row: string): Screen | undefined => (SCREENS as Record<string, Screen>)[row];
