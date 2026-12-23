/**
 * The Hearth — the home control panel.
 *
 * The room half of the HA vertical: Elle runs the house directly here. Visual
 * spec is the approved 4 Jul mockup plus Elle's same-day rulings, which all
 * still hold:
 *   - honest PENDING state on every control — visibly working, settles to the
 *     real resulting state, or snaps back with a brief "didn't take". Never an
 *     optimistic fake.
 *   - dimmers fire on release only; the % label tracks the drag live.
 *   - Everything off is a two-tap ("Sure?" arms for 3s).
 *   - Goodnight = all off EXCEPT Bedroom at 20%, playing media paused.
 *   - Scene chips are momentary actions, never persistent state.
 *   - Media volume is − / + steppers, 5% per tap.
 *
 * HA overhaul phase 2 (7 Nov 2026, the brief's "Proposed shape"): three layers.
 *   1. The GLANCE strip (never folds): what's happening, as chips — the
 *      Living Room's temperature, lights on, what's playing, the vacuum. Tap a chip
 *      to jump to its room.
 *   2. QUICK ACTIONS: Everything off, Goodnight, the scene chips, and the
 *      vacuum hero (state, battery, current room, clean/dock + room chips).
 *   3. ROOMS: one card per HA area, in Elle's Fuse Box order, holding that
 *      room's lights and media, with a live summary ("2 lights on · 26.2°C").
 *      Players in no room (Everywhere) get an "Around the house" card.
 * Phone: one column, rooms folded (opened rooms remembered). Big monitor:
 * the rooms are a grid of cards, all open.
 *
 * Phase 3 (7 Nov 2026): the new tiles, inside their rooms — each room's
 * thermometer (tap for its last 24 hours), door contacts and leak sensors,
 * plugs (one named in this-house.ts toggles and says how long it's been on;
 * the rest are read only), the alarm (read only) and the cameras' batteries. A leak, an open
 * door, a tappable plug on, a camera battery at 20% or under, and the alarm's state
 * light the glance strip.
 *
 * Every control names its entity id (phase 2) — the Worker checks it against
 * the Fuse Box allowlist before Home Assistant hears it.
 *
 * Same room discipline as every room: mounted in the stage with an `active`
 * prop; fetches only while active; foreground-refresh + gentle poll; last-good
 * on a failed refresh — the panel never blanks.
 */

import { useSliders } from './useSliders';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from './api';
import { useNow, useVisiblePoll, useSettledAction, useReadSequence } from './hooks';
import { StaleRibbon } from './StaleRibbon';

// ── The /api/home payload (mirrors backend/src/home.ts) ─────────────────────
type HomeLight = {
  id: string;
  name: string;
  /** The Fuse Box nickname (Hearth house), shown instead of HA's name. */
  nickname: string | null;
  area: string | null;
  on: boolean;
  brightness: number;
};
type HomeMedia = {
  id: string;
  name: string;
  nickname: string | null;
  area: string | null;
  state: string;
  volume: number | null;
  kind: 'tv' | 'speaker';
  title?: string | null;
  artist?: string | null;
};
type HomeVacuum = {
  id: string;
  name: string;
  state: string;
  battery?: number | null;
  currentRoom?: string | null;
};
type HomeClimate = {
  area: string;
  /** The thermometer's name (its nickname; the four "Thermometer"s default to their room). */
  label?: string;
  temperatureId: string | null;
  humidityId?: string | null;
  temperature: number | null;
  humidity: number | null;
  unit: string;
};
// Phase 3's tiles (7 Nov 2026). All read only except a plug with tap: true
// — the Worker checks that again on every call.
type HomeContact = {
  id: string;
  label: string;
  area: string | null;
  kind: 'door' | 'leak';
  /** Door open / water found. */
  alert: boolean;
  state: string;
  since: string | null;
};
type HomePlug = {
  id: string;
  label: string;
  area: string | null;
  on: boolean;
  state: string;
  watts: number | null;
  since: string | null;
  tap: boolean;
};
type HomeBattery = { id: string; label: string; area: string | null; level: number | null };
type HomeAlarm = { id: string; label: string; area: string | null; state: string; since: string | null };
type HistoryPoint = [number, number];
type SensorHistory = { temperature: HistoryPoint[]; humidity: HistoryPoint[] };

type HomeState = {
  lights: HomeLight[];
  vacuums: HomeVacuum[];
  media: HomeMedia[];
  /** HA's areas in the order Elle sets in the Fuse Box (Hearth house). */
  rooms?: string[];
  climate?: HomeClimate[];
  glanceArea?: string | null;
  contacts?: HomeContact[];
  plugs?: HomePlug[];
  batteries?: HomeBattery[];
  alarms?: HomeAlarm[];
  /** Phase 4: HA's own scenes and scripts Elle ticked, in her order. */
  actions?: HomeAction[];
};

const AREA_ICON: Record<string, string> = {
  'Living Room': 'ti-sofa',
  Kitchen: 'ti-tools-kitchen-2',
  Bedroom: 'ti-bed',
  'Guest Bedroom': 'ti-bed',
  Study: 'ti-books',
  Hallway: 'ti-door',
  'Laundry Room': 'ti-wash-machine',
  Outside: 'ti-trees',
};
const AROUND = 'Around the house';
// A camera battery at or under this lights the glance strip.
const LOW_BATTERY = 20;
// A thermometer's day, fetched on tap, kept this long before a re-tap refetches.
const HISTORY_TTL_MS = 5 * 60_000;

// Quick-action chips (HA overhaul phase 4, 7 Nov 2026): HA's own scenes and
// scripts, picked and ordered in the Fuse Box's Hearth house page, fired by
// entity id. They ride home.actions; the old brightness-row scenes retired.
type HomeAction = { id: string; label: string; kind: 'scene' | 'script'; icon: string };

// The device rosters (18 Jul): the vacuum roster names each vacuum's
// cleanable areas (HA can't — verified); the audio roster's Everywhere marks
// the whole-house group for its icon.
type VacuumDef = { name: string; areas: string[] };
type AudioRoster = {
  everywhere: string | null;
  areas: Array<{ area: string; speakers: string[] }>;
};
type Rosters = { vacuums: VacuumDef[]; audio: AudioRoster };

