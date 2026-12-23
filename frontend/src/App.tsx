import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import Markdown from 'react-markdown';
import { MD_PLUGINS, MD_COMPONENTS } from './markdown';
import { CopyBlock } from './CopyBlock';
import { OPEN_MAIL_EVENT } from './inAppLink';
import './roomStyles.ts'; // before anything else of the rooms': it fixes their styles' order
import { LINKED_ROOMS, PLAYING_TILE, SCREEN_LIST, screenOf, type Readiness } from './rooms';
import { OnDemand } from './OnDemand';
import { onDemand } from './loadOnce.ts';
import { downscalePhoto } from './photo';
import { api, apiUrl } from './api';
import { useBackLayer, useVisiblePoll } from './hooks';
import { DrawerSyncs } from './DrawerSyncs';
import type { SyncHealth } from './syncLine.ts';
import {
  SEND_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
  canSend,
  isBusy,
  lastServerId,
  loadOutbox,
  mergeThread,
  nextPhase,
  saveOutbox,
  settleOutbox,
  toUnsentRow,
  wasDelivered,
  type OutboxItem,
  type SendEvent,
  type SendPhase,
} from './frontRoomSend';
import {
  refreshDecor,
  DECOR_CHANGED_EVENT,
  getDecorMode,
  setDecorMode,
  type DecorMode,
} from './decor';
import {
  IdentityContext,
  IDENTITY_CHANGED_EVENT,
  fetchIdentity,
  storedIdentity,
  type Identity,
} from './identity';
import { dayOf, houseFormat } from '../../shared/place';
import { THINKS_WITH, DrawerNotice, SetupWizard } from './this-house';
import { monthDay } from './monthDay.ts';
import { useWorkshopTools } from './workshop';

// Code that comes when it's first wanted: the Fuse Box (desktop only, so the
// phone never fetches it). The Workshop's tools are in workshop.tsx, and the
// rooms' own in rooms.tsx.
const fuseBox = onDemand(() => import('./FuseBox').then((m) => m.FuseBox));

// Labels for the six moods; the baseline resolves the user's name from
// Identity at render ("Just Elle" here).
const MOODS = [
  'Just {user}',
  'Locked In',
  'Low Spoons',
  'Bad Day',
  'Bratty',
  'Leave Me Alone',
];

// The backend's canonical snake_case ids, in the same order as MOODS — the wire
// form Jay reads. Keep aligned with the taxonomy / backend mood module.
const MOOD_IDS = [
  'just_elle',
  'locked_in',
  'low_spoons',
  'bad_day',
  'bratty',
  'leave_me_alone',
];

// The shape of a room as it comes back from the backend.
type Room = {
  id: string;
  name: string;
  display_name: string;
  icon: string;
  status: string;
};

// A message in the conversation. id is a number for turns typed this session
// (Date.now()) or a string uuid for turns restored from the backend.
// created_at is the message's timestamp (ISO). From the server on restore; a
// client send-time as interim on a just-sent message, reconciled to the server
// value once persisted. Optional so a stray construction never breaks — the
// feed degrades quietly when it's absent. Never sent back to the brain (the
// /api/message body maps to just { from, text }), so the stored text is
// byte-for-byte unchanged.
type Message = {
  id: number | string;
  from: 'elle' | 'jay';
  text: string;
  created_at?: string;
  // Client-fabricated failure bubble ("Couldn't reach Jay…"). Rendered locally,
  // never sent anywhere, and dropped on the next history reconcile — so a
  // transient error never becomes part of Jay's canon.
  local?: boolean;
  // Elle's own message that the server isn't known to hold yet: on its way
  // ("sending") or not sent. It lives in the outbox (frontRoomSend.ts) until
  // the server has it, and a thread refresh never drops it.
  delivery?: 'sending' | 'not_sent';
  // A voice note's audio attachment (metadata.voice on the server row). The
  // text is always the transcript — the audio never replaces it.
  voice?: { key: string; chars?: number };
  // A generated image's row reference (metadata.image, from generate_image).
  // The text stays Jay's intent; the client resolves the id against the
  // Gallery and renders the picture inline once the pipeline completes.
  image?: { id: string };
  // Inbound photos Elle attached (metadata.photos): message-scoped chat/ keys
  // in R2, served through the session-gated photo route. The text is the
  // caption — may be empty. width/height reserve the bubble's aspect-ratio
  // before the bytes arrive.
  photos?: ChatPhotoRef[];
};

type ChatPhotoRef = { key: string; width?: number; height?: number };

// This device's storage, or null where it is blocked (some private modes).
function deviceStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// The uniform "this room needs …" state (Haven degradation pass): one shared
// component, honest about exactly which key/config is missing and where in the
// Fuse Box it's set. Desktop links straight to the panel; a phone says where
// to go (the Fuse Box is desktop-only by design).
function RoomNeeds({
  icon,
  room,
  needs,
  circuit,
  onOpenFuseBox,
}: {
  icon: string;
  room: string;
  needs: string;
  circuit: string;
  onOpenFuseBox: (() => void) | null;
}) {
  return (
    <div className="room-needs" role="status">
      <i className={`ti ${icon} room-needs__icon`} aria-hidden="true" />
      <div className="room-needs__title">{room} isn't wired up yet</div>
      <div className="room-needs__text">
        This room needs {needs}. Nothing is broken — the circuit just hasn't
        been flipped.
      </div>
      {onOpenFuseBox ? (
        <button className="room-needs__go" onClick={onOpenFuseBox}>
          <i className="ti ti-bolt" aria-hidden="true" /> Open the Fuse Box → {circuit}
        </button>
      ) : (
        <div className="room-needs__hint">
          Set it in the Fuse Box → {circuit} (open this house on a desktop).
        </div>
      )}
    </div>
  );
}

// Chromium fires this before its install prompt; not in the TS DOM lib yet.
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

const INSTALL_DISMISSED_KEY = 'vale-install-dismissed';

// The composer grows with what Elle writes, up to about seven lines; past
// that it scrolls internally.
const COMPOSER_MAX_HEIGHT = 160;

// Markdown (MD_PLUGINS, MD_COMPONENTS) lives in markdown.ts — shared with the
// Workshop's project write-ups. In the chat, a block has a Copy button too.
const CHAT_MD: typeof MD_COMPONENTS = {
  ...MD_COMPONENTS,
  pre: ({ children }) => <CopyBlock>{children}</CopyBlock>,
};

// ── Inline generated image (metadata.image on a Jay message) ────────────────
// The Front Room's view of a generate_image row: skeleton while the pipeline
// runs (2.5s poll against the Gallery, stopping the moment the row settles),
// the picture once complete, an honest note if it errored or was deleted. The
// full image lives in the Gallery — this card links there rather than
// duplicating the room.
type InlineImageRow = {
  status: 'pending' | 'complete' | 'error';
  storage_path: string | null;
  thumbnail_path: string | null;
  error: string | null;
  prompt_raw: string;
};
const INLINE_IMG_POLL_MS = 2_500;
const INLINE_IMG_MAX_POLLS = 360; // ~15 min, matched to the pipeline's own ceiling

function InlineImage({ imageId, onOpenGallery }: { imageId: string; onOpenGallery: () => void }) {
  const [row, setRow] = useState<InlineImageRow | null | 'missing'>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let polls = 0;
    const poll = async () => {
      polls += 1;
      try {
        const res = await api(`/gallery/images?ids=${imageId}`);
        const data = await res.json();
        if (cancelled) return;
        if (data.ok) {
          const r = (data.images ?? [])[0] as InlineImageRow | undefined;
          if (!r) {
            setRow('missing'); // deleted from the Gallery — stop asking
            return;
          }
          setRow(r);
          if (r.status !== 'pending') return; // settled — done polling
        }
      } catch {
        /* transient — keep polling */
      }
      if (polls < INLINE_IMG_MAX_POLLS) timer = window.setTimeout(poll, INLINE_IMG_POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [imageId]);

  if (row === 'missing') return null; // deleted: the text (the intent) still stands
  if (row === null || row.status === 'pending') {
    return (
      <div className="imsg imsg--pending">
        <i className="ti ti-photo" aria-hidden="true" />
        <span>making it…</span>
      </div>
    );
  }
  if (row.status === 'error') {
    return (
      <div className="imsg imsg--error">
        <i className="ti ti-photo-x" aria-hidden="true" />
        <span>didn't render — it's in the Gallery to retry</span>
        <button onClick={onOpenGallery}>Gallery</button>
      </div>
    );
  }
  const src = row.thumbnail_path ?? row.storage_path;
  return (
    <div className="imsg">
      {src && (
        <img src={apiUrl(`/gallery/file/${src}`)} alt={row.prompt_raw.slice(0, 80)} loading="lazy" />
      )}
      <button className="imsg__link" onClick={onOpenGallery}>
        <i className="ti ti-photo" aria-hidden="true" /> View in Gallery
      </button>
    </div>
  );
}

// ── Inbound photos (Front Room — Inbound Images) ────────────────────────────
// Elle's photos into the thread: attach on the composer, downscale on-device,
// upload while she's still typing, send the keys with the message. The photos
// are message attachments, never Gallery objects.

const CHAT_PHOTO_MAX_PER_MESSAGE = 4;
const CHAT_PHOTO_MAX_EDGE = 2048; // longest edge after the canvas re-encode
const CHAT_PHOTO_MAX_BYTES = 4 * 1024 * 1024; // post-encode cap — reject louder
const CHAT_PHOTO_PREVIEW_CACHE_MAX = 24;

// A composer chip: one photo being readied for the next message.
type PendingPhoto = {
  id: number;
  localUrl: string; // object URL of the downscaled blob — the chip + optimistic bubble
  status: 'uploading' | 'ready' | 'error';
  error?: string;
  key?: string; // set once the upload lands
  width: number;
  height: number;
};

// Sent photos keep rendering from their local preview (no refetch flash when
// the optimistic bubble reconciles to server rows). Keyed by R2 key; bounded,
// oldest revoked first — beyond the cache the session-gated route serves them.
const photoPreviewCache = new Map<string, string>();
function cachePhotoPreview(key: string, url: string) {
  photoPreviewCache.set(key, url);
  if (photoPreviewCache.size > CHAT_PHOTO_PREVIEW_CACHE_MAX) {
    const oldest = photoPreviewCache.keys().next().value as string;
    const gone = photoPreviewCache.get(oldest);
    photoPreviewCache.delete(oldest);
    if (gone) URL.revokeObjectURL(gone);
  }
}

// One photo in a bubble. aspect-ratio from the stored dims reserves the height
// before bytes arrive (the ResizeObserver pin covers any residual reflow); a
// failed fetch shows a quiet broken-photo note, never a spinner forever.
function ChatPhoto({ photo }: { photo: ChatPhotoRef }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="cphoto cphoto--broken">
        <i className="ti ti-photo-x" aria-hidden="true" />
        <span>photo didn't load</span>
      </div>
    );
  }
  const local = photoPreviewCache.get(photo.key);
  return (
    <img
      className="cphoto"
      src={local ?? apiUrl(`/chat/photo/${photo.key}`)}
      alt="photo"
      loading="lazy"
      style={
        photo.width && photo.height
          ? { aspectRatio: `${photo.width} / ${photo.height}` }
          : undefined
      }
      onError={() => setFailed(true)}
    />
  );
}

