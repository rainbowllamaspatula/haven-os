/**
 * The Fuse Box's circuits: the house's own, which are fixed, and the rooms',
 * which come from the manifest (../../../shared/rooms.ts). Every circuit a room
 * names there has to be here, or this won't build; and a room that's switched
 * off takes its circuits off the board with it.
 */
import type { ReactNode } from 'react';
import { ROOMS, ROOM_IDS, factsOf, isOn, type RoomId } from '../../../shared/rooms';
import { HouseWiring } from '../hearth/HouseWiring';
import { LightScenesSettings } from '../hearth/LightScenesSettings';
import type { CircuitProps } from './shared';
import { BrainPicker } from './BrainPicker';
import { IdentityCircuit } from './IdentityCircuit';
import { MemoriesCircuit } from './MemoriesCircuit';
import { ReferencesCircuit } from './ReferencesCircuit';
import { GalleryModelsCircuit } from './GalleryModelsCircuit';
import { HearthCircuit } from './HearthCircuit';
import { WorkshopCircuit } from './WorkshopCircuit';
import { NotionCircuit } from './NotionCircuit';
import { DecorCircuit } from './DecorCircuit';
import { UpdatesBlurb, UpdatesCircuit } from './UpdatesCircuit';
import { HouseKeys, KeysBlurb } from './WaitingKeys';
import { RoomsCircuit } from './RoomsCircuit';
import { ConnectCircuit } from './ConnectCircuit';
import { KitchenSettings } from './KitchenSettings';
import { WardrobeSettings } from './WardrobeSettings';
import { loadHouseRooms, useHouseRooms } from './house';
import { useRun } from '../hooks';

/** What a room's wiring panel is given besides. */
export type WiringProps = CircuitProps & {
  /** A route said the panel has locked. */
  onLocked: () => void;
  /** How many times the panel has been unlocked, so a load the lock caught is asked for again. */
  unlocks: number;
};

export type Circuit = {
  view: string;
  /** Its place on the board. */
  place: number;
  /** On the board. */
  icon: string;
  name: string;
  blurb: ReactNode;
  /** At the top, once it's open. */
  title: string;
  sub: string;
  /** The room it's for. With the room out of the house, it's off the board. */
  room?: string;
  show: (props: WiringProps) => ReactNode;
};

type WithCircuits = { [K in RoomId]: (typeof ROOMS)[K] extends { circuits: readonly string[] } ? K : never }[RoomId];
type RoomCircuit = (typeof ROOMS)[WithCircuits]['circuits'][number];

/** A wiring panel of a room's own, with the way back above it. These are mounted only while they're open, as they always were. */
const wiring = (view: RoomCircuit, panel: (props: WiringProps) => ReactNode) => (props: WiringProps) =>
  props.open && (
    <div className={`fusebox__${view}`}>
      <button className="fusebox__back" onClick={props.onBack}>
        <i className="ti ti-arrow-left" aria-hidden="true" /> board
      </button>
      {panel(props)}
    </div>
  );

