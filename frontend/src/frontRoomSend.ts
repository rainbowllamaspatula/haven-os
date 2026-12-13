/**
 * The Front Room's send, as rules rather than habits (audit 3.4 and the
 * related rows of 4.2, Wave 2: "don't lose her words", 14 Nov 2026).
 *
 * What went wrong before: a message was drawn in the thread the moment Send
 * was tapped, looking delivered. If the request never reached the server —
 * signal dropped mid-tap — the only copy of her words was that bubble, and the
 * next thread refresh replaced the thread with the server's, which never had
 * it. Three paragraphs, gone, with no message anywhere.
 *
 * The rules now:
 *
 *   - A message she sends goes into an OUTBOX, saved on the device, before
 *     anything is sent. It leaves the outbox only when the server is known to
 *     hold it. So a reload, a crash or a refresh can't lose it.
 *   - Whether the server holds it is never guessed. A failed request doesn't
 *     prove the message didn't arrive (the answer can be lost on the way
 *     back), so the server's own thread is asked — see wasDelivered.
 *   - The thread on screen is the server's thread plus whatever is still in
 *     the outbox. A refresh can replace the first part; it can never drop the
 *     second.
 *   - One exchange at a time: Send stays off from the tap until the reply has
 *     finished, so a second message can't start a second reply over the first.
 *
 * Everything here is plain logic with no screen in it, so it can be tested.
 */

// ── One exchange at a time ──────────────────────────────────────────────────

/**
 * idle       nothing in flight
 * sending    her message is on its way; the server hasn't answered yet
 * streaming  the server has her message and the reply is arriving
 * failed     the last exchange didn't complete (not sent, or no reply came)
 */
export type SendPhase = 'idle' | 'sending' | 'streaming' | 'failed';
export type SendEvent = 'send' | 'accepted' | 'finished' | 'failed';

/** The only moves there are. Anything else leaves the phase where it is. */
export function nextPhase(phase: SendPhase, event: SendEvent): SendPhase {
  if (event === 'send') return phase === 'idle' || phase === 'failed' ? 'sending' : phase;
  if (event === 'accepted') return phase === 'sending' ? 'streaming' : phase;
  if (event === 'finished') return phase === 'streaming' ? 'idle' : phase;
  return phase === 'sending' || phase === 'streaming' ? 'failed' : phase;
}

/** May a new message be sent? Not while one is in flight. */
export const canSend = (phase: SendPhase): boolean => phase === 'idle' || phase === 'failed';
/** Is an exchange in flight (so a thread refresh must stand down)? */
export const isBusy = (phase: SendPhase): boolean => phase === 'sending' || phase === 'streaming';

// ── How long to wait ────────────────────────────────────────────────────────

/** For the server to take the message and open the reply. It does this in a few seconds. */
export const SEND_TIMEOUT_MS = 60_000;
/**
 * For the next piece of a reply that has started. Long on purpose: while Jay
 * writes something long inside a tool (a journal entry, an Attic page) the
 * server sends nothing at all, sometimes for a minute or more. A shorter wait
 * here would give up on replies that were about to arrive.
 */
export const STREAM_IDLE_TIMEOUT_MS = 180_000;

// ── The outbox ──────────────────────────────────────────────────────────────

export type PhotoRef = { key: string; width?: number; height?: number };

/** The parts of a thread row these rules read. Server rows have string ids. */
export type ThreadRow = {
  id: number | string;
  from: 'elle' | 'jay';
  text: string;
  created_at?: string;
  photos?: PhotoRef[];
};

export type OutboxItem = {
  /** The bubble's id on this device (a number; server rows have string ids). */
  id: number;
  text: string;
  photos?: PhotoRef[];
  created_at: string;
  /** The last server row on screen when she sent it — hers can only be after this. */
  afterId: string | null;
  state: 'sending' | 'not_sent';
};

/** An outbox item as a bubble: her message, with how it stands. */
export type UnsentRow = ThreadRow & { from: 'elle'; delivery: 'sending' | 'not_sent' };

export const OUTBOX_KEY = 'vale:front-room-outbox';

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

const isPhotoRef = (p: unknown): p is PhotoRef => typeof (p as PhotoRef | null)?.key === 'string';