// ── Next event (ambient "next" tile) ────────────────────────────────────────
// The single upcoming event from /api/calendar that feeds the ambient bar.
type CalEvent = { title: string; starts_at: string; is_datetime: boolean };

// THE banked trap (see the build brief): everything on screen is the house's own time. These
// formatters use the house's clock (shared/place.ts), so an all-day row stored at
// house-midnight renders on the right date no matter what timezone the browser
// itself is in — the date never shifts under us.
const WEEKDAY_FMT = houseFormat({ weekday: 'short' }, 'en-GB'); // → "Mon"
const TIME_FMT = houseFormat({ hour: 'numeric', minute: '2-digit', hour12: true }, 'en-US');

// "9pm" / "7:15am" — matches the ambient tile's clipped style, minutes dropped
// on the hour.
function perthTime(iso: string): string {
  const parts = TIME_FMT.formatToParts(new Date(iso));
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const period = (parts.find((p) => p.type === 'dayPeriod')?.value ?? '').toLowerCase();
  return minute === '00' ? `${hour}${period}` : `${hour}:${minute}${period}`;
}

// The ambient tile value, e.g. "Reports to Admin · all day" or "Talkingtons ·
// Sat 9pm". Today drops the weekday ("9pm" / "all day"); future days lead with
// it. All in house time, so the day never drifts.
function nextLabel(ev: CalEvent, now: Date): string {
  const when = new Date(ev.starts_at);
  const isToday = dayOf(when) === dayOf(now);
  let suffix: string;
  if (ev.is_datetime) {
    const time = perthTime(ev.starts_at);
    suffix = isToday ? time : `${WEEKDAY_FMT.format(when)} ${time}`;
  } else {
    suffix = isToday ? 'all day' : WEEKDAY_FMT.format(when);
  }
  return `${ev.title} · ${suffix}`;
}

// ── Ambient weather tile — location helpers ─────────────────────────────────
// One device GPS fix, or null. All three failure modes (permission denied,
// position unavailable, timeout) fall through the error callback to null so the
// caller can take the IP-fallback path — and the timeout means it never hangs
// the tile. maximumAge lets a recent fix be reused, easing battery and the
// permission prompt.
function getDeviceFix(): Promise<GeolocationPosition | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) {
      resolve(null);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(pos),
      () => resolve(null),
      { timeout: 8000, maximumAge: 10 * 60 * 1000 },
    );
  });
}

// The device-path place name is resolved client-side from the precise fix via
// BigDataCloud's free, keyless reverse-geocode-client endpoint (no API key, no
// secret). Its fair-use policy requires calls to use the device's *current*
// location — so we only ever call with a fresh getCurrentPosition fix, and we
// cache the resulting NAME hard (a name for a coordinate is effectively static)
// keyed by rounded coords. A refresh then re-fetches only the number; a cache
// hit means we don't call the geocoder at all. We never replay stored coords
// back into the API, which is what the fair-use policy forbids.
const PLACE_CACHE_KEY = 'vale_weather_place_v1';
const PLACE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // a week — a place name barely moves
const placeCoordKey = (lat: number, lon: number) => `${lat.toFixed(2)},${lon.toFixed(2)}`;

