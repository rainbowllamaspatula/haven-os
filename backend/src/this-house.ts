/**
 * What's true of this one house and no other: its own devices, by their Home
 * Assistant ids, and the services only it uses. Nothing to say here yet. Each
 * list can stay empty; home/hearth-house.ts and http.ts carry on without them.
 */

/** Scenes and scripts that start hidden as quick-action chips, each with its reason. */
export const HIDDEN_ACTIONS: Record<string, string> = {};

/** Default chip names where Home Assistant's name isn't the one you'd use. */
export const ACTION_NICKNAMES: Record<string, string> = {};

/** The button on the page Claude connects through. */
export const LET_IN = "Open the door";

/** The plugs the Hearth may toggle. Everything else in switch.* is read only. */
export const TAP_PLUGS: ReadonlySet<string> = new Set([]);

/** How long to wait on services only this house uses, in ms (http.ts has the rest). */
export const OWN_TIMEOUTS: Record<string, number> = {};
