/**
 * What's true of this one house's app and no other. It's imported
 * after the shared styles and before the rooms' (main.tsx), so a stylesheet of
 * the house's own can go here.
 */
import type { ComponentType } from 'react';
import { UpdateNotice } from './UpdateNotice';
import './updateNotice.css';

/** Where pictures this house has brought in were made, if it's brought any: the stored word, and what to call it. */
export const IMPORTED_FROM: Record<string, string> = {};

/** The two ways a companion makes a picture: here, and through Claude's connector. */
export const companionDoors = (companion: string) => ({ vosjay: companion, chatjay: 'Connector' });

/** The companion in a sentence, where the Fuse Box talks about them: by name. */
export const inWords = (companion: string) => {
  const name = companion || 'your companion';
  const its = `${name}'s`;
  return { he: name, his: its, His: its.charAt(0).toUpperCase() + its.slice(1) };
};

/** Who the Gallery models panel says is left out of it. */
export const ALWAYS_DRAWS = 'Your companion always draws';

/** What the Décor panel says keeps its own colours, whatever the theme. */
export const KEEPS_ITS_COLOURS: string[] = [];

/** The words this house colours for itself, whatever the theme (backend/src/look.ts WRITING): [name, what they're on, the ink to try first]. */
export const THEME_WRITING: ReadonlyArray<readonly [string, string, string]> = [
  ['on-teal', 'teal', 'teal-ink'],
  ['on-bronze', 'bronze', 'bronze-ink'],
];

/** What the Workshop's Notion addresses are for. */
export const NOTION_ROOTS = {
  journal_ds: "The companion's journal (data source)",
  projects_db: 'Projects (database)',
  projects_ds: 'Projects (data source)',
};

/** The ones a found database can be dropped into with a button. */
export const NOTION_PICKS = ['journal_ds', 'tasks_ds', 'projects_ds'] as const;

/** What the Hearth shows and never controls, as its panel says it. */
export const READ_ONLY = 'Plugs and alarms';

/** What a house shows until it's been set up. */
export { SetupWizard } from './setup';

/**
 * A line in the drawer, under the Fuse Box, when the house has something to tell its owner:
 * here, that a newer Haven is ready. `onOpen` takes them to a Fuse Box circuit; null on a phone.
 */
export const DrawerNotice: ComponentType<{ onOpen: ((view: string) => void) | null }> | null = UpdateNotice;

/** The Kitchen's words that are this house's: its quick button, and the labels that name the time. */
export const KITCHEN_WORDS: { quickButton: (item: string) => string; quickItem: string; lunchUntil: string; breakfastUntil: string } = {
  quickButton: (item) => `Had a ${item}`,
  quickItem: 'The quick button counts down (a pantry item’s name; empty for no button)',
  lunchUntil: 'Lunch is next until (24-hour, house time)',
  breakfastUntil: 'Weekend breakfast scrounge until (24-hour, house time)',
}

/** The Dressing Room's words that are this house's: its caption (the house's name), and the examples in its place boxes. */
export const WARDROBE_WORDS: { caption: (house: string) => string; homePlace: string; tripName: string; tripPlace: string; placeHint: string; placeExample: string } = {
  caption: (house) => house,
  homePlace: 'Home place (a town, with the state or country when the name is shared) — where the weather is read',
  tripName: 'A weekend away',
  tripPlace: 'Town, with the state or country',
  placeHint: 'Add the state or country when the name is shared ("Paris, Texas").',
  placeExample: '"Paris, Texas"',
}

/** No background remover here: its library is AGPL-3.0. Pictures are kept as taken. */
export const CUTTER: ((image: Blob, onProgress?: (key: string, fraction: number) => void) => Promise<Blob>) | null = null

/** No Moving tab: that was one house's move. Keep, maybe, donate and bin are still there for a declutter. */
export const MOVING_TAB = false

/** The Noticeboard's words that are this house's: its tasks and journal are in Notion, so its cards open the Notion finder. */
export const NOTICEBOARD_WORDS: { journalSource: string; tasksTool: string; journalTool: string } = {
  journalSource: 'Notion',
  tasksTool: 'Notion',
  journalTool: 'Notion',
}

/** What the Front Room says it's missing when the companion can't think, and the Fuse Box page that puts it right. */
export const THINKS_WITH = { needs: 'something to think with', circuit: 'Identity' }
