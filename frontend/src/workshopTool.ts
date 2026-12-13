import type { ReactNode } from 'react';
import type { Readiness } from './rooms';

/** A tool in the Workshop: its card on the front, and what opens. */
export type WorkshopTool = {
  name: string;
  icon: string;
  /** The card's quiet line: real data, or a neutral label until it loads. Never an invented number. */
  sub: string;
  show: () => ReactNode;
  /** No card for now: what it reads isn't wired up. */
  dormant?: boolean;
};

/** What the app tells the Workshop's tools. */
export type WorkshopProps = {
  /** The Workshop is the room on show. */
  open: boolean;
  /** The tool that's open in it, or null for the cards. */
  activeTool: string | null;
  /** The next thing on, in words, for the Calendar's card. */
  next: string;
  /** What's wired up, or null while nobody has said yet. A tool whose source isn't goes dormant: absent, not erroring. */
  readiness: Readiness | null;
  /** An entry another room asked to open; the tool that has it opens it once, then says so. */
  openId: string | null;
  onOpenedId: () => void;
};
