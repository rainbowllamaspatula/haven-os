/**
 * The wardrobe's settings, on the Workshop's panel: the home place and the temperature bands.
 */
import { useCallback, useEffect, useState } from 'react';
import { fbFetch, useSavedCopies, type CircuitProps } from './shared';
import { UnsavedMark } from './UnsavedMark';
import { useIdentity } from '../identity';
import { WARDROBE_WORDS } from '../this-house';

// The Dressing Room (stage 2): wardrobe.place + wardrobe.bands, validated by
// backend/src/wardrobe/settings.ts. Held as text while editing.
type WardrobeCfg = { name: string; lat: string; lon: string; hot: string; warm: string; cool: string };
const WARDROBE_FIELDS: Array<{ key: keyof WardrobeCfg; label: string }> = [
  { key: 'name', label: WARDROBE_WORDS.homePlace },
  { key: 'lat', label: 'Latitude' },
  { key: 'lon', label: 'Longitude' },
  { key: 'hot', label: 'Hot from (feels-like high, °C)' },
  { key: 'warm', label: 'Warm from (°C)' },
  { key: 'cool', label: 'Cool from (°C) — anything lower is Cold' },
];
const wardrobeToText = (
  place: { name: string; lat: number; lon: number } | null,
  bands: { hot: number; warm: number; cool: number },
): WardrobeCfg => ({
  name: place?.name ?? '',
  lat: place ? String(place.lat) : '',
  lon: place ? String(place.lon) : '',
  hot: String(bands.hot),
  warm: String(bands.warm),
  cool: String(bands.cool),
});

export function WardrobeSettings({ open, ready }: Pick<CircuitProps, 'open' | 'ready'>) {
  const companion = useIdentity().companion_name;
  const { markSaved, arrive, unsaved, discard } = useSavedCopies();
  // The Dressing Room (stage 2, 5 Nov 2026): home place + band cut-offs.
  const [wardrobeCfg, setWardrobeCfg] = useState<WardrobeCfg | null>(null);
  const [wardrobeMsg, setWardrobeMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [wardrobeBusy, setWardrobeBusy] = useState(false);

  useEffect(() => {
    if (!open || !ready) return;
    fbFetch('/fusebox/wardrobe')
      .then((r) => r.json())
      .then((d) => {
        if (d.ok) arrive('wardrobe', wardrobeToText(d.place ?? null, d.bands), setWardrobeCfg);
        else setWardrobeMsg({ ok: false, text: d.error ?? 'The Dressing Room settings are not answering.' });
      })
      .catch(() => setWardrobeMsg({ ok: false, text: 'The Dressing Room settings are not answering.' }));
  }, [open, ready, arrive]);

  const saveWardrobe = useCallback(async () => {
    if (!wardrobeCfg || wardrobeBusy) return;
    setWardrobeBusy(true);
    setWardrobeMsg(null);
    const c = wardrobeCfg;
    const placeEmpty = !c.name.trim() && !c.lat.trim() && !c.lon.trim();
    try {
      const res = await fbFetch('/fusebox/wardrobe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          place: placeEmpty ? null : { name: c.name, lat: c.lat, lon: c.lon },
          bands: { hot: c.hot, warm: c.warm, cool: c.cool },
        }),
      });
      const data = await res.json();
      if (data.ok) markSaved('wardrobe', wardrobeCfg);
      setWardrobeMsg(
        data.ok
          ? { ok: true, text: `Saved. ${companion}'s next suggestion reads the forecast there.` }
          : { ok: false, text: data.error ?? 'Save failed.' },
      );
    } catch {
      setWardrobeMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setWardrobeBusy(false);
    }
  }, [wardrobeCfg, wardrobeBusy, markSaved]);

  // Fill lat/lon from a town name (Open-Meteo's keyless geocoder) or the device.
  const findWardrobePlace = useCallback(async () => {
    const q = wardrobeCfg?.name.trim();
    if (!q) {
      setWardrobeMsg({ ok: false, text: 'Type the town first, then Find.' });
      return;
    }
    try {
      const res = await fetch(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=en&format=json`,
      );
      const d = await res.json();
      const r = d?.results?.[0];
      if (!r) {
        setWardrobeMsg({ ok: false, text: `Couldn't find "${q}".` });
        return;
      }
      setWardrobeCfg((m) => m && { ...m, lat: String(r.latitude), lon: String(r.longitude) });
      setWardrobeMsg({ ok: true, text: `Found ${[r.name, r.admin1, r.country].filter(Boolean).join(', ')}. Save to keep it.` });
    } catch {
      setWardrobeMsg({ ok: false, text: 'The place lookup is not answering.' });
    }
  }, [wardrobeCfg]);

  const useDeviceForWardrobe = useCallback(() => {
    if (!navigator.geolocation) {
      setWardrobeMsg({ ok: false, text: 'This device has no location to give.' });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setWardrobeCfg(
          (m) => m && { ...m, lat: pos.coords.latitude.toFixed(4), lon: pos.coords.longitude.toFixed(4) },
        );
        setWardrobeMsg({ ok: true, text: "Got this device's location. Name it, then Save." });
      },
      () => setWardrobeMsg({ ok: false, text: "The device didn't share its location." }),
      { timeout: 10_000 },
    );
  }, []);

  if (!open) return null;
  return (
    <>
      {/* ── The Dressing Room (5 Nov 2026) — where Jay reads the weather ─ */}
      <div className="fusebox__seclabel">The Dressing Room — home place and temperature bands</div>
      {!wardrobeCfg && !wardrobeMsg && <div className="fusebox__checking">Reading the Dressing Room settings…</div>}
      {wardrobeCfg && (
        <>
          {WARDROBE_FIELDS.map((f) => (
            <div key={f.key} className="fusebox__memformrow fusebox__wsrow">
              <span className="fusebox__wslabel">{f.label}</span>
              <input
                className="fusebox__keyinput fusebox__wsid"
                value={wardrobeCfg[f.key]}
                spellCheck={false}
                inputMode={f.key === 'name' ? 'text' : 'decimal'}
                onChange={(e) => setWardrobeCfg((m) => m && { ...m, [f.key]: e.target.value })}
              />
            </div>
          ))}
          <div className="fusebox__memformrow">
            <span className="fusebox__memformspacer" />
            <button className="fusebox__keybtn" onClick={findWardrobePlace}>
              Find the town
            </button>
            <button className="fusebox__keybtn" onClick={useDeviceForWardrobe}>
              Use this device&apos;s location
            </button>
            <UnsavedMark show={unsaved('wardrobe', wardrobeCfg)} onDiscard={() => discard('wardrobe', setWardrobeCfg)} />
            <button
              className="fusebox__keybtn fusebox__keybtn--primary"
              disabled={wardrobeBusy}
              onClick={saveWardrobe}
            >
              {wardrobeBusy ? 'Saving…' : 'Save Dressing Room settings'}
            </button>
          </div>
        </>
      )}
      {wardrobeMsg && (
        <div className={`fusebox__keynote ${wardrobeMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
          {wardrobeMsg.text}
        </div>
      )}
      <div className="fusebox__foot">
        Bands are judged on the day&apos;s feels-like high: Hot from the first number up, Warm from
        the second, Cool from the third, Cold below that. Clear the place to leave it unset — {companion}{' '}
        then says there&apos;s no forecast rather than guessing.
      </div>
    </>
  );
}