const HOUSE_CIRCUITS: Circuit[] = [
  {
    view: 'keys',
    place: 1,
    icon: 'ti-key',
    name: 'Keys',
    blurb: <KeysBlurb />,
    title: 'Keys',
    sub: 'Once a key is saved, nobody can read it back, not even you.',
    show: ({ open, ready, onBack }) => <HouseKeys open={open} ready={ready} onBack={onBack} />,
  },
  {
    view: 'identity',
    place: 2,
    icon: 'ti-fingerprint',
    name: 'Identity',
    blurb: 'Who your companion is, their voice, and the names in the house.',
    title: 'Identity',
    sub: 'Who your companion is. Every version is kept. It goes with every message, so a longer one costs more.',
    show: ({ open, ready, onBack }) => <IdentityCircuit open={open} ready={ready} onBack={onBack} thinksWith={<BrainPicker open={open} ready={ready} />} />,
  },
  {
    view: 'memories',
    place: 3,
    icon: 'ti-brain',
    name: 'Memories',
    blurb: 'What your companion remembers. Add, change or delete anything.',
    title: 'Memories',
    sub: 'What your companion remembers. You can add, change or delete anything here.',
    show: ({ open, ready, onBack }) => <MemoriesCircuit open={open} ready={ready} onBack={onBack} />,
  },
  {
    view: 'references',
    room: 'gallery',
    place: 4,
    icon: 'ti-photo',
    name: 'References',
    blurb: 'Faces and places for the Gallery to draw from.',
    title: 'References',
    sub: 'Faces and places for the Gallery to draw from. Add a picture and describe it.',
    show: ({ open, ready, onBack }) => <ReferencesCircuit open={open} ready={ready} onBack={onBack} />,
  },
  {
    view: 'gallerymodels',
    room: 'gallery',
    place: 5,
    icon: 'ti-sparkles',
    name: 'Gallery models',
    blurb: 'Which models you can pick from in the Gallery, up to five.',
    title: 'Gallery models',
    sub: 'Which models you can pick from in the Gallery. Tick up to five.',
    show: ({ open, ready, onBack }) => <GalleryModelsCircuit open={open} ready={ready} onBack={onBack} />,
  },
  {
    view: 'notion',
    room: 'workshop',
    place: 8,
    icon: 'ti-brand-notion',
    name: 'Notion',
    blurb: 'Which databases are your tasks, projects and journal, and their columns.',
    title: 'Notion',
    sub: 'Picked from your own Notion. A column left on "not used" is never touched.',
    show: ({ open, ready, onBack }) => <NotionCircuit open={open} ready={ready} onBack={onBack} />,
  },
  {
    view: 'workshop',
    room: 'workshop',
    place: 8.5,
    icon: 'ti-tool',
    name: 'Workshop blocks',
    blurb: 'Lists of your own from Notion, laid out in the Workshop.',
    title: 'Workshop blocks',
    sub: 'Lists of your own, each from one or more databases.',
    show: ({ open, ready, onBack }) => <WorkshopCircuit open={open} ready={ready} onBack={onBack} mappings={false} />,
  },
  {
    view: 'decor',
    place: 9,
    icon: 'ti-palette',
    name: 'Décor',
    blurb: "Your house's colours and fonts.",
    title: 'Décor',
    sub: 'Colours and fonts. Every save is kept, so you can always go back.',
    show: ({ open, ready, onBack }) => <DecorCircuit open={open} ready={ready} onBack={onBack} />,
  },
  {
    view: 'rooms',
    place: 10,
    icon: 'ti-door',
    name: 'Rooms',
    blurb: 'Add a room, or take one out and keep what’s in it.',
    title: 'Rooms',
    sub: 'Every room Haven has, and which ones are yours.',
    show: ({ open, ready, onBack }) => <RoomsCircuit open={open} ready={ready} onBack={onBack} />,
  },
  {
    view: 'connect',
    place: 10.5,
    icon: 'ti-plug-connected',
    name: 'Connected apps',
    blurb: 'Let the Claude app look things up in your house. You choose what it sees.',
    title: 'Connected apps',
    sub: 'Shut until you open it.',
    show: ({ open, ready, onBack }) => <ConnectCircuit open={open} ready={ready} onBack={onBack} />,
  },
  {
    view: 'updates',
    place: 11,
    icon: 'ti-refresh',
    name: 'Updates',
    blurb: <UpdatesBlurb />,
    title: 'Updates',
    sub: 'Nothing changes until you press Update.',
    show: ({ open, ready, onBack }) => <UpdatesCircuit open={open} ready={ready} onBack={onBack} />,
  },
];

const ROOM_CIRCUITS: Record<RoomCircuit, Omit<Circuit, 'view'>> = {
  wardrobe: {
    room: 'wardrobe',
    place: 5.6,
    icon: 'ti-hanger',
    name: 'Dressing Room',
    blurb: 'Home place for the weather, and where hot turns to warm, cool and cold.',
    title: 'Dressing Room',
    sub: 'Which place the weather is for, and what counts as hot or cold.',
    show: wiring('wardrobe', ({ open, ready }) => <WardrobeSettings open={open} ready={ready} />),
  },
  kitchen: {
    room: 'kitchen',
    place: 5.5,
    icon: 'ti-tools-kitchen-2',
    name: 'Kitchen',
    blurb: 'The shopping list it keeps, the quick button, and when lunch turns into dinner.',
    title: 'Kitchen',
    sub: 'How the Kitchen suggests meals and keeps its list.',
    show: wiring('kitchen', ({ open, ready }) => <KitchenSettings open={open} ready={ready} />),
  },
  hearth: {
    room: 'hearth',
    place: 6,
    icon: 'ti-flame',
    name: 'Hearth registry',
    blurb: 'Goodnight, the vacuums and the speakers.',
    title: 'Hearth registry',
    sub: "What Goodnight does, which vacuums and speakers the Hearth has, and the house's own light scenes.",
    show: ({ open, ready, onBack }) => (
      <HearthCircuit open={open} ready={ready} onBack={onBack} more={isOn('light_scenes') && <LightScenesSettings open={open} ready={ready} />} />
    ),
  },
  hearthhouse: {
    room: 'hearth',
    place: 7,
    icon: 'ti-home-cog',
    name: 'Hearth house',
    blurb: 'Which Home Assistant devices the Hearth shows, their nicknames and their order.',
    title: 'Hearth house',
    sub: "Tick what the Hearth shows. It can't control anything that isn't ticked.",
    show: wiring('hearthhouse', ({ onLocked, unlocks }) => <HouseWiring onLocked={onLocked} unlocks={unlocks} />),
  },
};

/** Every circuit this house has, in the board's order. */
export const CIRCUITS: Circuit[] = [
  ...HOUSE_CIRCUITS,
  ...ROOM_IDS.filter((id) => isOn(id))
    .flatMap((id) => (factsOf(id).circuits ?? []) as readonly RoomCircuit[])
    .map((view) => ({ view, ...ROOM_CIRCUITS[view] })),
].sort((a, b) => a.place - b.place);

/** What the board shows: the house's own, and those of the rooms that are in. */
export function useCircuits(): Circuit[] {
  const here = useHouseRooms();
  useRun(() => void loadHouseRooms(), 'once');
  return here ? CIRCUITS.filter((c) => !c.room || here.includes(c.room)) : CIRCUITS;
}