const VOLUME_STEP = 5; // Elle proposed 2, took the 5% recommendation (4 Jul)
const POLL_MS = 30_000;
// After this long since the last good read (or 2 consecutive failures), the
// stale ribbon owns up that the panel isn't live.
const STALE_MS = 60_000;
// Read-after-write settle: a control's follow-up read at +200ms raced HA's
// state machine and reported the OLD state (seen live, 4 Jul — light on,
// panel said Off). Pending holds this long before the truth-read fires.
const SETTLE_MS = 1_000;
const FAILED_FLASH_MS = 2_500;
const ARM_MS = 3_000;
// Rooms Elle has opened on the phone (folded is the default). A new key: the
// old one remembered folded sections, the opposite default.
const OPEN_KEY = 'vale-hearth-open';
// The big-monitor layout (index.css): every room card open, in a grid.
const WIDE_QUERY = '(min-width: 1600px)';

// Keys that move a range input — the only ones that should commit a dimmer on
// keyUp (so Tab in/out of the slider doesn't fire a redundant HA call).
const RANGE_KEYS = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown',
]);

// The vacuum's state, worded for the hero. Unknown states show verbatim rather
// than lying with a mapped guess.
function vacuumVerb(state: string): string {
  switch (state) {
    case 'docked': return 'Docked';
    case 'cleaning': return 'Cleaning';
    case 'returning': return 'Returning to dock';
    case 'paused': return 'Paused';
    case 'idle': return 'Idle';
    case 'error': return 'Error';
    case 'unavailable': return 'Unavailable';
    default: return state;
  }
}

function mediaVerb(state: string): string {
  switch (state) {
    case 'idle': return 'Idle';
    case 'playing': return 'Playing';
    case 'paused': return 'Paused';
    case 'unavailable': return 'Unavailable';
    case 'off': return 'Off';
    case 'on': return 'On';
    default: return state;
  }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const roomDomId = (area: string) => `hh-room-${slug(area)}`;
const vacDomId = (name: string) => `hh-vac-${slug(name)}`;

function loadOpen(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

function useWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE_QUERY);
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    window.addEventListener('resize', on);
    return () => {
      mq.removeEventListener('change', on);
      window.removeEventListener('resize', on);
    };
  }, []);
  return wide;
}

