/**
 * What can be said about a room (the manifest, Wave 6; split from the list
 * itself in Wave 7a). The same in every house. Which rooms a house has is its
 * own list: rooms.ts.
 */

/** Sets of keys. Any one whole set, each key having passed its test, will do. */
export type Needs = readonly (readonly string[])[];

export type RoomFacts = {
	/** Its name in plain words. */
	name: string;
	/** Its row (or rows) in the `rooms` table. A tool inside the Workshop has none. */
	rows: readonly string[];
	/** Set for a tool that lives inside another room. */
	inside?: string;
	/** The keys it can't work without. Left out: none, the house's own database is enough. */
	needs?: Needs;
	/** What the app calls it when it asks which rooms are ready. Left out: the app doesn't ask. */
	ready?: string;
	/** Settings it can't work without either, by their row in `preferences`. */
	settings?: readonly string[];
	/** The other rooms whose shelves it reads. Without them it has gaps. */
	reads?: readonly string[];
	/** Its circuits in the Fuse Box. (The Kitchen, the Dressing Room and the flagged room keep their few settings in the Workshop's.) */
	circuits?: readonly string[];
	/** Parts it can do without, and why a house might have to. */
	optional?: readonly { part: string; why: string }[];
	/** The preference that opens it. Until that's true the room doesn't exist: no row, no routes, no tools. */
	flag?: string;
	/** Stays in this house, and why (AGENTS.md, "Vale-only modules stay home"). */
	valeOnly?: string;
};

/** Does the house hold what these needs ask for? `has` says which keys passed their test. */
export const met = (needs: Needs | undefined, has: Readonly<Record<string, boolean | undefined>>): boolean => !needs || needs.some((set) => set.every((key) => has[key] === true));