/** Read the saved outbox. Anything unreadable or malformed is treated as empty, never thrown. */
export function loadOutbox(storage: Storage | null | undefined): OutboxItem[] {
  try {
    const raw = storage?.getItem(OUTBOX_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    return list.flatMap((x): OutboxItem[] => {
      const o = x as Partial<OutboxItem> | null;
      if (!o || typeof o.id !== 'number' || typeof o.text !== 'string' || typeof o.created_at !== 'string') return [];
      const photos = Array.isArray(o.photos) ? o.photos.filter(isPhotoRef) : [];
      if (!o.text && photos.length === 0) return [];
      return [
        {
          id: o.id,
          text: o.text,
          ...(photos.length ? { photos } : {}),
          created_at: o.created_at,
          afterId: typeof o.afterId === 'string' ? o.afterId : null,
          // Read back from storage, nothing is in flight any more: an item that
          // was mid-send when the app closed is unsent until the server says otherwise.
          state: 'not_sent',
        },
      ];
    });
  } catch {
    return [];
  }
}

/** Save the outbox. Returns false if the device wouldn't keep it (private mode, full storage). */
export function saveOutbox(storage: Storage | null | undefined, items: OutboxItem[]): boolean {
  try {
    if (!storage) return false;
    storage.setItem(OUTBOX_KEY, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

/** The id of the newest server row in a thread (server rows are the ones with string ids). */
export function lastServerId(rows: readonly ThreadRow[]): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const id = rows[i].id;
    if (typeof id === 'string') return id;
  }
  return null;
}

const samePhotos = (a: PhotoRef[] | undefined, b: PhotoRef[] | undefined): boolean => {
  const ka = (a ?? []).map((p) => p.key);
  const kb = (b ?? []).map((p) => p.key);
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
};

/** How far the device's clock may differ from the server's and still be believed. */
const CLOCK_SLACK_MS = 2 * 60_000;

/**
 * Does the server hold this message? True when its thread has a message of
 * hers with the same words and photos, sent AFTER the row that was last on
 * screen when she sent it. "After" is what stops an earlier identical message
 * ("ok") being mistaken for this one. If that marker row has scrolled out of
 * the thread the server returned, time is used instead, with slack for a
 * device clock that runs a little off.
 */
export function wasDelivered(item: OutboxItem, server: readonly ThreadRow[]): boolean {
  return vouchingRow(item, server, new Set()) !== -1;
}

/** The index of the server row that is this message, skipping rows already claimed; -1 if none. */
function vouchingRow(item: OutboxItem, server: readonly ThreadRow[], claimed: ReadonlySet<number>): number {
  const marker = item.afterId === null ? -1 : server.findIndex((r) => r.id === item.afterId);
  const markerKnown = item.afterId === null || marker !== -1;
  const sentAt = Date.parse(item.created_at);
  return server.findIndex((row, index) => {
    if (claimed.has(index)) return false;
    if (row.from !== 'elle' || row.text !== item.text || !samePhotos(row.photos, item.photos)) return false;
    if (markerKnown) return index > marker;
    const at = row.created_at ? Date.parse(row.created_at) : NaN;
    return Number.isFinite(at) && Number.isFinite(sentAt) && at >= sentAt - CLOCK_SLACK_MS;
  });
}

/**
 * Sort the outbox against the server's thread: what has arrived (and can
 * leave the outbox) and what is still waiting. Each server row can vouch for
 * one outbox item only, so two identical unsent messages aren't both waved
 * through by a single delivered one.
 */
export function settleOutbox(
  outbox: readonly OutboxItem[],
  server: readonly ThreadRow[],
): { delivered: OutboxItem[]; waiting: OutboxItem[] } {
  const delivered: OutboxItem[] = [];
  const waiting: OutboxItem[] = [];
  const claimed = new Set<number>();
  for (const item of outbox) {
    const row = vouchingRow(item, server, claimed);
    if (row === -1) waiting.push(item);
    else {
      claimed.add(row);
      delivered.push(item);
    }
  }
  return { delivered, waiting };
}

/** An outbox item as the bubble it is shown as. */
export function toUnsentRow(item: OutboxItem): UnsentRow {
  return {
    id: item.id,
    from: 'elle',
    text: item.text,
    created_at: item.created_at,
    ...(item.photos?.length ? { photos: item.photos } : {}),
    delivery: item.state,
  };
}

/**
 * The thread to show: the server's rows, then whatever is still in the outbox,
 * in the order she wrote it. This is the one place the thread is replaced from
 * the server, and it cannot drop an unsent message.
 */
export function mergeThread<T extends ThreadRow>(server: readonly T[], waiting: readonly OutboxItem[]): (T | UnsentRow)[] {
  return [...server, ...waiting.map(toUnsentRow)];
}
