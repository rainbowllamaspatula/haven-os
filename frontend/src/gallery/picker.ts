import type { ReactNode } from 'react';

/**
 * Somewhere else the composer's one-off can come from: a chip beside "Add
 * image", and what opens under it. A hook, so it keeps its own state; it's given
 * the way to hand a picture over. rooms.tsx says which the Gallery has.
 */
export type Attach = (previewUrl: string, hand: () => Promise<{ path: string; note?: string }>) => void;
export type OneoffPicker = (attach: Attach) => { chip: ReactNode; panel: ReactNode };

export const useNoPicker: OneoffPicker = () => ({ chip: null, panel: null });