async function placeNameFor(lat: number, lon: number): Promise<string | null> {
  const key = placeCoordKey(lat, lon);

  try {
    const raw = localStorage.getItem(PLACE_CACHE_KEY);
    if (raw) {
      const c = JSON.parse(raw) as { key: string; place: string; at: number };
      if (c.key === key && Date.now() - c.at < PLACE_CACHE_TTL_MS) return c.place;
    }
  } catch {
    /* a corrupt entry just means a cache miss — fall through and re-resolve */
  }

  // Cache miss — reverse-geocode the current fix (fair-use compliant).
  const url =
    `https://api.bigdatacloud.net/data/reverse-geocode-client` +
    `?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`reverse-geocode ${res.status}`);
  const body = (await res.json()) as {
    locality?: string;
    city?: string;
    principalSubdivision?: string;
  };
  // Most granular first (a suburb/town like "Halls Head"), then the broader
  // city, then the region — whichever first has a name.
  const place = body.locality || body.city || body.principalSubdivision || null;
  if (place) {
    try {
      localStorage.setItem(PLACE_CACHE_KEY, JSON.stringify({ key, place, at: Date.now() }));
    } catch {
      /* storage unavailable/full — fine, we just re-resolve next miss */
    }
  }
  return place;
}

// ── House time for the chat feed (the Workshop calendar keeps its own, in
// WorkshopCalendar.tsx) ─────────────────────────────────────────────────────
const DAY_MS = 24 * 60 * 60 * 1000;
// 24-hour mono times.
const AGENDA_TIME_FMT = houseFormat({ hour: '2-digit', minute: '2-digit', hour12: false }, 'en-GB');

// ── Front Room chat feed — day dividers + per-cluster times ─────────────────
// Display-only orientation for the conversation: a day divider between the
// house's days and one muted time at the head of each speaker-cluster. Same house-day
// discipline as the Workshop calendar (dayOf buckets, AGENDA_TIME_FMT renders
// 24h house time) — reused, not reinvented, because the timezone trap is identical:
// an 11pm message can be the afternoon in UTC, so anything but a house-day bucket lands the
// divider on the wrong day. The stored/sent text is untouched.
const FEED_DATE_FMT = houseFormat({ weekday: 'long', day: 'numeric', month: 'long' }, 'en-GB'); // → "Sunday 14 June"

// Same-speaker messages within this gap share one cluster head time; a wider gap
// (or a speaker change, or a new day) starts a fresh cluster.
const FEED_CLUSTER_GAP_MS = 5 * 60 * 1000;

type FeedItem =
  | { kind: 'divider'; key: string; label: string }
  | { kind: 'message'; key: string; msg: Message; time: string | null };

// A Date from an ISO string, or null if it's missing/unparseable — the guard
// that keeps a timestamp-less message from ever rendering "Invalid Date".
function parseTs(ts?: string): Date | null {
  if (!ts) return null;
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d;
}

function feedDividerLabel(dayKey: string, when: Date, now: Date): string {
  if (dayKey === dayOf(now)) return 'Today';
  if (dayKey === dayOf(now.getTime() - DAY_MS)) return 'Yesterday';
  return FEED_DATE_FMT.format(when);
}

// Interleave day dividers and cluster-head times through the message list, all
// in house time. A divider precedes the first message of each house day (so the very
// first message gets one too); a time shows at the head of each cluster — a run
// of same-speaker messages within FEED_CLUSTER_GAP_MS, also broken by a day
// change. A message with no parseable timestamp renders bare and leaves the run
// untouched, so a just-sent bubble never blanks the feed or shows "Invalid Date".
function buildFeed(messages: Message[], now: Date): FeedItem[] {
  const items: FeedItem[] = [];
  let prevDayKey: string | null = null;
  let prevFrom: string | null = null;
  let prevAt: number | null = null;

  for (const msg of messages) {
    const when = parseTs(msg.created_at);
    if (!when) {
      items.push({ kind: 'message', key: String(msg.id), msg, time: null });
      continue;
    }

    const at = when.getTime();
    const dayKey = dayOf(when);
    const newDay = dayKey !== prevDayKey;
    if (newDay) {
      items.push({
        kind: 'divider',
        key: `div-${dayKey}-${items.length}`,
        label: feedDividerLabel(dayKey, when, now),
      });
    }

    const headOfCluster =
      newDay ||
      msg.from !== prevFrom ||
      prevAt === null ||
      at - prevAt > FEED_CLUSTER_GAP_MS;

    items.push({
      kind: 'message',
      key: String(msg.id),
      msg,
      time: headOfCluster ? AGENDA_TIME_FMT.format(when) : null,
    });

    prevDayKey = dayKey;
    prevFrom = msg.from;
    prevAt = at;
  }

  return items;
}

// ── Workshop generic parent blocks ──────────────────────────────────────────
// Panel-built blocks (18 Jul brief): defs from /api/workshop/blocks, tiles
// from /api/workshop/block?name=. One renderer for every block: accent spine
// coloured by the tile's SOURCE, title, then the chosen properties — chips in
// Notion's own option colour, dates as quiet text, unsupported types as an
// honest "—". Read-only, human-eyes-only: no writes, no brain tool.
type WorkshopBlockDef = { name: string; icon: string; accents: Record<string, string> };
type TileChip = { label: string; color: string };
type TileProp =
  | { name: string; kind: 'date'; value: string | null }
  | { name: string; kind: 'chips'; chips: TileChip[] }
  | { name: string; kind: 'dash' };
type BlockTile = { id: string; url: string; title: string; source: string; props: TileProp[] };

// A tile's spine class from its source's configured VDS accent. An accent the
// CSS doesn't know (shouldn't happen — the validator gates the set) falls to
// muted rather than an unstyled bar.
const WTILE_ACCENTS = new Set(['teal', 'bronze', 'sage', 'amber', 'red', 'muted']);
function wtileSpine(def: WorkshopBlockDef | undefined, source: string): string {
  const accent = def?.accents[source] ?? 'muted';
  return `wtile__spine--${WTILE_ACCENTS.has(accent) ? accent : 'muted'}`;
}

// ── Voice notes — the compact in-bubble player ───────────────────────────────
// Streams from the session-gated /api/voice/{key} route (never a public URL).
// Custom controls in Vale Design System styling — no native <audio controls>
// chrome. The audio element is created lazily on first interaction and kept
// off-DOM; playback continuing with the screen off is desired PWA behaviour
// (the element keeps playing while the page is hidden — verified honestly on
// device, not assumed).

// "1:07" — a compact m:ss for the player's time label.
function voiceTime(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// One voice note plays at a time: starting one pauses whichever was playing.
let activeVoiceAudio: HTMLAudioElement | null = null;

function VoicePlayer({ voiceKey, autoPlay }: { voiceKey: string; autoPlay?: boolean }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  // Lazily build the audio element, wired to keep this player's state true.
  // preload="metadata" fetches just enough for the duration label without
  // pulling the whole clip before Elle ever taps play.
  const ensureAudio = useCallback((): HTMLAudioElement => {
    if (audioRef.current) return audioRef.current;
    const audio = new Audio(apiUrl(`/voice/${voiceKey}`));
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(audio.duration)) setDuration(audio.duration);
    });
    audio.addEventListener('timeupdate', () => setElapsed(audio.currentTime));
    audio.addEventListener('play', () => {
      if (activeVoiceAudio && activeVoiceAudio !== audio) activeVoiceAudio.pause();
      activeVoiceAudio = audio;
      setPlaying(true);
    });
    audio.addEventListener('pause', () => setPlaying(false));
    audio.addEventListener('ended', () => {
      setPlaying(false);
      setElapsed(0);
      audio.currentTime = 0;
    });
    audioRef.current = audio;
    return audio;
  }, [voiceKey]);

  // A just-rendered "Say this" performance plays immediately — she asked for
  // it out loud. Restored notes render quietly and wait for a tap.
  useEffect(() => {
    if (autoPlay) ensureAudio().play().catch(() => {});
    const audio = audioRef.current;
    return () => audio?.pause();
    // Mount-only by design: autoPlay describes the moment of first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggle() {
    const audio = ensureAudio();
    if (audio.paused) audio.play().catch((err) => console.error('Voice playback failed:', err));
    else audio.pause();
  }

  // Tap the track to seek. Only meaningful once the duration is known.
  function seek(e: React.MouseEvent<HTMLDivElement>) {
    const audio = ensureAudio();
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || !duration) return;
    const ratio = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
    audio.currentTime = ratio * duration;
    setElapsed(audio.currentTime);
  }

  const progress = duration ? Math.min(elapsed / duration, 1) : 0;
  return (
    <div className="voice">
      <button
        className="voice__btn"
        aria-label={playing ? 'Pause voice note' : 'Play voice note'}
        onClick={toggle}
      >
        <i className={`ti ${playing ? 'ti-player-pause' : 'ti-player-play'}`} aria-hidden="true" />
      </button>
      <div className="voice__track" ref={trackRef} onClick={seek}>
        <div className="voice__fill" style={{ width: `${progress * 100}%` }} />
      </div>
      <span className="voice__time">
        {playing || elapsed > 0
          ? voiceTime(elapsed)
          : duration !== null
            ? voiceTime(duration)
            : '·:··'}
      </span>
    </div>
  );
}

// ── Where the house opens ───────────────────────────────────────────────────
// The landing room is house config (landing_room, set in the Fuse Box) that
// GET /api/rooms reports. This device keeps the last answer so a reload
// opens straight onto it; the first-ever load guesses the Front Room until
// the answer lands. Storage can throw (private mode) — never fatal.
const LANDING_CACHE_KEY = 'vale.landing_room';
function cachedLandingRoom(): string {
  try {
    return localStorage.getItem(LANDING_CACHE_KEY) || 'front_room';
  } catch {
    return 'front_room';
  }
}
function rememberLandingRoom(room: string) {
  try {
    localStorage.setItem(LANDING_CACHE_KEY, room);
  } catch {
    /* this device just won't remember */
  }
}

// Deep-link: a mail-notification tap opens /?room=post_box — the app opens
// there instead of the landing room. Unknown values are ignored.
function deepLinkedRoom(): string | null {
  const room = new URLSearchParams(window.location.search).get('room');
  if (room && LINKED_ROOMS.includes(room)) return room;
  // The Fuse Box deep-link honours the desktop gate: below lg it's refused,
  // opening on the landing room like any unknown ?room value.
  if (room === 'fusebox' && window.matchMedia('(min-width: 1024px)').matches) return room;
  return null;
}

function App() {
  const [ambientOpen, setAmbientOpen] = useState(true);
  const [moodIndex, setMoodIndex] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // First-run state (Haven fork): 'checking' until /api/setup/status answers,
  // 'required' renders the wizard instead of the house. Our install answers
  // false without a DB read, so this settles instantly.
  const [setupState, setSetupState] = useState<'checking' | 'required' | 'ready'>('checking');
  // The house's names — last-good from storage for first paint, reconciled
  // from /api/identity on load. Every label below resolves through this.
  const [identity, setIdentity] = useState<Identity>(storedIdentity);
  // Which capabilities the install holds, for the rooms' honest empty states.
  // Which capabilities the install holds (GET /api/readiness). null = not loaded:
  // rooms render normally until the truth arrives (never a false "needs its key" flash).
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  // Cron-worker health for the quiet drawer-footer line (Wave 3C surface).
  const [syncHealth, setSyncHealth] = useState<{ rows: SyncHealth[]; readAt: number } | null>(null);
  // The thread starts with whatever is still in the outbox, so a message that
  // never sent is on screen after a reload even before (or without) the server.
  const [messages, setMessages] = useState<Message[]>(() => mergeThread<Message>([], loadOutbox(deviceStorage())));
  const [input, setInput] = useState('');
  const [rooms, setRooms] = useState<Room[]>([]);
  // Which room is showing. Only Front Room and Workshop are live; both views
  // stay mounted (see the stage below), so switching never tears down the
  // other room's state — the Phase 3 promise: Front Room's conversation
  // survives a trip to the Workshop and back.
  // Where the house opens (17 Oct 2026): the landing_room setting, which
  // GET /api/rooms carries. This device remembers the last answer so a reload
  // opens straight onto it; a deep link (?room=) still wins over both.
  const [landingRoom, setLandingRoom] = useState(cachedLandingRoom);
  const deepLinkRef = useRef<string | null>(null);
  // Which circuit the Fuse Box opens at, when something outside it sends her to one.
  const [fuseboxAt, setFuseboxAt] = useState<{ view: string } | null>(null);
  const [activeRoom, setActiveRoom] = useState(() => {
    deepLinkRef.current = deepLinkedRoom();
    return deepLinkRef.current ?? cachedLandingRoom();
  });
  // The rooms opened so far. A room's screen is only made once it's been opened.
  const [opened, setOpened] = useState<readonly string[]>([activeRoom]);
  if (!opened.includes(activeRoom)) setOpened([...opened, activeRoom]);
  // An email a task link asked to open (inAppLink.ts); the mail room clears it.
  const [postboxMailId, setPostboxMailId] = useState<string | null>(null);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (!id) return;
      setPostboxMailId(id);
      setActiveRoom('post_box');
    };
    window.addEventListener(OPEN_MAIL_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_MAIL_EVENT, onOpen);
  }, []);
  // A Journal entry the Noticeboard asked to open; the Journal tool clears it.
  const [journalOpenId, setJournalOpenId] = useState<string | null>(null);
  // The Workshop's open tool, or null for the card stack. Kept in app state so
  // it persists across room switches rather than resetting on re-entry.
  const [activeTool, setActiveTool] = useState<string | null>(null);
  // The next upcoming event for the ambient "next" tile; null until loaded or
  // when nothing's coming up.
  const [nextEvent, setNextEvent] = useState<CalEvent | null>(null);
  // Current conditions for the ambient weather tile. null until the first fetch
  // lands; `place` is null when no name resolved (the temp + condition still
  // show). Kept as last-good across a failed refresh — never blanked.
  const [weather, setWeather] = useState<{
    temp: number;
    condition: string;
    place: string | null;
  } | null>(null);
  // The ambient "playing" tile — what Elle's playing, from Navidrome. null until the first
  // fetch lands; kept as last-good across a failed refresh — never blanked.
  // track === null with a loaded state means genuinely idle (nothing playing),
  // which renders quietly, not as an error.
  const [nowPlaying, setNowPlaying] = useState<{
    playing: boolean;
    track: string | null;
    artist: string | null;
  } | null>(null);
  // Generic parent blocks (18 Jul) — panel-built blocks that join the tool
  // bar beside the bespoke three. Defs (name/icon/accents) load with the
  // room; each block's tiles load when it's opened. null = not loaded yet.
  const [wsBlockDefs, setWsBlockDefs] = useState<WorkshopBlockDef[] | null>(null);
  const [blockTiles, setBlockTiles] = useState<Record<string, BlockTile[]>>({});
  const [blockErrors, setBlockErrors] = useState<Record<string, boolean>>({});
  const [thinking, setThinking] = useState(false);
  // The tool-round status from the reply stream: while the brain is off looking
  // something up, the "…" placeholder reads "(looking that up…)" instead.
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  // "Say this" — the on-demand voice render of an existing Jay message. One
  // render in flight at a time (it's an ElevenLabs call, not a toggle);
  // justSaidId marks the message whose fresh player should autoplay — she
  // asked to hear it, so it speaks. sayErrorId flashes an honest, transient
  // failure note under the message that couldn't render.
  const [sayingId, setSayingId] = useState<string | null>(null);
  const [sayErrorId, setSayErrorId] = useState<string | null>(null);
  const [justSaidId, setJustSaidId] = useState<string | null>(null);
  // Where the current exchange stands (frontRoomSend.ts): idle, sending,
  // streaming or failed. The ref is the live value for code that runs outside
  // a render (the history reconcile, a second tap in the same instant); the
  // state is what the screen draws from. movePhase keeps the two together.
  const [sendPhase, setSendPhase] = useState<SendPhase>('idle');
  const sendPhaseRef = useRef<SendPhase>('idle');
  const movePhase = useCallback((event: SendEvent) => {
    const next = nextPhase(sendPhaseRef.current, event);
    sendPhaseRef.current = next;
    setSendPhase(next);
  }, []);
  // Her messages the server isn't known to hold yet, saved on the device.
  const outboxRef = useRef<OutboxItem[]>(loadOutbox(deviceStorage()));
  const setOutbox = useCallback((next: OutboxItem[]) => {
    outboxRef.current = next;
    if (!saveOutbox(deviceStorage(), next) && next.length) {
      console.warn('This device would not save the unsent message; it will not survive a reload.');
    }
  }, []);
  // The request in flight, so Stop and the timeouts can end the wait.
  const flightRef = useRef<{ controller: AbortController; reason: 'stop' | 'timeout' | null } | null>(null);
  // Remove on an unsent message takes two taps; this is the one that's armed.
  const [armedRemoveId, setArmedRemoveId] = useState<number | null>(null);
  // What the last "Check again" found, for the line under an unanswered thread.
  const [checkNote, setCheckNote] = useState<'checking' | 'nothing' | 'unreachable' | null>(null);
  // The one place the thread is replaced from the server. What has arrived
  // leaves the outbox; what hasn't stays on screen, whatever the server says.
  const applyServerThread = useCallback(
    (rows: Message[]) => {
      const { waiting } = settleOutbox(outboxRef.current, rows);
      if (waiting.length !== outboxRef.current.length) setOutbox(waiting);
      setMessages(mergeThread<Message>(rows, waiting));
      setCheckNote(null);
    },
    [setOutbox],
  );
  const [online, setOnline] = useState(() => navigator.onLine);
  const [installEvent, setInstallEvent] =
    useState<BeforeInstallPromptEvent | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const convoRef = useRef<HTMLElement>(null);
  const convoThreadRef = useRef<HTMLDivElement>(null);
  // Pinned = Elle is at (or near) the bottom of the thread. While pinned the
  // view follows whatever changes height next — a new bubble, an inline image
  // resolving, the composer growing. Once she scrolls up to read, it stays put.
  const convoPinnedRef = useRef(true);

  const onConvoScroll = () => {
    const el = convoRef.current;
    if (!el) return;
    convoPinnedRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  // Keep the newest message in view. WAS a scrollIntoView on [messages] — one
  // scroll per append, fired before late-arriving height (an inline image
  // resolving, a voice player mounting, a font swap) grew the thread under it,
  // which left the view stranded a few messages short. NOW a ResizeObserver on
  // the thread AND the scrollport: any height change while pinned re-pins, so
  // the bottom stays the bottom — and scrolling up to read is respected,
  // because an unpinned view is never yanked.
  useEffect(() => {
    const el = convoRef.current;
    const thread = convoThreadRef.current;
    if (!el || !thread) return;
    const ro = new ResizeObserver(() => {
      if (convoPinnedRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(thread);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Grow the composer to fit its content, capped at COMPOSER_MAX_HEIGHT.
  function autosizeComposer() {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT)}px`;
  }

  // ── Composer photos (Inbound Images) ──────────────────────────────────────
  // Chips above the composer: each attached photo downscales on-device then
  // uploads while Elle is still typing. A failed upload is a chip-level error
  // — the message stays sendable without it.
  const [pendingPhotos, setPendingPhotos] = useState<PendingPhoto[]>([]);
  const [photoNotice, setPhotoNotice] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const photoChipId = useRef(0);

  // Transient composer-level note (too many photos, a file that won't decode).
  function flashPhotoNotice(text: string) {
    setPhotoNotice(text);
    setTimeout(() => setPhotoNotice((cur) => (cur === text ? null : cur)), 5000);
  }

  async function attachPhotos(list: FileList | File[] | null) {
    if (!list?.length) return;
    const room = CHAT_PHOTO_MAX_PER_MESSAGE - pendingPhotos.length;
    const files = Array.from(list);
    if (files.length > room) {
      flashPhotoNotice(`${CHAT_PHOTO_MAX_PER_MESSAGE} photos per message — the rest didn't attach`);
    }
    for (const file of files.slice(0, Math.max(0, room))) {
      let scaled: { blob: Blob; width: number; height: number };
      try {
        scaled = await downscalePhoto(file, CHAT_PHOTO_MAX_EDGE, CHAT_PHOTO_MAX_BYTES);
      } catch (err) {
        flashPhotoNotice(err instanceof Error ? err.message : "couldn't read that photo");
        continue;
      }
      const id = ++photoChipId.current;
      const localUrl = URL.createObjectURL(scaled.blob);
      setPendingPhotos((prev) => [
        ...prev,
        { id, localUrl, status: 'uploading', width: scaled.width, height: scaled.height },
      ]);
      // One POST per photo: chip-level status, chip-level errors, no batch
      // failing the lot. Uploads overlap with typing.
      void (async () => {
        try {
          const fd = new FormData();
          fd.append('photos', scaled.blob, 'photo');
          fd.append('dims', JSON.stringify([{ width: scaled.width, height: scaled.height }]));
          const res = await api('/chat/photos', { method: 'POST', body: fd });
          const data = await res.json();
          const key = data.ok ? data.photos?.[0]?.key : undefined;
          if (typeof key !== 'string') throw new Error(data.error ?? 'upload failed');
          setPendingPhotos((prev) =>
            prev.map((p) => (p.id === id ? { ...p, status: 'ready', key } : p)),
          );
        } catch (err) {
          setPendingPhotos((prev) =>
            prev.map((p) =>
              p.id === id
                ? {
                    ...p,
                    status: 'error',
                    error: err instanceof Error ? err.message : 'upload failed',
                  }
                : p,
            ),
          );
        }
      })();
    }
  }

  function removePendingPhoto(id: number) {
    setPendingPhotos((prev) => {
      const gone = prev.find((p) => p.id === id);
      if (gone) URL.revokeObjectURL(gone.localUrl);
      return prev.filter((p) => p.id !== id);
    });
  }

  // The light switch (Décor circuit, Haven-ready): the worn MODE is device
  // dressing — this device's localStorage, never a row. The boot script
  // already applied it before first paint; this state just keeps the drawer
  // switch honest about which way it points.
  const [decorMode, setDecorModeState] = useState<DecorMode>(getDecorMode);
  const toggleDecorMode = () => {
    const next: DecorMode = decorMode === 'light' ? 'dark' : 'light';
    setDecorMode(next);
    setDecorModeState(next);
  };

  // The Décor runtime: confirm the worn theme on load (the shell already
  // painted from the Worker's injection or the last-good copy — this is the
  // reconcile, not the first paint), re-check on return to a visible tab
  // (60s throttle, the house's uniform cadence), and re-dress immediately
  // when the Fuse Box announces a panel-side change.
  useEffect(() => {
    let lastFetch = Date.now();
    void refreshDecor();
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetch > 60_000) {
        lastFetch = Date.now();
        void refreshDecor();
      }
    };
    const onChanged = () => {
      lastFetch = Date.now();
      void refreshDecor();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(DECOR_CHANGED_EVENT, onChanged);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(DECOR_CHANGED_EVENT, onChanged);
    };
  }, []);

  // Track connectivity for the offline state. The service worker serves the
  // cached shell offline; this is what tells Elle that Jay isn't reachable.
  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  // Install affordance: stash Chromium's beforeinstallprompt so we can offer
  // it in our own UI. Never shown once installed (standalone) or after Elle
  // has dismissed it. iOS never fires this — it goes via Share → Add to Home
  // Screen, covered by the meta tags in index.html.
  useEffect(() => {
    if (
      window.matchMedia('(display-mode: standalone)').matches ||
      localStorage.getItem(INSTALL_DISMISSED_KEY)
    ) {
      return;
    }
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setInstallEvent(null);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  async function install() {
    if (!installEvent) return;
    await installEvent.prompt();
    await installEvent.userChoice; // either way, the event is spent
    setInstallEvent(null);
  }

  function dismissInstall() {
    localStorage.setItem(INSTALL_DISMISSED_KEY, '1');
    setInstallEvent(null);
  }

  // Advance the mood tile and persist the new value so Jay reads it. Best-effort
  // — a failed write leaves the tile where it is locally; it'll reconcile on the
  // next load. Tapping is how Elle tells Jay which Jay to be.
  // moodTouchedAt guards the ambient poll below: a tick already in flight when
  // Elle taps would carry the pre-tap mood, so server reads inside the guard
  // window are ignored (the POST + the next tick reconcile).
  const moodTouchedAt = useRef(0);
  function cycleMood() {
    const next = (moodIndex + 1) % MOODS.length;
    setMoodIndex(next);
    moodTouchedAt.current = Date.now();
    api(`/mood`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mood: MOOD_IDS[next] }),
    }).catch((err) => console.error('Failed to set mood:', err));
  }

  // Run once when the app loads: fetch the room catalogue from the backend.
  // Array-guarded: on a virgin install this API answers 403 (setup first),
  // and an undefined catalogue must never reach render.
  useEffect(() => {
    api(`/rooms`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data?.rooms)) setRooms(data.rooms);
        // The landing room. The first room shown was a guess (this device's
        // last answer, or the Front Room); follow the real one unless a deep
        // link chose the room or she's already moved.
        const landing = typeof data?.landing_room === 'string' ? data.landing_room : null;
        if (landing) {
          const guess = cachedLandingRoom();
          setLandingRoom(landing);
          rememberLandingRoom(landing);
          if (!deepLinkRef.current) setActiveRoom((cur) => (cur === guess ? landing : cur));
        }
      })
      .catch((err) => console.error('Failed to load rooms:', err));
  }, []);

  // First-run check (Haven fork): a virgin install renders the wizard instead
  // of the house. Answers pre-gate; a failed check assumes a configured house
  // (the gate will still do its job).
  useEffect(() => {
    api(`/setup/status`)
      .then((res) => res.json())
      .then((data) => setSetupState(data?.setup_required ? 'required' : 'ready'))
      .catch(() => setSetupState('ready'));
  }, []);

  // The names + capability truth, once at boot — and again whenever the Fuse
  // Box saves the profile, so a rename follows everywhere with no reload.
  useEffect(() => {
    const loadIdentityProfile = () =>
      void fetchIdentity().then((profile) => {
        if (profile) setIdentity(profile);
      });
    loadIdentityProfile();
    api(`/readiness`)
      .then((res) => res.json())
      .then((data) => {
        if (data?.ok && data.readiness) setReadiness(data.readiness as Readiness);
      })
      .catch(() => {
        /* stays null — rooms render without gating */
      });
    window.addEventListener(IDENTITY_CHANGED_EVENT, loadIdentityProfile);
    return () => window.removeEventListener(IDENTITY_CHANGED_EVENT, loadIdentityProfile);
  }, []);

  // The Fuse Box is desktop-only (v0.3 brief): long-form curation on a phone
  // is hostile. `lg` = 1024px. Ergonomics, NOT security — the lock is the
  // server-side side gate; this just decides whether the panel renders.
  const [isDesktop, setIsDesktop] = useState(
    () => window.matchMedia('(min-width: 1024px)').matches,
  );
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktop(mq.matches);
    mq.addEventListener('change', sync);
    // Some embedded webviews resize the viewport without dispatching
    // matchMedia change events; a plain resize listener catches those.
    window.addEventListener('resize', sync);
    return () => {
      mq.removeEventListener('change', sync);
      window.removeEventListener('resize', sync);
    };
  }, []);
  // Shrinking below lg while in the Fuse Box bounces to the landing room —
  // the panel unmounts, never lingers half-rendered on a phone.
  useEffect(() => {
    if (!isDesktop && activeRoom === 'fusebox') setActiveRoom(landingRoom);
  }, [isDesktop, activeRoom, landingRoom]);

  // The phone's Back button walks back through the house instead of closing
  // the app: drawer first, then an open Workshop tool, then the room itself
  // (every room backs out to the landing room — the Noticeboard, or the
  // Front Room if that's where the house opens). Rooms register their own
  // sub-views (an open message, a Notebook page) on top of these.
  useBackLayer(drawerOpen, () => setDrawerOpen(false), 100);
  useBackLayer(activeRoom === 'workshop' && activeTool !== null, () => setActiveTool(null), 20);
  useBackLayer(activeRoom !== landingRoom, () => setActiveRoom(landingRoom), 10);

  // The thread is server-owned: restore it on load AND on every foreground, so
  // picking up the phone after chatting on the desktop simply shows the thread.
  // The reconcile replaces the server's part of the thread (dropping any
  // local-only error note) and keeps every unsent message of hers on screen.
  // It stands down for the whole of an exchange — from the tap until the reply
  // has finished — so it can't replace a reply that is still arriving. It also
  // runs when the connection comes back, which is when an unsent message can
  // first be checked against the server.
  useEffect(() => {
    let cancelled = false;
    const reconcile = () => {
      if (isBusy(sendPhaseRef.current)) return;
      api('/history?limit=200')
        .then((res) => res.json())
        .then((data) => {
          if (cancelled || !data.ok || !Array.isArray(data.messages)) return;
          if (isBusy(sendPhaseRef.current)) return; // a send began while this was on its way
          applyServerThread(data.messages);
        })
        .catch((err) => console.error('Failed to load history:', err));
    };
    reconcile();
    const onVis = () => document.visibilityState === 'visible' && reconcile();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', reconcile);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', reconcile);
    };
  }, [applyServerThread]);

  // (Mood's load-and-foreground refetch now rides the single ambient poll below.)

  // Cron-worker health for the drawer footer — load on mount + foreground.
  useEffect(() => {
    const load = () => {
      api('/sync-health')
        .then((r) => r.json())
        .then((d) => {
          if (d.ok && Array.isArray(d.health)) setSyncHealth({ rows: d.health, readAt: Date.now() });
        })
        .catch(() => {});
    };
    load();
    const onVis = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // ── The ambient bar, one wake per tick ──────────────────────────────────────
  // One 30s useVisiblePoll against GET /api/ambient replaces the four separate
  // fetch loops the tiles used to run (next 5m / weather 15m / now-playing 30s /
  // mood on-load+foreground). The Worker's per-source caches make the fast
  // cadence free for the slow sources, and the phone radio wakes ONCE per tick
  // instead of three times. Fields are per-source null on failure, so every tile
  // keeps its own last-good rather than one dead upstream blanking the bar.
  // Device GPS + client-side place naming keep their old semantics: the fix is
  // reused within its maximumAge, and the place NAME is cached hard by rounded
  // coords (fair-use: stored coords are never replayed into the geocoder).
  const ambientPoll = useCallback(async () => {
    try {
      const fix = await getDeviceFix();
      const coords = fix ? `?lat=${fix.coords.latitude}&lon=${fix.coords.longitude}` : '';
      const [res, place] = await Promise.all([
        api(`/ambient${coords}`).then((r) => r.json()),
        fix
          ? placeNameFor(fix.coords.latitude, fix.coords.longitude).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (!res.ok) return false;

      // next is wrapped ({ event }) so null can mean "calendar read failed this
      // tick, keep last-good" while { event: null } means "genuinely nothing
      // coming up, clear the tile" — the old route's distinction, preserved.
      if (res.next) setNextEvent(res.next.event ?? null);

      if (res.weather) {
        setWeather((prev) => ({
          temp: res.weather.temp,
          condition: res.weather.condition,
          // Device path: the precise client-side name wins. IP path: the Worker's
          // coarse cf place. Either way a miss keeps the last-good label.
          place: place ?? res.weather.place ?? prev?.place ?? null,
        }));
      }

      if (res.nowPlaying) setNowPlaying(res.nowPlaying);

      // Mood rides along — but never clobbers a tap (see moodTouchedAt above).
      if (res.mood && Date.now() - moodTouchedAt.current > 10_000) {
        const i = MOOD_IDS.indexOf(res.mood);
        if (i >= 0) setMoodIndex(i);
      }
      return true;
    } catch (err) {
      // Last-good stays everywhere — a failed tick never blanks a tile.
      console.error('Failed to load ambient bar:', err);
      return false;
    }
  }, []);
  // Not before the house is set up: it asks the device where it is, and somebody still
  // moving in shouldn't be asked that by a page they can't see.
  useVisiblePoll(ambientPoll, 30_000, setupState === 'ready');

  // Interleave day dividers + cluster times through the chat feed for render.
  // Recomputed when the thread changes.
  const feedItems = useMemo(() => buildFeed(messages, new Date()), [messages]);
  // How the settled thread ends (her unsent bubbles aside): on a message of
  // hers with no reply after it, on a note that a reply didn't arrive, or
  // (null) on a reply, as it should.
  const threadTail = useMemo((): 'unanswered' | 'note' | null => {
    const settled = messages.filter((m) => !m.delivery);
    const last = settled[settled.length - 1];
    if (!last) return null;
    if (last.local) return 'note';
    return last.from === 'elle' ? 'unanswered' : null;
  }, [messages]);

  const workshopOpen = activeRoom === 'workshop';
  const workshopTools = useWorkshopTools({
    open: workshopOpen,
    activeTool,
    next: nextEvent ? nextLabel(nextEvent, new Date()) : 'Nothing coming up',
    readiness,
    openId: journalOpenId,
    onOpenedId: () => setJournalOpenId(null),
  });

  // Load the generic block defs whenever the Workshop is open — they draw the
  // panel-built tool cards beside the bespoke three. Same room-entry +
  // foreground-refresh discipline as Projects; a failed refresh keeps the
  // last-good defs rather than dropping cards from the bar.
  useEffect(() => {
    if (!workshopOpen) return;
    let cancelled = false;
    function load() {
      api(`/workshop/blocks`)
        .then((res) => res.json())
        .then((data) => {
          if (cancelled) return;
          if (data.ok && Array.isArray(data.blocks)) setWsBlockDefs(data.blocks);
        })
        .catch((err) => console.error('Failed to load workshop blocks:', err));
    }
    load();
    function refreshIfVisible() {
      if (document.visibilityState === 'visible') load();
    }
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [workshopOpen]);

  // Load an open generic block's tiles. The server merges + sorts behind a
  // ~60s cache with last-good, so this stays a thin fetch; a failed refresh
  // keeps the last-good list (blockErrors only styles the never-loaded state).
  const genericBlockOpen =
    workshopOpen && activeTool !== null && (wsBlockDefs ?? []).some((b) => b.name === activeTool)
      ? activeTool
      : null;
  useEffect(() => {
    if (!genericBlockOpen) return;
    const name = genericBlockOpen;
    let cancelled = false;
    function load() {
      api(`/workshop/block?name=${encodeURIComponent(name)}`)
        .then((res) => res.json())
        .then((data) => {
          if (cancelled) return;
          if (data.ok && Array.isArray(data.tiles)) {
            setBlockTiles((t) => ({ ...t, [name]: data.tiles }));
            setBlockErrors((e) => ({ ...e, [name]: false }));
          } else {
            setBlockErrors((e) => ({ ...e, [name]: true }));
          }
        })
        .catch((err) => {
          if (cancelled) return;
          console.error('Failed to load block tiles:', err);
          setBlockErrors((e) => ({ ...e, [name]: true }));
        });
    }
    load();
    function refreshIfVisible() {
      if (document.visibilityState === 'visible') load();
    }
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [genericBlockOpen]);

  // The cards: the Workshop's own tools plus every panel-built block, in config
  // order. A block's line names its source count — real data, no invented number,
  // same honesty rule as the tools' own.
  const workshopCards = [
    ...workshopTools.filter((t) => !t.dormant),
    ...(wsBlockDefs ?? []).map((b) => {
      const n = Object.keys(b.accents).length;
      return { name: b.name, icon: b.icon, sub: `${n} source${n === 1 ? '' : 's'}` };
    }),
  ];
  const openTool = workshopTools.find((t) => t.name === activeTool);

  // "Say this": render an existing Jay message through the voice pipeline (no
  // brain involvement) and attach the audio to that message. Idempotent both
  // ends — the affordance only shows on messages without audio, and the server
  // returns the stored attachment rather than re-rendering if asked twice.
  // Only server-persisted messages qualify (string ids): a just-streamed bubble
  // gets its server id from the post-exchange reconcile moments later.
  async function sayThis(id: string) {
    if (sayingId) return;
    setSayingId(id);
    setSayErrorId(null);
    try {
      const res = await api('/voice/say', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message_id: id }),
      });
      const data = await res.json();
      if (data.ok && data.voice?.key) {
        setJustSaidId(id);
        setMessages((prev) =>
          prev.map((m) => (m.id === id ? { ...m, voice: { key: data.voice.key } } : m)),
        );
        return;
      }
      throw new Error(data.error ?? 'render failed');
    } catch (err) {
      // Honest and quiet: a small transient note on the message, no fake audio.
      console.error('Say-this failed:', err);
      setSayErrorId(id);
      setTimeout(() => setSayErrorId((cur) => (cur === id ? null : cur)), 4000);
    } finally {
      setSayingId(null);
    }
  }

  // Ask the server for the thread. null = it couldn't be asked, or (the dev
  // sandbox, which restores nothing by design) there is no server thread to
  // compare against. Either way: not known.
  async function fetchServerThread(signal?: AbortSignal): Promise<Message[] | null> {
    try {
      const data = await api('/history?limit=200', signal ? { signal } : undefined).then((r) => r.json());
      return data.ok && Array.isArray(data.messages) && data.messages.length > 0 ? (data.messages as Message[]) : null;
    } catch {
      return null;
    }
  }

  async function send() {
    const text = input.trim();
    // The photos riding this message: uploaded chips only. Error chips are
    // dropped (their honest note already showed); an upload still in flight
    // blocks the send button below, so none are silently left behind.
    const readyPhotos = pendingPhotos.filter(
      (p): p is PendingPhoto & { key: string } => p.status === 'ready' && !!p.key,
    );
    // Ignore empty sends (no text AND no photos), a send while an exchange is
    // in flight (the ref, so two taps in the same instant can't both pass),
    // and offline sends — no fake replies. Uploading chips also hold the send.
    if ((!text && !readyPhotos.length) || !canSend(sendPhaseRef.current) || !navigator.onLine) return;
    if (pendingPhotos.some((p) => p.status === 'uploading')) return;
    const photos: ChatPhotoRef[] = readyPhotos.map(({ key, width, height }) => ({
      key,
      width,
      height,
    }));
    // The optimistic bubble (and the reconciled server row after it) renders
    // from the local preview — no flash while the server copy first loads.
    for (const p of readyPhotos) cachePhotoPreview(p.key, p.localUrl);
    setPendingPhotos((prev) => {
      // Error chips die with the send; their object URLs go with them.
      for (const p of prev) {
        if (p.status === 'error') URL.revokeObjectURL(p.localUrl);
      }
      return [];
    });
    // Sending re-pins: wherever she'd scrolled to, her own message belongs in view.
    convoPinnedRef.current = true;
    // Into the outbox BEFORE anything is sent, so the words exist somewhere
    // safe from this moment on. The bubble is drawn from the outbox item and
    // says "Sending…" until the server has it.
    const item: OutboxItem = {
      id: Date.now(),
      text,
      ...(photos.length ? { photos } : {}),
      created_at: new Date().toISOString(),
      afterId: lastServerId(messages),
      state: 'sending',
    };
    setOutbox([...outboxRef.current, item]);
    setMessages((prev) => [...prev, toUnsentRow(item)]);
    setInput('');
    // Collapse the composer back to a single line for the next message.
    if (composerRef.current) composerRef.current.style.height = 'auto';
    await deliver(item);
  }

  // "Try again" on a message that didn't send.
  async function retryUnsent(id: number) {
    const item = outboxRef.current.find((i) => i.id === id);
    if (!item || !canSend(sendPhaseRef.current)) return;
    movePhase('send');
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, delivery: 'sending' } : m)));
    // It may have arrived after all — a failed request doesn't prove it
    // didn't — so ask the server before sending it a second time.
    const rows = await fetchServerThread();
    if (rows && wasDelivered(item, rows)) {
      applyServerThread(rows);
      movePhase('accepted');
      movePhase('finished');
      return;
    }
    convoPinnedRef.current = true;
    await deliver(item);
  }

  // "Remove" on a message that didn't send. Two taps: these are her words.
  function removeUnsent(id: number) {
    if (armedRemoveId !== id) {
      setArmedRemoveId(id);
      window.setTimeout(() => setArmedRemoveId((cur) => (cur === id ? null : cur)), 4000);
      return;
    }
    setArmedRemoveId(null);
    setOutbox(outboxRef.current.filter((i) => i.id !== id));
    setMessages((prev) => prev.filter((m) => m.id !== id));
  }

  // The Stop button: end the app's wait for this exchange.
  function stopWaiting() {
    const flight = flightRef.current;
    if (!flight) return;
    flight.reason ??= 'stop';
    flight.controller.abort();
  }

  // "Check again" under a thread that ends without a reply: ask the server
  // whether one has landed since.
  async function checkAgain() {
    if (isBusy(sendPhaseRef.current)) return;
    setCheckNote('checking');
    const rows = await fetchServerThread();
    if (isBusy(sendPhaseRef.current)) return; // she sent something meanwhile
    if (!rows) {
      setCheckNote('unreachable');
      return;
    }
    applyServerThread(rows);
    if (rows[rows.length - 1]?.from !== 'jay') setCheckNote('nothing');
  }

  // One exchange: send her message, then read the reply as it arrives.
  async function deliver(item: OutboxItem) {
    const { text, photos = [] } = item;
    const elleId = item.id;
    // Ids are captured HERE, synchronously — never inside a state updater.
    // React flushes updaters later, so a Date.now() inside one can land a
    // millisecond after a Date.now() outside it and collide.
    const jayId = Math.max(Date.now(), elleId) + 1;
    const noteId = jayId + 1;

    movePhase('send');
    setCheckNote(null);
    setMessages((prev) => prev.map((m) => (m.id === elleId ? { ...m, delivery: 'sending' } : m)));
    setThinking(true);
    setToolStatus(null);

    // The wait can be ended two ways: she taps Stop, or nothing arrives for too
    // long. Both abort the request; `reason` says which.
    const flight: { controller: AbortController; reason: 'stop' | 'timeout' | null } = {
      controller: new AbortController(),
      reason: null,
    };
    flightRef.current = flight;
    let watchdog: number | null = null;
    const stopWatch = () => {
      if (watchdog !== null) clearTimeout(watchdog);
      watchdog = null;
    };
    const waitUpTo = (ms: number) => {
      stopWatch();
      watchdog = window.setTimeout(() => {
        flight.reason ??= 'timeout';
        flight.controller.abort();
      }, ms);
    };

    let accepted = false; // the server has her message
    let finished = false; // the reply arrived whole

    // Jay's reply is typed into one bubble. Deltas arrive in BURSTS (the API
    // sends a few words at a time, and several bursts can share one network
    // packet), which reads as jumpy — so incoming text lands in `pending` and a
    // steady 35ms drain feeds the bubble a few characters per tick, taking
    // proportionally bigger bites when a backlog builds so the typing never falls
    // far behind the live reply.
    // `received` = any text has arrived; `started` = the bubble is on screen.
    let pending = '';
    let shown = '';
    let received = false;
    let started = false;
    let drainTimer: number | null = null;
    const renderShown = () => {
      // The placeholder ("…" / "(looking that up…)") yields the moment text draws.
      setThinking(false);
      setToolStatus(null);
      if (!started) {
        started = true;
        setMessages((prev) => [
          ...prev,
          { id: jayId, from: 'jay', text: shown, created_at: new Date().toISOString() },
        ]);
      } else {
        setMessages((prev) => prev.map((m) => (m.id === jayId ? { ...m, text: shown } : m)));
      }
    };
    const drainTick = () => {
      if (!pending) {
        if (drainTimer !== null) {
          clearInterval(drainTimer);
          drainTimer = null;
        }
        return;
      }
      // Hidden tab: browsers throttle intervals to ~1/sec, which would turn the
      // typing into a minutes-long crawl nobody is watching — dump it all instead.
      const take =
        document.visibilityState === 'hidden'
          ? pending.length
          : Math.max(2, Math.ceil(pending.length / 8));
      shown += pending.slice(0, take);
      pending = pending.slice(take);
      renderShown();
    };
    const appendText = (t: string) => {
      if (!t) return;
      received = true;
      pending += t;
      if (drainTimer === null) drainTimer = window.setInterval(drainTick, 35);
    };
    // Dump whatever's still buffered straight into the bubble — for error paths,
    // where an honest jump beats losing the tail of what actually arrived.
    const flush = () => {
      if (drainTimer !== null) {
        clearInterval(drainTimer);
        drainTimer = null;
      }
      if (pending) {
        shown += pending;
        pending = '';
        renderShown();
      }
    };
    // Resolves once the drain has typed everything out — the happy path lets the
    // typing finish naturally instead of snapping the tail in. Stop ends it early.
    const drained = () =>
      new Promise<void>((resolve) => {
        const check = () => (pending && !flight.reason ? setTimeout(check, 40) : resolve());
        check();
      });

    // A plain note in the thread, visibly not Jay speaking. Local only: it is
    // never sent anywhere and goes on the next thread refresh.
    const addNote = (note: string) =>
      setMessages((prev) => [
        ...prev,
        { id: noteId, from: 'jay', local: true, text: note, created_at: new Date().toISOString() },
      ]);

    // Her message is safely on the server: out of the outbox, an ordinary bubble.
    const markAccepted = () => {
      accepted = true;
      setOutbox(outboxRef.current.filter((i) => i.id !== elleId));
      setMessages((prev) => prev.map((m) => (m.id === elleId ? { ...m, delivery: undefined } : m)));
      movePhase('accepted');
    };

    // Her message did not reach the server. It stays in the outbox and on
    // screen, marked "Not sent", with Try again beside it.
    const markNotSent = () => {
      setOutbox(outboxRef.current.map((i) => (i.id === elleId ? { ...i, state: 'not_sent' } : i)));
      setMessages((prev) => prev.map((m) => (m.id === elleId ? { ...m, delivery: 'not_sent' } : m)));
    };

    // The reply didn't finish. Whatever arrived stays, set apart as not-yet-
    // Jay's-saved-words, and a note says plainly what happened. The line under
    // the thread offers Check again.
    const failReply = (note: string) => {
      flush();
      setMessages((prev) => prev.map((m) => (m.id === jayId ? { ...m, local: true } : m)));
      addNote(note);
    };

    // The request failed before the server answered. That does not prove her
    // message didn't arrive (the answer can be lost on the way back), so ask
    // the server's own thread rather than guess.
    const settleUnanswered = async (detail: string | null) => {
      const rows = await fetchServerThread();
      if (rows && wasDelivered(item, rows)) {
        applyServerThread(rows); // her message is a server row now
        accepted = true;
        movePhase('accepted');
        if (rows[rows.length - 1]?.from === 'jay') {
          finished = true; // …and the reply is already there too
        } else {
          addNote("(Your message arrived, but the reply didn't come back.)");
        }
        return;
      }
      markNotSent();
      if (detail) addNote(`(Not sent: ${detail})`);
    };

    try {
      waitUpTo(SEND_TIMEOUT_MS);
      const res = await api('/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, ...(photos.length ? { photos } : {}) }),
        signal: flight.controller.signal,
      });
      // Pre-stream failures (bad body, history/save errors) still come back as a
      // plain non-OK JSON response — the stream never opened.
      if (!res.ok || !res.body) {
        stopWatch();
        let errMsg = 'unknown error';
        try {
          const data = await res.json();
          errMsg = data.error ?? errMsg;
        } catch {
          /* non-JSON error body — keep the default */
        }
        if (res.status === 400) {
          // Refused before anything was saved (an empty message, a photo that
          // didn't upload): certainly not sent.
          markNotSent();
          addNote(`(Not sent: ${errMsg})`);
        } else {
          await settleUnanswered(errMsg);
        }
        return;
      }

      // The stream opened, which the server only does after saving her message.
      markAccepted();

      // Read the SSE stream. delta → append text; status → the placeholder says
      // what's happening; done → reconcile created_at; error → keep the partial.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamError: string | null = null;
      let plainError = false;
      let sawDone = false;
      let doneAt: string | null = null;
      let finalReply: string | null = null;
      for (;;) {
        waitUpTo(STREAM_IDLE_TIMEOUT_MS);
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sep: number;
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const eventLine = frame.split('\n').find((l) => l.startsWith('event:'));
          const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
          if (!eventLine || !dataLine) continue;
          const event = eventLine.slice(6).trim();
          let data: { text?: string; label?: string; created_at?: string; reply?: string; error?: string; plain?: boolean };
          try {
            data = JSON.parse(dataLine.slice(5).trim());
          } catch {
            continue;
          }
          if (event === 'delta') {
            appendText(data.text ?? '');
          } else if (event === 'status') {
            // A tool round: the brain went quiet to look something up.
            setThinking(true);
            setToolStatus(data.label ?? 'looking that up');
          } else if (event === 'done') {
            sawDone = true;
            doneAt = data.created_at ?? null;
            if (typeof data.reply === 'string') finalReply = data.reply;
            // Safety net: a reply that produced no deltas (synthesised fallback)
            // still types out from the done event's full text. Gated on
            // `received`, not `started` — buffered-but-not-yet-drawn text counts.
            if (!received && finalReply) appendText(finalReply);
          } else if (event === 'error') {
            streamError = data.error ?? 'unknown error';
            // Something the owner can put right, already in words for them.
            plainError = data.plain === true;
          }
        }
      }
      stopWatch();

      if (streamError) {
        // Show everything that actually arrived, then say what happened.
        failReply(plainError ? `(${streamError})` : `(The reply stopped part-way: ${streamError})`);
      } else if (sawDone) {
        finished = true;
        // Let the typing finish naturally, then reconcile the bubble against the
        // persisted created_at — and the done event's full reply, in case any
        // delta went missing (normally identical, so this is invisible).
        await drained();
        flush();
        if (started) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === jayId
                ? { ...m, created_at: doneAt ?? m.created_at, text: finalReply ?? shown }
                : m,
            ),
          );
        }
        // The server owns the thread, and this exchange may have added MORE to
        // it than the streamed reply: a voice note lands as its own message
        // row, saved mid-exchange by the send_voice_note tool. Reconcile
        // against the persisted thread now so a voice note appears in the live
        // exchange (and so the fresh turns carry their server ids, which the
        // say-this affordance needs). One guard: if the reply's best-effort
        // save failed, the server tail won't match what streamed — keep the
        // streamed bubble on top, marked local, rather than vanishing words
        // Elle just read. A null thread (unreachable, or the dev sandbox,
        // which restores nothing by design) leaves the optimistic thread as
        // the truth; the next foreground reconcile owns it.
        const streamed = finalReply ?? shown;
        waitUpTo(20_000); // this last read can't hold the exchange open forever either
        const rows = await fetchServerThread(flight.controller.signal);
        stopWatch();
        if (rows) {
          const last = rows[rows.length - 1];
          if (last && last.from === 'jay' && last.text === streamed) {
            applyServerThread(rows);
          } else {
            applyServerThread([
              ...rows,
              {
                id: jayId,
                from: 'jay',
                text: streamed,
                created_at: doneAt ?? new Date().toISOString(),
                local: true,
              },
            ]);
          }
        }
      } else {
        // The stream ended without done or error — cut off mid-reply.
        failReply("(The reply was cut off before it finished.)");
      }
    } catch (err) {
      stopWatch();
      if (!flight.reason) console.error('Failed to reach the companion:', err);
      if (!accepted) {
        // Never answered: stopped, timed out, or the connection dropped.
        await settleUnanswered(null);
      } else if (flight.reason === 'stop') {
        failReply('(Stopped.)');
      } else if (flight.reason === 'timeout') {
        failReply("(That didn't arrive: the connection went quiet.)");
      } else {
        failReply("(That didn't arrive: the connection dropped.)");
      }
    } finally {
      stopWatch();
      // Safety: no drain interval outlives the send, whatever path exited.
      if (drainTimer !== null) {
        clearInterval(drainTimer);
        drainTimer = null;
      }
      if (flightRef.current === flight) flightRef.current = null;
      setThinking(false);
      setToolStatus(null);
      // Back to idle only when the reply arrived whole; anything else is a
      // failed exchange (Send is available again either way).
      movePhase(finished ? 'finished' : 'failed');
    }
  }

  // A virgin install renders the wizard, not the house (Haven fork). Placed
  // after every hook (so the hook order never changes between modes) and
  // BEFORE any derived render state — nothing below may assume loaded data.
  if (setupState === 'required' && SetupWizard) {
    return <SetupWizard />;
  }

  // The header shows the room you're in. Fall back to sensible names before the
  // room catalogue has loaded from the backend.
  const activeRoomName =
    rooms.find((r) => r.name === activeRoom)?.display_name ??
    (activeRoom === 'workshop'
      ? 'Workshop'
      : activeRoom === 'fusebox' // frontend-owned, never in the rooms table
        ? 'The Fuse Box'
        : 'Front Room');

  // Desktop opens the Fuse Box straight from an honest empty state; a phone
  // gets pointed at a desktop instead (the panel is desktop-only by design).
  const openFuseBox = isDesktop
    ? () => {
        setActiveRoom('fusebox');
        setDrawerOpen(false);
      }
    : null;
  const openCircuit = isDesktop
    ? (view: string) => {
        setFuseboxAt({ view });
        setActiveRoom('fusebox');
        setDrawerOpen(false);
      }
    : null;

  return (
    <IdentityContext.Provider value={identity}>
    <div className="app">
      {/* Header — hamburger + room title open the drawer; mic on the right */}
      <header className="header">
        <button
          className="header__menu"
          aria-label="Open rooms"
          onClick={() => setDrawerOpen(true)}
        >
          <i className="ti ti-menu-2" aria-hidden="true" />
          <span className="header__title">{activeRoomName}</span>
        </button>
        <i className="ti ti-microphone header__mic" aria-label="Voice" />
      </header>

      {/* Ambient bar — folds away, mood tile cycles. Hidden in the Notebook,
          deliberately: Jay's room is quiet. */}
      {activeRoom !== 'notebook' && (
      <section className="ambient">
        <button
          className="ambient__toggle"
          onClick={() => setAmbientOpen((open) => !open)}
          aria-expanded={ambientOpen}
        >
          <span className="ambient__label">
            <i className="ti ti-broadcast" aria-hidden="true" /> Ambient
          </span>
          <i
            className={`ti ${ambientOpen ? 'ti-chevron-down' : 'ti-chevron-right'}`}
            aria-hidden="true"
          />
        </button>

        {ambientOpen && (
          <div className="ambient__body">
            {PLAYING_TILE && (
              <div className="tile">
                <span className="tile__label">
                  <i className="ti ti-music" aria-hidden="true" /> playing
                </span>
                <span className="tile__value">
                  {nowPlaying?.track
                    ? `${[nowPlaying.track, nowPlaying.artist]
                        .filter(Boolean)
                        .join(' — ')}${nowPlaying.playing ? '' : ' (paused)'}`
                    : 'Nothing playing'}
                </span>
              </div>
            )}
            <div className="tile">
              <span className="tile__label">
                <i className="ti ti-calendar" aria-hidden="true" /> next
              </span>
              <span className="tile__value tile__value--next">
                {nextEvent ? nextLabel(nextEvent, new Date()) : 'Nothing coming up'}
              </span>
            </div>
            <div className="tile">
              <span className="tile__label">
                <i className="ti ti-cloud" aria-hidden="true" /> {weather?.place ?? 'weather'}
              </span>
              <span className="tile__value">
                {weather ? `${weather.temp}° ${weather.condition}` : '—'}
              </span>
            </div>
            <button
              className="tile tile--mood"
              onClick={cycleMood}
            >
              <span className="tile__label">
                <i className="ti ti-mood-smile" aria-hidden="true" /> mood
              </span>
              <span className="tile__value tile__value--mood">
                {MOODS[moodIndex].replace('{user}', identity.user_name)}
              </span>
            </button>
          </div>
        )}
      </section>
      )}

      {/* The room stage. Both views stay mounted; only the active one shows, and
          switching plays a brief, deliberate transition (rooms are a transition,
          not a tab swap). Keeping both mounted is what preserves Front Room's
          conversation and scroll across a trip to the Workshop. */}
      <div className="stage">
        {/* ── Front Room — the conversation ──────────────────────────────── */}
        <div
          className={`room-view ${activeRoom === 'front_room' ? 'room-view--on' : ''}`}
        >
          <main className="convo" ref={convoRef} onScroll={onConvoScroll}>
            {/* The thread wrapper exists for the ResizeObserver: the scrollport's
                box never changes when content grows, but this element's does. */}
            <div className="convo__thread" ref={convoThreadRef}>
            {feedItems.map((item) =>
              item.kind === 'divider' ? (
                <div key={item.key} className="feed-divider">
                  <span className="feed-divider__label">{item.label}</span>
                </div>
              ) : (
                <div
                  key={item.key}
                  className={`feed-msg feed-msg--${item.msg.from === 'elle' ? 'elle' : 'jay'}`}
                >
                  {item.time && <span className="feed-time">{item.time}</span>}
                  <div
                    className={`bubble ${item.msg.from === 'elle' ? 'bubble--elle' : 'bubble--jay'} ${item.msg.local ? 'bubble--local' : ''} ${item.msg.delivery ? 'bubble--unsent' : ''}`}
                  >
                    {/* A voice note: the player up top, the transcript (the
                        message text — the canon) beneath it. */}
                    {item.msg.voice && (
                      <VoicePlayer
                        key={item.msg.voice.key}
                        voiceKey={item.msg.voice.key}
                        autoPlay={justSaidId === item.msg.id}
                      />
                    )}
                    {/* A generated image: the picture above the intent text,
                        resolved live from the Gallery row. */}
                    {item.msg.image && (
                      <InlineImage
                        key={item.msg.image.id}
                        imageId={item.msg.image.id}
                        onOpenGallery={() => setActiveRoom('gallery')}
                      />
                    )}
                    {/* Inbound photos: Elle's pictures above her caption. */}
                    {item.msg.photos?.map((p) => (
                      <ChatPhoto key={p.key} photo={p} />
                    ))}
                    <Markdown remarkPlugins={MD_PLUGINS} components={CHAT_MD}>
                      {item.msg.text}
                    </Markdown>
                  </div>
                  {/* Her own message that the server doesn't have yet. On its
                      way: a quiet "Sending…". Not sent: said plainly, with the
                      way to send it again. It stays here until it is sent or
                      she removes it herself — never dropped by a refresh. */}
                  {item.msg.delivery === 'sending' && <span className="feed-note">Sending…</span>}
                  {item.msg.delivery === 'not_sent' && (
                    <div className="feed-note feed-note--bad" role="status">
                      <span>
                        <i className="ti ti-alert-circle" aria-hidden="true" /> Not sent
                      </span>
                      <button
                        className="feed-note__btn"
                        disabled={!canSend(sendPhase) || !online}
                        onClick={() => void retryUnsent(item.msg.id as number)}
                      >
                        Try again
                      </button>
                      <button
                        className="feed-note__btn feed-note__btn--quiet"
                        onClick={() => removeUnsent(item.msg.id as number)}
                      >
                        {armedRemoveId === item.msg.id ? 'Sure? Remove' : 'Remove'}
                      </button>
                    </div>
                  )}
                  {/* "Say this" — perform any of Jay's messages in his voice.
                      Only in a house that has a voice, and only on
                      server-persisted turns (string ids): a message
                      still waiting on its server id gets the affordance after
                      the post-exchange reconcile lands moments later. */}
                  {item.msg.from === 'jay' &&
                    (readiness === null || readiness.elevenlabs) &&
                    !item.msg.voice &&
                    !item.msg.local &&
                    typeof item.msg.id === 'string' && (
                      <button
                        className="say-this"
                        aria-label={`Say this in ${identity.companion_name}'s voice`}
                        disabled={sayingId !== null}
                        onClick={() => sayThis(item.msg.id as string)}
                      >
                        <i
                          className={`ti ${sayingId === item.msg.id ? 'ti-loader-2 say-this__spin' : 'ti-volume'}`}
                          aria-hidden="true"
                        />
                        {sayingId === item.msg.id && <span>rendering…</span>}
                        {sayErrorId === item.msg.id && (
                          <span className="say-this__err">couldn't render — try again</span>
                        )}
                      </button>
                    )}
                </div>
              ),
            )}
            {thinking && (
              <div className="bubble bubble--jay">{toolStatus ? `(${toolStatus}…)` : '…'}</div>
            )}
            {/* The thread ends on something of hers with no reply after it (or
                on a note that a reply didn't arrive). Said plainly, with the
                way to look again — it stays until a reply is there. */}
            {!isBusy(sendPhase) && threadTail !== null && (
              <div className="feed-status" role="status">
                <span>
                  {checkNote === 'checking'
                    ? 'Checking…'
                    : checkNote === 'unreachable'
                      ? "Couldn't check just now."
                      : checkNote === 'nothing'
                        ? `Still no reply. Send another message and ${identity.companion_name} will see both.`
                        : threadTail === 'unanswered'
                          ? 'No reply to this yet.'
                          : ''}
                </span>
                <button className="feed-note__btn" disabled={checkNote === 'checking' || !online} onClick={() => void checkAgain()}>
                  Check again
                </button>
              </div>
            )}
            </div>
          </main>

          {/* Offline state — shell still renders, but the companion needs the network */}
          {!online && (
            <div className="offline" role="status">
              <i className="ti ti-wifi-off" aria-hidden="true" />
              You're offline — {identity.companion_name}'s not reachable right now
            </div>
          )}

          {/* Degradation (Haven): with nothing to think with there is no one on
              the other end — say so honestly instead of letting a send 500. */}
          {readiness && !readiness.anthropic && (
            <RoomNeeds
              icon="ti-message-circle"
              room="The Front Room"
              needs={THINKS_WITH.needs}
              circuit={THINKS_WITH.circuit}
              onOpenFuseBox={openFuseBox}
            />
          )}

          {/* Install affordance — only when the browser offers the install event */}
          {installEvent && (
            <div className="install">
              <i className="ti ti-device-mobile-down" aria-hidden="true" />
              <span className="install__text">Keep {identity.house_name} on your home screen</span>
              <button className="install__go" onClick={install}>
                Install
              </button>
              <button
                className="install__dismiss"
                aria-label="Dismiss install prompt"
                onClick={dismissInstall}
              >
                <i className="ti ti-x" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Photo chips — previews of what's riding the next message, each
              removable; uploads overlap with typing. An error chip is honest
              and holds nothing hostage. */}
          {photoNotice && (
            <div className="composer-chips__notice" role="status">
              <i className="ti ti-photo-x" aria-hidden="true" /> {photoNotice}
            </div>
          )}
          {pendingPhotos.length > 0 && (
            <div className="composer-chips">
              {pendingPhotos.map((p) => (
                <div
                  key={p.id}
                  className={`pchip ${p.status === 'error' ? 'pchip--error' : ''}`}
                >
                  <img src={p.localUrl} alt="" />
                  {p.status === 'uploading' && (
                    <i className="ti ti-loader-2 pchip__spin" aria-hidden="true" />
                  )}
                  {p.status === 'error' && (
                    <span className="pchip__err">{p.error ?? 'upload failed'}</span>
                  )}
                  <button
                    className="pchip__remove"
                    aria-label="Remove photo"
                    onClick={() => removePendingPhoto(p.id)}
                  >
                    <i className="ti ti-x" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Composer — auto-growing textarea. On a desktop (a real mouse and
              keyboard) Enter sends and Shift+Enter makes a new line; on a phone
              Enter stays a new line and the Send button is the only thing that
              sends. Elle writes in paragraphs. */}
          <div className="composer">
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                void attachPhotos(e.target.files);
                e.target.value = ''; // re-attaching the same file must fire again
              }}
            />
            <button
              className="composer__attach"
              aria-label="Attach photos"
              onClick={() => photoInputRef.current?.click()}
              disabled={
                !online ||
                (readiness !== null && !readiness.anthropic) ||
                pendingPhotos.length >= CHAT_PHOTO_MAX_PER_MESSAGE
              }
            >
              <i className="ti ti-paperclip" aria-hidden="true" />
            </button>
            <textarea
              ref={composerRef}
              className="composer__input"
              rows={1}
              placeholder={online ? `message ${identity.companion_name}…` : 'offline'}
              aria-label={`Message ${identity.companion_name}`}
              value={input}
              disabled={!online || (readiness !== null && !readiness.anthropic)}
              onChange={(e) => {
                setInput(e.target.value);
                autosizeComposer();
              }}
              onPaste={(e) => {
                // A pasted screenshot or copied image rides the same path as
                // the paperclip. Text in the same paste still lands as text.
                const images = Array.from(e.clipboardData.files).filter((f) =>
                  f.type.startsWith('image/'),
                );
                if (images.length === 0) return;
                if (!e.clipboardData.getData('text/plain')) e.preventDefault();
                void attachPhotos(images);
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                // Touch keyboards keep Enter as a newline — checked per press,
                // so a tablet with a keyboard case follows its primary pointer.
                if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
                e.preventDefault();
                void send();
              }}
            />
            {isBusy(sendPhase) ? (
              // One exchange at a time: while a message is on its way or a reply
              // is arriving there is nothing to send, so the button stops the
              // wait instead. It ends the app's waiting; it does not undo
              // anything the server has already done.
              <button className="composer__send composer__send--stop" aria-label="Stop waiting for the reply" onClick={stopWaiting}>
                <i className="ti ti-player-stop" aria-hidden="true" />
              </button>
            ) : (
              <button
                className="composer__send"
                aria-label="Send"
                onClick={send}
                disabled={
                  !online ||
                  (readiness !== null && !readiness.anthropic) ||
                  pendingPhotos.some((p) => p.status === 'uploading')
                }
              >
                <i className="ti ti-arrow-up" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* ── Workshop — tool cards collapse into a 2×2 grid on select ────── */}
        <div
          className={`room-view ${activeRoom === 'workshop' ? 'room-view--on' : ''}`}
        >
          <div className="workshop">
            {activeTool === null ? (
              // The card stack — one full-width card per tool, bespoke and
              // panel-built alike.
              <div className="work-cards">
                {workshopCards.map((tool) => (
                  <button
                    key={tool.name}
                    className="work-card"
                    onClick={() => setActiveTool(tool.name)}
                  >
                    <i
                      className={`ti ${tool.icon} work-card__icon`}
                      aria-hidden="true"
                    />
                    <span className="work-card__text">
                      <span className="work-card__name">{tool.name}</span>
                      <span className="work-card__sub">
                        {tool.sub}
                      </span>
                    </span>
                    <i
                      className="ti ti-chevron-right work-card__chev"
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            ) : (
              // A tool is open — the tool chips fold away (7 Nov 2026): just
              // its name with a back arrow to the front screen, so the tool
              // gets the room. The chips live only on the Workshop's front.
              <>
                {(() => {
                  const open = workshopCards.find((t) => t.name === activeTool);
                  return (
                    <button
                      className="work-head"
                      onClick={() => setActiveTool(null)}
                      aria-label={`${activeTool} — back to all tools`}
                    >
                      <i className="ti ti-arrow-left work-head__back" aria-hidden="true" />
                      {open && <i className={`ti ${open.icon} work-head__icon`} aria-hidden="true" />}
                      <span className="work-head__name">{activeTool}</span>
                    </button>
                  );
                })()}
                {openTool ? (
                  openTool.show()
                ) : genericBlockOpen ? (
                  // A panel-built generic block — one renderer for all of
                  // them: merged sorted tiles, accent spine by source, chips
                  // in Notion's colour, click-through to the page. Read-only.
                  <div className="projects">
                    {(() => {
                      const def = (wsBlockDefs ?? []).find((b) => b.name === genericBlockOpen);
                      const tiles = blockTiles[genericBlockOpen];
                      if (tiles === undefined) {
                        return (
                          <div className="projects__state">
                            {blockErrors[genericBlockOpen]
                              ? "Couldn't load this block"
                              : 'Loading…'}
                          </div>
                        );
                      }
                      if (tiles.length === 0) {
                        return <div className="projects__state">Nothing here yet</div>;
                      }
                      return tiles.map((tile) => (
                        <a
                          className="wtile"
                          key={tile.id}
                          href={tile.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <span className={`wtile__spine ${wtileSpine(def, tile.source)}`} />
                          <span className="wtile__body">
                            <span className="wtile__title">{tile.title}</span>
                            {tile.props.length > 0 && (
                              <span className="wtile__props">
                                {tile.props.map((p) =>
                                  p.kind === 'chips' ? (
                                    p.chips.map((c, i) => (
                                      <span
                                        key={`${p.name}:${c.label}:${i}`}
                                        className={`pill pill--n-${c.color}`}
                                      >
                                        {c.label}
                                      </span>
                                    ))
                                  ) : p.kind === 'date' ? (
                                    p.value ? (
                                      <span key={p.name}>{monthDay(p.value)}</span>
                                    ) : null
                                  ) : (
                                    // Unsupported type — an honest dash, never
                                    // a guess, never a broken render.
                                    <span key={p.name} className="wtile__dash">
                                      —
                                    </span>
                                  ),
                                )}
                              </span>
                            )}
                          </span>
                        </a>
                      ));
                    })()}
                  </div>
                ) : (
                  // Placeholder — an unknown tool name (e.g. a block deleted
                  // in the panel while open) degrades to the stub, honestly.
                  <div className="work-stub">
                    <i className="ti ti-tool work-stub__icon" aria-hidden="true" />
                    <div className="work-stub__title">{activeTool} open</div>
                    <div className="work-stub__hint">
                      fills the room — tap another tile to swap
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        {/* Every other room, from the manifest (rooms.tsx). Each is mounted when
            it's first opened and stays, so its state survives a trip to another
            room and back; only the active one shows. */}
        {SCREEN_LIST.map(([name, screen]) => (
          <div key={name} className={`room-view ${activeRoom === name ? 'room-view--on' : ''}`}>
            {!opened.includes(name) && activeRoom !== name ? null : screen.needs && readiness && !readiness[screen.needs.ready] ? (
              <RoomNeeds
                icon={screen.needs.icon}
                room={screen.needs.room}
                needs={screen.needs.needs}
                circuit="Keys"
                onOpenFuseBox={screen.needs.noButton ? null : openFuseBox}
              />
            ) : (
              screen.show({
                active: activeRoom === name,
                openMailId: postboxMailId,
                onOpenedMail: () => setPostboxMailId(null),
                onOpen: (room, tool, journalId) => {
                  setActiveRoom(room);
                  if (room === 'workshop') setActiveTool(tool ?? null);
                  if (journalId) setJournalOpenId(journalId);
                },
              })
            )}
          </div>
        ))}

        {/* The Fuse Box — not a room: the service panel, desktop-only,
            behind its own side gate. Unmounted (not just hidden) below lg,
            so a phone never carries the panel's state or markup at all. */}
        {isDesktop && (
          <div className={`room-view ${activeRoom === 'fusebox' ? 'room-view--on' : ''}`}>
            {(opened.includes('fusebox') || activeRoom === 'fusebox') && (
              <OnDemand name="The Fuse Box" loader={fuseBox} reloadTo="fusebox">
                {(FuseBox) => <FuseBox active={activeRoom === 'fusebox'} openAt={fuseboxAt} />}
              </OnDemand>
            )}
          </div>
        )}
      </div>

      {/* Room drawer + scrim — now populated live from the backend */}
      <div
        className={`scrim ${drawerOpen ? 'scrim--open' : ''}`}
        onClick={() => setDrawerOpen(false)}
      />
      <aside className={`drawer ${drawerOpen ? 'drawer--open' : ''}`}>
        <div className="drawer__head">
          <span className="drawer__title">Rooms</span>
          <button
            className="drawer__close"
            aria-label="Close"
            onClick={() => setDrawerOpen(false)}
          >
            <i className="ti ti-x" aria-hidden="true" />
          </button>
        </div>

        {rooms.length === 0 && <div className="room">Loading rooms…</div>}

        {rooms.map((room) => {
          // Some rooms aren't in the drawer at all until their keys are in (rooms.tsx).
          const screen = screenOf(room.name);
          if (screen?.hiddenUntilReady && screen.needs && readiness && !readiness[screen.needs.ready]) return null;
          const live = room.status === 'live';
          const current = room.name === activeRoom;
          return (
            <button
              key={room.id}
              className={`room ${live ? 'room--live' : ''} ${current ? 'room--current' : ''}`}
              // Live rooms navigate and close the drawer; "soon" rooms are inert
              // and leave the drawer open, so a stray tap doesn't dump you out.
              onClick={() => {
                if (!live) return;
                setActiveRoom(room.name);
                setDrawerOpen(false);
              }}
            >
              <i className={`ti ${room.icon}`} aria-hidden="true" />
              {room.display_name}
              {!live && <span className="room__soon">soon</span>}
            </button>
          );
        })}

        {/* Below the rooms, visually separated: the house's controls, not
            places you live. The light switch is every-device (mode is device
            dressing); the Fuse Box stays desktop-only and frontend-owned
            rather than a rooms-table row (the room catalogue shouldn't have
            to lie about it being a room). */}
        <div className="drawer__divider" />
        <button
          className="room room--live drawer__lightswitch"
          onClick={toggleDecorMode}
          title="Switches this device only — the theme itself is house config, in the Fuse Box"
        >
          <i
            className={`ti ${decorMode === 'light' ? 'ti-moon' : 'ti-sun'}`}
            aria-hidden="true"
          />
          {decorMode === 'light' ? 'Dark mode' : 'Light mode'}
        </button>
        {isDesktop && (
          <button
            className={`room room--live drawer__fusebox ${activeRoom === 'fusebox' ? 'room--current' : ''}`}
            onClick={() => {
              setActiveRoom('fusebox');
              setDrawerOpen(false);
            }}
          >
            <i className="ti ti-bolt" aria-hidden="true" />
            The Fuse Box
          </button>
        )}
        {/* Something the house wants its owner to know, if it has anything (this-house.ts). */}
        {DrawerNotice && <DrawerNotice onOpen={openCircuit} />}

        {/* Sync health: one quiet line when the cron workers are fine; which
            one, since when and why when they're not (syncLine.ts). */}
        {syncHealth && syncHealth.rows.length > 0 && <DrawerSyncs health={syncHealth.rows} now={syncHealth.readAt} />}
      </aside>
    </div>
    </IdentityContext.Provider>
  );
}

export default App;
