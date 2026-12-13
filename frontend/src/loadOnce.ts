/**
 * Code fetched once, when it's first wanted (see OnDemand.tsx, which shows it).
 * Plain logic with no screen in it, so it can be tested.
 */
export type Loader<T> = {
  /** It, if it's here already. */
  ready: () => T | null;
  /** Fetch it. Asked twice while it's on its way, it's fetched once. A failure is forgotten, so asking again tries again. */
  load: () => Promise<T>;
};

export function onDemand<T>(get: () => Promise<T>): Loader<T> {
  let held: { it: T } | null = null;
  let coming: Promise<T> | null = null;
  return {
    ready: () => held?.it ?? null,
    load: () => {
      if (held) return Promise.resolve(held.it);
      coming ??= get().then(
        (it) => {
          held = { it };
          coming = null;
          return it;
        },
        (e) => {
          coming = null;
          throw e;
        },
      );
      return coming;
    },
  };
}
