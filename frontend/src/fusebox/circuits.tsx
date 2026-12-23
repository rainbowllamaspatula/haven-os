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
    sub: 'Values go in, never come out. Rotation is deploy-free.',
    show: ({ open, ready, onBack }) => <HouseKeys open={open} ready={ready} onBack={onBack} />,
  },
  {
    view: 'identity',
    place: 2,
    icon: 'ti-fingerprint',
    name: 'Identity',
    blurb: 'The static core prompt, versioned and restorable. Voice ID.',
    title: 'Identity',
    sub: 'The static core, versioned. It rides every call — length is money.',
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
    blurb: 'The Gallery reference bank — faces, places, uploads.',
    title: 'References',
    sub: 'The Gallery reference bank. A new face is an upload and a row — never a deploy.',
    show: ({ open, ready, onBack }) => <ReferencesCircuit open={open} ready={ready} onBack={onBack} />,
  },
  {
    view: 'gallerymodels',
    room: 'gallery',
    place: 5,
    icon: 'ti-sparkles',
    name: 'Gallery models',
    blurb: "Which getimg models show in the Gallery composer — up to five, from getimg's live list.",
    title: 'Gallery models',
    sub: "The composer's model chips. Picked from getimg's live list — a new model is a tick, never a deploy.",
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
    sub: 'One or more databases, one sorted list. A new block is a save, never a deploy.',
    show: ({ open, ready, onBack }) => <WorkshopCircuit open={open} ready={ready} onBack={onBack} mappings={false} />,
  },
  {
    view: 'decor',
    place: 9,
    icon: 'ti-palette',
    name: 'Décor',
    blurb: 'Themes as data — colours, fonts, versions. Repaint with a row.',
    title: 'Décor',
    sub: 'The design system as data. Versioned like Identity — a bad paste never bricks the walls.',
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
    sub: 'Where the weather is read for what to wear. A change is a save, never a deploy.',
    show: wiring('wardrobe', ({ open, ready }) => <WardrobeSettings open={open} ready={ready} />),
  },
  kitchen: {
    room: 'kitchen',
    place: 5.5,
    icon: 'ti-tools-kitchen-2',
    name: 'Kitchen',
    blurb: 'The shopping list it keeps, the quick button, and when lunch turns into dinner.',
    title: 'Kitchen',
    sub: 'How the Kitchen thinks. A change is a save, never a deploy.',
    show: wiring('kitchen', ({ open, ready }) => <KitchenSettings open={open} ready={ready} />),
  },
  hearth: {
    room: 'hearth',
    place: 6,
    icon: 'ti-flame',
    name: 'Hearth registry',
    blurb: "Goodnight, vacuums, audio — this house's wiring, as data.",
    title: 'Hearth registry',
    sub: "Goodnight, vacuums, audio — this house's wiring, as data. Light scenes of the house's own, too.",
    show: ({ open, ready, onBack }) => (
      <HearthCircuit open={open} ready={ready} onBack={onBack} more={isOn('light_scenes') && <LightScenesSettings open={open} ready={ready} />} />
    ),
  },
  hearthhouse: {
    room: 'hearth',
    place: 7,
    icon: 'ti-home-cog',
    name: 'Hearth house',
    blurb: "Every Home Assistant device by room, plus HA's scenes and scripts as quick actions: what the Hearth shows (and may touch), nicknames, order.",
    title: 'Hearth house',
    sub: "Home Assistant's devices, curated. Ticked is what the room sees and the only thing it may control.",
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