// "40 min", "1 h 20 min", "3 h" — how long since an ISO time.
function durationSince(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const min = Math.max(0, Math.floor((now - t) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 24) return m ? `${h} h ${m} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} day${d > 1 ? 's' : ''}`;
}

// "since 8:25", "since Thu 8:25" — when a door last changed.
function sinceClock(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const t = new Date(iso);
  if (!Number.isFinite(t.getTime())) return null;
  const clock = t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const today = new Date(now).toDateString() === t.toDateString();
  return `since ${today ? '' : `${t.toLocaleDateString([], { weekday: 'short' })} `}${clock}`;
}

// The alarm's state, worded. Unknown states show verbatim, tidied.
function alarmVerb(state: string): string {
  const known: Record<string, string> = {
    armed_away: 'Armed away',
    armed_home: 'Armed home',
    armed_night: 'Armed night',
    armed_vacation: 'Armed vacation',
    armed_custom_bypass: 'Armed',
    disarmed: 'Disarmed',
    arming: 'Arming…',
    pending: 'Pending…',
    disarming: 'Disarming…',
    triggered: 'Triggered!',
    unavailable: 'Unavailable',
  };
  return known[state] ?? state.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

function batteryIcon(level: number | null): string {
  if (level === null) return 'ti-battery-off';
  if (level <= LOW_BATTERY) return 'ti-battery-1';
  if (level <= 50) return 'ti-battery-2';
  if (level <= 80) return 'ti-battery-3';
  return 'ti-battery-4';
}

// A thermometer's last 24 hours: temperature as the line, its low and high
// marked, humidity's range in words underneath. Read only.
function Sparkline({ h, unit }: { h: SensorHistory; unit: string }) {
  const pts = h.temperature;
  if (pts.length < 2) return <div className="hh-spark__empty">Not enough readings in the last day yet.</div>;
  const W = 300;
  const H = 64;
  const PAD = 6;
  const t0 = pts[0][0];
  const t1 = pts[pts.length - 1][0];
  const vs = pts.map(([, v]) => v);
  const lo = Math.min(...vs);
  const hi = Math.max(...vs);
  const span = hi - lo || 1;
  const x = (t: number) => PAD + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * PAD);
  const y = (v: number) => PAD + (1 - (v - lo) / span) * (H - 2 * PAD);
  const line = pts.map(([t, v]) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const iLo = vs.indexOf(lo);
  const iHi = vs.indexOf(hi);
  const hum = h.humidity.map(([, v]) => v);
  const fmt = (v: number) => `${Math.round(v * 10) / 10}${unit}`;
  return (
    <div className="hh-spark">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Last 24 hours: low ${fmt(lo)}, high ${fmt(hi)}`}>
        <polyline className="hh-spark__line" points={line} fill="none" vectorEffect="non-scaling-stroke" />
        <circle className="hh-spark__dot hh-spark__dot--hi" cx={x(pts[iHi][0])} cy={y(hi)} r={3} />
        <circle className="hh-spark__dot" cx={x(pts[iLo][0])} cy={y(lo)} r={3} />
      </svg>
      <div className="hh-spark__axis">
        <span>24 h ago</span>
        <span>now</span>
      </div>
      <div className="hh-spark__stats">
        low {fmt(lo)} · high {fmt(hi)}
        {hum.length ? ` · humidity ${Math.min(...hum)}–${Math.max(...hum)}%` : ''}
      </div>
    </div>
  );
}

/** Thermometer sparklines (phase 3): which tile is open, and each one's day. */
function useSparklines() {
  const [sparkOpen, setSparkOpen] = useState<Record<string, boolean>>({});
  const [history, setHistory] = useState<
    Record<string, { at: number; h: SensorHistory | null; failed: boolean }>
  >({});

  // Tap a thermometer: open its 24h sparkline, fetching the day if we haven't lately.
  function toggleSpark(id: string) {
    const to = !sparkOpen[id];
    setSparkOpen((o) => ({ ...o, [id]: to }));
    const have = history[id];
    if (!to || (have && !have.failed && Date.now() - have.at < HISTORY_TTL_MS)) return;
    setHistory((h) => ({ ...h, [id]: { at: Date.now(), h: have?.h ?? null, failed: false } }));
    void (async () => {
      try {
        const res = await api(`/home/history?id=${encodeURIComponent(id)}`);
        const data = await res.json();
        if (!data.ok) throw new Error(data.error ?? 'failed');
        setHistory((h) => ({ ...h, [id]: { at: Date.now(), h: data.history as SensorHistory, failed: false } }));
      } catch (err) {
        console.error('Failed to load the thermometer history:', err);
        setHistory((h) => ({ ...h, [id]: { at: Date.now(), h: h[id]?.h ?? null, failed: true } }));
      }
    })();
  }

  return { sparkOpen, history, toggleSpark };
}

/** `more`: quick actions of this house's own, after Home Assistant's (rooms.tsx). */
export function Hearth({ active, more }: { active: boolean; more?: ReactNode }) {
  // Last-good house state; null until the first read lands. error only styles
  // the empty state — once we have data, a failed refresh keeps last-good.
  const [home, setHome] = useState<HomeState | null>(null);
  const [rosters, setRosters] = useState<Rosters | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  // (The dimmers' drag drafts live in useSliders, further down.)

  // Everything-off two-tap arm.
  const [armedOff, setArmedOff] = useState(false);
  const armTimer = useRef<number | null>(null);

  // Momentary scene-chip flash.
  const [flashScene, setFlashScene] = useState<string | null>(null);

  // Opened rooms (phone), remembered. On the big monitor every room is open.
  const [open, setOpen] = useState<Record<string, boolean>>(loadOpen);
  const wide = useWide();

  const { sparkOpen, history, toggleSpark } = useSparklines();

  // Sequence-safe read: a slow older read bails rather than overwriting a newer
  // one's fresh state. Returns whether the read landed (drives the stale ribbon).
  const readSeq = useReadSequence();
  const refresh = useCallback(async (): Promise<boolean> => {
    const s = readSeq.begin();
    try {
      const res = await api(`/home`);
      const data = await res.json();
      if (!readSeq.isCurrent(s)) return true; // a newer read superseded this one
      if (data.ok && data.home) {
        setHome(data.home);
        if (data.rosters) setRosters(data.rosters);
        setLoadFailed(false);
        return true;
      }
      setLoadFailed(true); // styles the empty state only; last-good stays
      return false;
    } catch (err) {
      console.error('Failed to load house state:', err);
      if (readSeq.isCurrent(s)) setLoadFailed(true);
      return false;
    }
  }, [readSeq]);

  // Active-gated poll (jitter + error backoff); its health drives the ribbon.
  const { lastSuccessAt, failing } = useVisiblePoll(refresh, POLL_MS, active);

  // Honest per-control pending + didn't-take flash + settle/trailing truth-read.
  // Keyed, so one control settling never locks the others. trailingMs catches the
  // slow Nabu Casa settle (turn-off took ~2-4s, seen live) without waiting for the poll.
  const { run, pending, failed } = useSettledAction({
    settleMs: SETTLE_MS,
    trailingMs: 2_500,
    flashMs: FAILED_FLASH_MS,
    active,
    refresh,
  });

  // Which failed actions had already changed the house (see act, below).
  const [partial, setPartial] = useState<Record<string, boolean>>({});
  // Goodnight was pressed before anyone had picked its light. Its line stays up
  // till the next press: it says where to go, which the usual flash is too short for.
  const [noPathLight, setNoPathLight] = useState(false);

  // One control action: fire, then the hook re-reads so the tile shows the real
  // resulting state — never a fake success. The dimmer draft clears once settled.
  const act = useCallback(
    (key: string, path: string, body: Record<string, unknown>) =>
      run(key, async () => {
        const res = await api(`/home/${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        // partial: the server says the house was already touched when it
        // stopped, so the failure line must not claim nothing changed.
        setPartial((p) => ({ ...p, [key]: !data.ok && data.partial === true }));
        if (key === 'goodnight') setNoPathLight(data.unset === true);
        if (!data.ok) throw new Error(data.error ?? 'failed');
      }),
    [run],
  );

  // The dimmers, on the shared slider rules (sliderCommit.ts). A second change
  // while the first was settling used to be dropped without a word and the
  // slider snapped back (audit 4.10); now the latest one is sent, and the
  // slider holds her value until the house has been read again.
  const sliders = useSliders({
    flashMs: FAILED_FLASH_MS,
    send: async (key, brightness) => {
      const res = await api('/home/light', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: key.slice('light:'.length), brightness }),
      });
      const data = await res.json();
      setPartial((p) => ({ ...p, [key]: !data.ok && data.partial === true }));
      if (!data.ok) throw new Error(data.error ?? 'failed');
    },
    settle: async () => {
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      if (active) await refresh();
    },
  });

  function setRoomOpen(area: string, to: boolean) {
    setOpen((o) => {
      const next = { ...o, [area]: to };
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable — folding still works for the session */
      }
      return next;
    });
  }

  // A glance chip's tap: open the room (phone) and bring it into view.
  function jumpTo(domId: string, area?: string) {
    if (area && !wide) setRoomOpen(area, true);
    window.requestAnimationFrame(() => {
      document.getElementById(domId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function everythingOff() {
    if (!armedOff) {
      setArmedOff(true);
      if (armTimer.current) clearTimeout(armTimer.current);
      armTimer.current = window.setTimeout(() => setArmedOff(false), ARM_MS);
      return;
    }
    if (armTimer.current) clearTimeout(armTimer.current);
    setArmedOff(false);
    void act('bulk', 'all-off', {});
  }

  function runAction(id: string) {
    setFlashScene(id);
    setTimeout(() => setFlashScene((s) => (s === id ? null : s)), 500);
    void act(`action:${id}`, 'action', { id });
  }

  // ── Derived ────────────────────────────────────────────────────────────────
  const lights = home?.lights ?? [];
  const media = home?.media ?? [];
  const vacuums = home?.vacuums ?? [];
  const climate = home?.climate ?? [];
  const contacts = home?.contacts ?? [];
  const plugs = home?.plugs ?? [];
  const batteries = home?.batteries ?? [];
  const alarms = home?.alarms ?? [];
  const actions = home?.actions ?? [];
  const now = useNow(active, POLL_MS);
  const leaks = contacts.filter((c) => c.kind === 'leak' && c.alert);
  const openDoors = contacts.filter((c) => c.kind === 'door' && c.alert);
  const tapPlugsOn = plugs.filter((p) => p.tap && p.on);
  const lowBatteries = batteries.filter((b) => b.level !== null && b.level <= LOW_BATTERY);
  const lightLabel = (l: HomeLight) => l.nickname ?? l.name;
  const mediaLabel = (m: HomeMedia) => m.nickname ?? m.name;
  const everywhereName = rosters?.audio.everywhere ?? null;
  const onLights = lights.filter((l) => l.on);
  const playing = media.filter((m) => m.state === 'playing');
  const vacBusy = (s: string) => s === 'cleaning' || s === 'returning';

  // The vacuums, roster-first: the roster names them and carries their chips;
  // the live read supplies id + state. A roster vacuum missing from the read
  // renders as unavailable. No roster yet = the live vacuums, without chips.
  const vacs: Array<{ name: string; areas: string[]; live: HomeVacuum | null }> = rosters?.vacuums.length
    ? rosters.vacuums.map((v) => ({
        name: v.name,
        areas: v.areas,
        live: vacuums.find((lv) => lv.name === v.name) ?? null,
      }))
    : vacuums.map((v) => ({ name: v.name, areas: [], live: v }));
  const busyVacs = vacs.filter((v) => v.live && vacBusy(v.live.state));

  // The rooms: Elle's order; a card for every room with something in it.
  const order = home?.rooms?.length ? home.rooms : [];
  const known = new Set(order);
  const roomOf = (area: string | null) => (area && known.has(area) ? area : AROUND);
  const climateOf = (area: string) => climate.find((c) => c.area === area) ?? null;
  const cards = [...order, AROUND]
    .map((area) => ({
      area,
      lights: lights.filter((l) => roomOf(l.area) === area),
      media: media.filter((m) => roomOf(m.area) === area),
      climate: area === AROUND ? null : climateOf(area),
      contacts: contacts.filter((c) => roomOf(c.area) === area),
      plugs: plugs.filter((p) => roomOf(p.area) === area),
      batteries: batteries.filter((b) => roomOf(b.area) === area),
      alarms: alarms.filter((a) => roomOf(a.area) === area),
    }))
    .filter(
      (c) =>
        c.lights.length ||
        c.media.length ||
        c.climate?.temperature != null ||
        c.contacts.length ||
        c.plugs.length ||
        c.batteries.length ||
        c.alarms.length,
    );

  const tempText = (c: HomeClimate | null) =>
    c && c.temperature !== null
      ? `${c.temperature}${c.unit}${c.humidity !== null ? ` · ${c.humidity}%` : ''}`
      : null;

  function roomSummary(card: (typeof cards)[number]): string {
    const n = card.lights.filter((l) => l.on).length;
    const p = card.media.filter((m) => m.state === 'playing').length;
    // Phase 3: what needs her goes first — a leak, an open door. Rare, so
    // they take humidity's place to keep the line to one (Elle, 7 Nov).
    const leak = card.contacts.some((c) => c.kind === 'leak' && c.alert);
    const doors = card.contacts.filter((c) => c.kind === 'door' && c.alert).length;
    const alerts = [leak ? 'leak!' : null, doors ? (doors > 1 ? `${doors} doors open` : 'door open') : null].filter(
      Boolean,
    );
    const reading =
      card.climate && card.climate.temperature !== null
        ? alerts.length
          ? `${card.climate.temperature}${card.climate.unit}`
          : tempText(card.climate)
        : null;
    // The reading first (after any alert).
    return [
      ...alerts,
      reading,
      // The phone header is narrow, so the count goes short ("3 on") to keep
      // temperature, humidity and lights on one line (Elle, 7 Nov).
      card.lights.length
        ? wide
          ? n === 0 ? 'lights off' : `${n} light${n > 1 ? 's' : ''} on`
          : n === 0 ? 'all off' : `${n} on`
        : null,
      // Playing already shows in the glance and the card's glow; the phone skips it.
      p && wide ? `${p} playing` : null,
      // A room of just camera batteries (Outside) says so.
      !card.lights.length && !card.climate && card.batteries.length
        ? `${card.batteries.length} camera${card.batteries.length > 1 ? 's' : ''}`
        : null,
      card.alarms.length && !card.lights.length && !card.climate ? alarmVerb(card.alarms[0].state).toLowerCase() : null,
    ]
      .filter(Boolean)
      .join(' · ') || 'all quiet';
  }

  // ── The glance ─────────────────────────────────────────────────────────────
  const glanceClimate = home?.glanceArea ? climateOf(home.glanceArea) : null;
  const glanceQuiet =
    onLights.length === 0 &&
    playing.length === 0 &&
    busyVacs.length === 0 &&
    leaks.length === 0 &&
    openDoors.length === 0 &&
    tapPlugsOn.length === 0;
  const glanceText = glanceQuiet
    ? 'All quiet.'
    : [
        ...leaks.map((c) => `Leak at ${c.label}`),
        ...openDoors.map((c) => `${c.label} open`),
        onLights.length > 0 ? `${onLights.length} light${onLights.length > 1 ? 's' : ''} on` : null,
        ...busyVacs.map((v) => `${v.name} ${v.live!.state === 'cleaning' ? 'cleaning' : 'heading home'}`),
        playing.length > 0 ? `${playing.length} playing` : null,
        ...tapPlugsOn.map((p) => `${p.label} on`),
      ]
        .filter(Boolean)
        .join(' · ') + '.';
  const glanceSub =
    onLights.length === 0 ? 'Every light off' : `Lights: ${onLights.map(lightLabel).join(', ')}`;
  const firstLitRoom = onLights.length ? roomOf(onLights[0].area) : null;

  // ── Row renderers ──────────────────────────────────────────────────────────

  function lightRow(l: HomeLight) {
    const key = `light:${l.id}`;
    const busy = pending[key] === true || sliders.view.sending[key] === true;
    const bad = failed[key] === true || sliders.view.failed[key] === true;
    const shownPct = sliders.view.drafts[key] ?? l.brightness;
    return (
      <div
        key={l.id}
        className={`hh-ctl ${l.on ? 'hh-ctl--on' : ''} ${busy ? 'hh-busy' : ''} ${bad ? 'hh-bad' : ''}`}
      >
        <div className="hh-ctl__row">
          <div className="hh-ctl__icon">
            <i className="ti ti-bulb" aria-hidden="true" />
          </div>
          <div className="hh-ctl__body">
            <div className="hh-ctl__name">{lightLabel(l)}</div>
            <div className="hh-ctl__state">
              {bad ? "didn't take" : busy ? 'working…' : l.on ? `On · ${l.brightness}%` : 'Off'}
            </div>
          </div>
          <button
            className={`hh-toggle ${l.on ? 'hh-toggle--on' : ''}`}
            aria-label={`${lightLabel(l)} ${l.on ? 'off' : 'on'}`}
            disabled={busy}
            onClick={() => void act(key, 'light', { id: l.id, on: !l.on })}
          />
        </div>
        <div className={`hh-dim ${l.on ? '' : 'hh-dim--off'}`}>
          <i className="ti ti-sun-low" aria-hidden="true" />
          <input
            type="range"
            min={0}
            max={100}
            value={shownPct}
            aria-label={`${lightLabel(l)} brightness`}
            // onChange (React's per-tick input event) tracks the drag into the
            // draft label; the HA call fires once on release, never mid-gesture.
            // NOT disabled while busy — that cancelled the active drag.
            onChange={(e) => sliders.drag(key, Number((e.target as HTMLInputElement).value))}
            onPointerUp={(e) => void sliders.commit(key, Number((e.target as HTMLInputElement).value))}
            onKeyUp={(e) => {
              if (RANGE_KEYS.has(e.key)) void sliders.commit(key, Number((e.target as HTMLInputElement).value));
            }}
          />
          <span className="hh-dim__val">{shownPct}%</span>
        </div>
      </div>
    );
  }

  // A media control row. Inside a room card, a player named for its room
  // ("Living Room" in the Living Room) wears "Speaker" / "TV" instead, with
  // HA's name kept in the state line so nothing is hidden.
  function mediaRow(m: HomeMedia, room: string) {
    const key = `media:${m.id}`;
    const busy = pending[key] === true;
    const bad = failed[key] === true;
    const unavailable = m.state === 'unavailable';
    const isPlaying = m.state === 'playing';
    const everywhere = everywhereName !== null && m.name === everywhereName;
    const own = mediaLabel(m);
    const label = own === room ? (m.kind === 'tv' ? 'TV' : 'Speaker') : own;
    const vol = m.volume;
    const onTrack = (isPlaying || m.state === 'paused') && m.title;
    return (
      <div
        key={m.id}
        className={`hh-media ${unavailable ? 'hh-media--unavail' : ''} ${busy ? 'hh-busy' : ''} ${bad ? 'hh-bad' : ''}`}
      >
        <div className="hh-media__icon">
          <i
            className={`ti ${everywhere ? 'ti-broadcast' : m.kind === 'tv' ? 'ti-device-tv' : 'ti-speakerphone'}`}
            aria-hidden="true"
          />
        </div>
        <div className="hh-media__body">
          <div className="hh-media__name">{label}</div>
          <div className="hh-media__state">
            {label !== m.name ? `${m.name} · ` : ''}
            {bad ? "didn't take" : busy ? 'working…' : mediaVerb(m.state)}
            {!bad && !busy && vol !== null && !unavailable ? ` · vol ${vol}%` : ''}
          </div>
          {onTrack && !bad && !busy && (
            <div className="hh-media__track">
              {m.title}
              {m.artist ? ` — ${m.artist}` : ''}
            </div>
          )}
        </div>
        <div className="hh-media__transport">
          <button
            className="hh-mbtn"
            aria-label={isPlaying ? `Pause ${label}` : `Play ${label}`}
            disabled={busy || unavailable}
            onClick={() => void act(key, 'media', { id: m.id, action: isPlaying ? 'pause' : 'play' })}
          >
            <i className={`ti ${isPlaying ? 'ti-player-pause' : 'ti-player-play'}`} aria-hidden="true" />
          </button>
          <button
            className="hh-mbtn"
            aria-label={`${label} volume down`}
            disabled={busy || unavailable || vol === null}
            onClick={() =>
              void act(key, 'media', { id: m.id, action: 'volume', level: (vol ?? 0) - VOLUME_STEP })
            }
          >
            <i className="ti ti-minus" aria-hidden="true" />
          </button>
          <button
            className="hh-mbtn"
            aria-label={`${label} volume up`}
            disabled={busy || unavailable || vol === null}
            onClick={() =>
              void act(key, 'media', { id: m.id, action: 'volume', level: (vol ?? 0) + VOLUME_STEP })
            }
          >
            <i className="ti ti-plus" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  // ── Phase 3's tiles ────────────────────────────────────────────────────────

  // A room's thermometer: the reading, and a tap opens its last 24 hours.
  // Inside its own room it's just "Thermometer" (its name IS the room).
  function climateTile(c: HomeClimate, room: string) {
    const id = c.temperatureId;
    const label = !c.label || c.label === room ? 'Thermometer' : c.label;
    const isOpen = id !== null && sparkOpen[id] === true;
    const day = id ? history[id] : undefined;
    return (
      <div key={`climate:${c.area}`} className="hh-ctl hh-ctl--read">
        <button
          className="hh-ctl__row hh-ctl__tap"
          aria-expanded={isOpen}
          disabled={id === null}
          onClick={() => id && toggleSpark(id)}
        >
          <div className="hh-ctl__icon">
            <i className="ti ti-temperature" aria-hidden="true" />
          </div>
          <div className="hh-ctl__body">
            <div className="hh-ctl__name">{label}</div>
            <div className="hh-ctl__state">{tempText(c) ?? 'no reading'}</div>
          </div>
          <i className={`ti hh-room__chev ${isOpen ? 'ti-chevron-down' : 'ti-chart-line'}`} aria-hidden="true" />
        </button>
        {isOpen &&
          (day?.h ? (
            <Sparkline h={day.h} unit={c.unit} />
          ) : day?.failed ? (
            <div className="hh-spark__empty hh-spark__empty--bad">Couldn't read the last day — tap to try again.</div>
          ) : (
            <div className="hh-spark__empty">Reading the last day…</div>
          ))}
      </div>
    );
  }

  // A door contact or a leak sensor. Read only.
  function contactRow(c: HomeContact) {
    const gone = c.state === 'unavailable' || c.state === 'unknown';
    const door = c.kind === 'door';
    const word = gone ? 'Unavailable' : door ? (c.alert ? 'Open' : 'Closed') : c.alert ? 'Leak!' : 'Dry';
    const when = gone ? null : door && c.alert ? durationSince(c.since, now) : sinceClock(c.since, now);
    const icon = door ? (c.alert ? 'ti-door-enter' : 'ti-door') : c.alert ? 'ti-droplet-filled' : 'ti-droplet';
    return (
      <div
        key={c.id}
        className={`hh-ctl hh-ctl--read ${c.alert ? (door ? 'hh-ctl--warn' : 'hh-ctl--alert') : ''} ${gone ? 'hh-media--unavail' : ''}`}
      >
        <div className="hh-ctl__row">
          <div className="hh-ctl__icon">
            <i className={`ti ${icon}`} aria-hidden="true" />
          </div>
          <div className="hh-ctl__body">
            <div className="hh-ctl__name">{c.label}</div>
            <div className="hh-ctl__state">{[word, when].filter(Boolean).join(' · ')}</div>
          </div>
        </div>
      </div>
    );
  }

  // A plug. One with tap toggles and says how long it's been on; any
  // other plug is read only — no toggle at all, never one tap.
  function plugRow(pl: HomePlug) {
    const key = `plug:${pl.id}`;
    const busy = pending[key] === true;
    const bad = failed[key] === true;
    const gone = pl.state === 'unavailable' || pl.state === 'unknown';
    const parts = gone
      ? ['Unavailable']
      : [
          pl.on ? 'On' : 'Off',
          pl.on && pl.tap ? durationSince(pl.since, now) : null,
          pl.watts !== null && (pl.on || pl.watts > 0) ? `${Math.round(pl.watts)} W` : null,
        ];
    return (
      <div
        key={pl.id}
        className={`hh-ctl ${pl.on ? 'hh-ctl--on' : ''} ${busy ? 'hh-busy' : ''} ${bad ? 'hh-bad' : ''} ${gone ? 'hh-media--unavail' : ''}`}
      >
        <div className="hh-ctl__row">
          <div className="hh-ctl__icon">
            <i className={`ti ${pl.tap ? 'ti-flame' : 'ti-plug'}`} aria-hidden="true" />
          </div>
          <div className="hh-ctl__body">
            <div className="hh-ctl__name">{pl.label}</div>
            <div className="hh-ctl__state">
              {bad ? "didn't take" : busy ? 'working…' : parts.filter(Boolean).join(' · ')}
            </div>
          </div>
          {pl.tap ? (
            <button
              className={`hh-toggle ${pl.on ? 'hh-toggle--on' : ''}`}
              aria-label={`${pl.label} ${pl.on ? 'off' : 'on'}`}
              disabled={busy || gone}
              onClick={() => void act(key, 'plug', { id: pl.id, on: !pl.on })}
            />
          ) : (
            <span className="hh-readonly" title="Read only">
              <i className="ti ti-lock" aria-hidden="true" /> read only
            </span>
          )}
        </div>
      </div>
    );
  }

  // The alarm. Read only (Elle, 7 Nov).
  function alarmRow(a: HomeAlarm) {
    const armed = a.state.startsWith('armed');
    const triggered = a.state === 'triggered';
    return (
      <div key={a.id} className={`hh-ctl hh-ctl--read ${triggered ? 'hh-ctl--alert' : armed ? 'hh-ctl--safe' : ''}`}>
        <div className="hh-ctl__row">
          <div className="hh-ctl__icon">
            <i className={`ti ${armed ? 'ti-shield-check' : triggered ? 'ti-alarm' : 'ti-shield'}`} aria-hidden="true" />
          </div>
          <div className="hh-ctl__body">
            <div className="hh-ctl__name">{a.label}</div>
            <div className="hh-ctl__state">
              {[alarmVerb(a.state), sinceClock(a.since, now)].filter(Boolean).join(' · ')}
            </div>
          </div>
          <span className="hh-readonly" title="Read only">
            <i className="ti ti-lock" aria-hidden="true" /> read only
          </span>
        </div>
      </div>
    );
  }

  // Camera batteries — battery % only (Elle, 7 Nov), one tile for the lot.
  function batteryTile(list: HomeBattery[]) {
    return (
      <div key="batteries" className="hh-ctl hh-ctl--read">
        <div className="hh-ctl__row">
          <div className="hh-ctl__icon">
            <i className="ti ti-camera" aria-hidden="true" />
          </div>
          <div className="hh-ctl__body">
            <div className="hh-ctl__name">Camera batteries</div>
          </div>
        </div>
        <div className="hh-batts">
          {list.map((b) => {
            const low = b.level !== null && b.level <= LOW_BATTERY;
            return (
              <div key={b.id} className={`hh-batt ${low ? 'hh-batt--low' : ''}`}>
                <i className={`ti ${batteryIcon(b.level)}`} aria-hidden="true" />
                <span className="hh-batt__name">{b.label}</span>
                <span className="hh-batt__val">{b.level === null ? '—' : `${b.level}%`}</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  function roomCard(card: (typeof cards)[number]) {
    const { area } = card;
    const hasTiles =
      card.lights.length +
        card.media.length +
        card.contacts.length +
        card.plugs.length +
        card.batteries.length +
        card.alarms.length >
        0 || card.climate?.temperature != null;
    const isOpen = hasTiles && (wide || open[area] === true);
    const icon = area === AROUND ? 'ti-home' : AREA_ICON[area] ?? 'ti-door';
    const lit =
      card.lights.some((l) => l.on) ||
      card.media.some((m) => m.state === 'playing') ||
      card.plugs.some((p) => p.tap && p.on);
    const alert = card.contacts.some((c) => c.kind === 'leak' && c.alert);
    const warn = card.contacts.some((c) => c.kind === 'door' && c.alert);
    const head = (
      <>
        <span className="hh-room__name">
          <i className={`ti ${icon}`} aria-hidden="true" /> <span className="hh-room__label">{area}</span>
        </span>
        <span className="hh-room__meta">{roomSummary(card)}</span>
        {hasTiles && !wide && (
          <i className={`ti hh-room__chev ${isOpen ? 'ti-chevron-down' : 'ti-chevron-right'}`} aria-hidden="true" />
        )}
      </>
    );
    return (
      <section
        className={`hh-room ${isOpen ? 'hh-room--open' : ''} ${lit ? 'hh-room--lit' : ''} ${alert ? 'hh-room--alert' : warn ? 'hh-room--warn' : ''}`}
        key={area}
        id={roomDomId(area)}
      >
        {hasTiles && !wide ? (
          <button className="hh-room__head" aria-expanded={isOpen} onClick={() => setRoomOpen(area, !isOpen)}>
            {head}
          </button>
        ) : (
          <div className="hh-room__head">{head}</div>
        )}
        {isOpen && (
          <div className="hh-room__tiles">
            {card.climate && card.climate.temperature !== null && climateTile(card.climate, area)}
            {card.contacts.map(contactRow)}
            {card.alarms.map(alarmRow)}
            {card.lights.map(lightRow)}
            {card.plugs.map(plugRow)}
            {card.media.map((m) => mediaRow(m, area))}
            {card.batteries.length > 0 && batteryTile(card.batteries)}
          </div>
        )}
      </section>
    );
  }

  // A vacuum. Full on the monitor (state, battery, room, chips). Compact on a
  // phone: one line, "Robo · Docked · 100%", Clean on the right, and the room
  // chips behind a tap on the name (Elle, 7 Nov).
  function vacuumCard({ name, areas, live }: (typeof vacs)[number], compact: boolean) {
    const key = `vacuum:${name}`;
    const vPending = pending[key] === true;
    const vBad = failed[key] === true;
    const gone = live === null || live.state === 'unavailable';
    const vBusyNow = live !== null && vacBusy(live.state);
    const chipsKey = `vac:${name}`;
    const chipsOpen = !compact || open[chipsKey] === true;
    const stateText = vBad
      ? "didn't take"
      : vPending
        ? 'working…'
        : live === null
          ? 'Unavailable'
          : [
              vacuumVerb(live.state),
              live.battery != null ? `${live.battery}%` : null,
              !compact && live.currentRoom ? live.currentRoom : null,
            ]
              .filter(Boolean)
              .join(' · ');
    const button = (
      <button
        className="hh-vac__btn"
        disabled={vPending || gone}
        onClick={() => live && void act(key, 'vacuum', { id: live.id, action: vBusyNow ? 'dock' : 'clean' })}
      >
        {vBusyNow ? 'Dock' : 'Clean'}
      </button>
    );
    return (
      <div
        key={name}
        id={vacDomId(name)}
        className={`hh-vac ${compact ? 'hh-vac--compact' : ''} ${vPending ? 'hh-busy' : ''} ${vBad ? 'hh-bad' : ''}`}
      >
        {compact ? (
          <div className="hh-vac__row">
            <button
              className="hh-vac__line"
              aria-expanded={chipsOpen}
              disabled={areas.length === 0}
              onClick={() => setRoomOpen(chipsKey, !chipsOpen)}
            >
              <i className="ti ti-robot hh-vac__mini" aria-hidden="true" />
              <span className="hh-vac__text">
                <span className="hh-vac__name">{name}</span>
                <span className="hh-vac__state"> · {stateText}</span>
              </span>
              {areas.length > 0 && (
                <i
                  className={`ti hh-room__chev ${chipsOpen ? 'ti-chevron-down' : 'ti-chevron-right'}`}
                  aria-hidden="true"
                />
              )}
            </button>
            {button}
          </div>
        ) : (
          <div className="hh-vac__row">
            <div className="hh-vac__icon">
              <i className="ti ti-robot" aria-hidden="true" />
            </div>
            <div className="hh-vac__body">
              <div className="hh-vac__name">{name}</div>
              <div className="hh-vac__state">{stateText}</div>
            </div>
            {button}
          </div>
        )}
        {areas.length > 0 && chipsOpen && (
          <div className="hh-vac__rooms">
            {areas.map((room) => (
              <button
                key={room}
                className="hh-chip hh-chip--sm"
                disabled={vPending || gone}
                onClick={() => live && void act(key, 'vacuum', { id: live.id, action: 'clean_area', area: room })}
              >
                {room}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="hearth">
      {home === null ? (
        <div className="hh-state">
          {loadFailed ? "Couldn't reach the house" : 'Reading the house…'}
        </div>
      ) : (
        <>
          {/* Stale honesty — a quiet ribbon when the panel isn't live, so a
              frozen last-good never masquerades as current. */}
          <StaleRibbon lastSuccessAt={lastSuccessAt} failing={failing} staleMs={STALE_MS} />

          {/* 1. Glance strip — never folds. Each chip jumps to its room. */}
          <div className="hh-glance">
            <div className="hh-glance__top">
              <span
                className={`hh-glance__dot ${glanceQuiet ? '' : 'hh-glance__dot--active'}`}
                aria-hidden="true"
              />
              <div>
                <div className="hh-glance__text">{glanceText}</div>
                <div className="hh-glance__sub">{glanceSub}</div>
              </div>
            </div>
            <div className="hh-gchips">
              {leaks.map((c) => {
                const room = roomOf(c.area);
                return (
                  <button key={c.id} className="hh-gchip hh-gchip--alert" onClick={() => jumpTo(roomDomId(room), room)}>
                    <i className="ti ti-droplet-filled" aria-hidden="true" /> Leak
                    <span className="hh-gchip__where">{c.label}</span>
                  </button>
                );
              })}
              {openDoors.map((c) => {
                const room = roomOf(c.area);
                return (
                  <button key={c.id} className="hh-gchip hh-gchip--warn" onClick={() => jumpTo(roomDomId(room), room)}>
                    <i className="ti ti-door-enter" aria-hidden="true" /> {c.label} open
                    {durationSince(c.since, now) ? (
                      <span className="hh-gchip__where">{durationSince(c.since, now)}</span>
                    ) : null}
                  </button>
                );
              })}
              {glanceClimate && glanceClimate.temperature !== null && (
                <button
                  className="hh-gchip"
                  onClick={() => jumpTo(roomDomId(glanceClimate.area), glanceClimate.area)}
                  aria-label={`${glanceClimate.area}: ${tempText(glanceClimate)}`}
                >
                  <i className="ti ti-temperature" aria-hidden="true" /> {tempText(glanceClimate)}
                  <span className="hh-gchip__where">{glanceClimate.area}</span>
                </button>
              )}
              {onLights.length > 0 && firstLitRoom && (
                <button className="hh-gchip hh-gchip--warm" onClick={() => jumpTo(roomDomId(firstLitRoom), firstLitRoom)}>
                  <i className="ti ti-bulb" aria-hidden="true" /> {onLights.length} light
                  {onLights.length > 1 ? 's' : ''} on
                </button>
              )}
              {playing.map((m) => {
                const room = roomOf(m.area);
                return (
                  <button key={m.id} className="hh-gchip hh-gchip--live" onClick={() => jumpTo(roomDomId(room), room)}>
                    <i className="ti ti-player-play" aria-hidden="true" /> {mediaLabel(m)}
                    {m.title ? <span className="hh-gchip__where">{m.title}</span> : null}
                  </button>
                );
              })}
              {tapPlugsOn.map((p) => {
                const room = roomOf(p.area);
                const dur = durationSince(p.since, now);
                return (
                  <button key={p.id} className="hh-gchip hh-gchip--warm" onClick={() => jumpTo(roomDomId(room), room)}>
                    <i className="ti ti-flame" aria-hidden="true" /> {p.label} on
                    {dur ? <span className="hh-gchip__where">{dur}</span> : null}
                  </button>
                );
              })}
              {alarms.map((a) => {
                const room = roomOf(a.area);
                return (
                  <button
                    key={a.id}
                    className={`hh-gchip ${a.state === 'triggered' ? 'hh-gchip--alert' : ''}`}
                    onClick={() => jumpTo(roomDomId(room), room)}
                  >
                    <i className={`ti ${a.state.startsWith('armed') ? 'ti-shield-check' : 'ti-shield'}`} aria-hidden="true" />{' '}
                    {a.label} <span className="hh-gchip__where">{alarmVerb(a.state).toLowerCase()}</span>
                  </button>
                );
              })}
              {lowBatteries.map((b) => {
                const room = roomOf(b.area);
                return (
                  <button key={b.id} className="hh-gchip hh-gchip--warn" onClick={() => jumpTo(roomDomId(room), room)}>
                    <i className="ti ti-battery-1" aria-hidden="true" /> {b.label}
                    <span className="hh-gchip__where">{b.level}%</span>
                  </button>
                );
              })}
              {vacs.map((v) => (
                <button
                  key={v.name}
                  className={`hh-gchip ${v.live && vacBusy(v.live.state) ? 'hh-gchip--live' : ''}`}
                  onClick={() => jumpTo(vacDomId(v.name))}
                >
                  <i className="ti ti-robot" aria-hidden="true" /> {v.name}{' '}
                  {v.live ? vacuumVerb(v.live.state).toLowerCase() : 'unavailable'}
                  {v.live?.battery != null ? <span className="hh-gchip__where">{v.live.battery}%</span> : null}
                </button>
              ))}
            </div>
          </div>

          {/* 2. Quick actions + the vacuum; a side column on a big monitor. */}
          <div className="hh-house">
            <div className="hh-quick">
              <div className="hh-glance__actions">
                <button
                  className={`hh-action ${armedOff ? 'hh-action--armed' : ''} ${pending['bulk'] ? 'hh-busy' : ''}`}
                  disabled={pending['bulk'] === true}
                  onClick={everythingOff}
                >
                  <i className="ti ti-power" aria-hidden="true" />
                  {armedOff ? 'Sure? Everything off' : 'Everything off'}
                </button>
                <button
                  className={`hh-action ${pending['goodnight'] ? 'hh-busy' : ''}`}
                  disabled={pending['goodnight'] === true}
                  onClick={() => void act('goodnight', 'goodnight', {})}
                >
                  <i className="ti ti-moon" aria-hidden="true" />
                  Goodnight
                </button>
              </div>
              {failed['bulk'] && (
                <div className="hh-glance__fail">Everything off didn't finish. The tiles show what's still on.</div>
              )}
              {/* HA's own scenes and scripts (Elle's picks, her order) —
                  momentary, any room. Goodnight is a big button beside
                  Everything off again (Elle, 7 Nov). */}
              <div className="hh-scenes">
                {actions.map((a) => (
                  <button
                    key={a.id}
                    className={`hh-chip ${flashScene === a.id ? 'hh-chip--flash' : ''} ${pending[`action:${a.id}`] ? 'hh-busy' : ''}`}
                    disabled={pending[`action:${a.id}`] === true}
                    title={a.kind === 'script' ? 'Runs an HA script' : 'Sets an HA scene'}
                    onClick={() => runAction(a.id)}
                  >
                    <i className={`ti ${a.icon}`} aria-hidden="true" /> {a.label}
                  </button>
                ))}
                {more}
              </div>
              {(failed['goodnight'] || noPathLight) && (
                <div className="hh-glance__fail">
                  {partial['goodnight']
                    ? "Goodnight didn't finish: the path light is on, but the rest didn't switch off."
                    : noPathLight
                      ? 'Goodnight has no light yet. Pick one in the Fuse Box, under Hearth registry.'
                      : "Goodnight didn't take."}
                </div>
              )}
              {actions.some((a) => failed[`action:${a.id}`]) && (
                <div className="hh-glance__fail">
                  {actions.find((a) => failed[`action:${a.id}`])?.label} didn't take
                </div>
              )}
            </div>

            {/* Vacuum heroes — never fold. Side column on the monitor; on a phone
                they come after the rooms, compact (Elle, 7 Nov). */}
            {wide && vacs.map((v) => vacuumCard(v, false))}
          </div>

          {/* 3. Rooms — HA's areas in Elle's order. */}
          <div className="hh-rooms">{cards.map(roomCard)}</div>
          {!wide && vacs.length > 0 && <div className="hh-vacs">{vacs.map((v) => vacuumCard(v, true))}</div>}
        </>
      )}
    </div>
  );
}
