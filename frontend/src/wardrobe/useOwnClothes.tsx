/**
 * "From the Dressing Room" (7 Nov 2026), in the Gallery's composer: her saved
 * outfits and pieces as the one-off, so a picture puts her in her own clothes.
 * The Gallery is given this by rooms.tsx.
 */
import { useState } from 'react';
import { api, apiUrl } from '../api';
import type { OneoffPicker } from '../gallery/picker';

type WardrobeChoice = { source: string; name: string; thumb: string; kind: 'outfit' | 'piece' };

export const useOwnClothes: OneoffPicker = (attach) => {
  const [wardrobe, setWardrobe] = useState<{ status: 'loading' | 'ready' | 'error'; choices: WardrobeChoice[]; error?: string } | null>(null);

  // The Dressing Room's outfits (with a picture) and pieces (with a photo, not
  // gone), read once when the picker opens.
  async function openWardrobe() {
    if (wardrobe) {
      setWardrobe(null);
      return;
    }
    setWardrobe({ status: 'loading', choices: [] });
    try {
      const res = await api('/wardrobe/state');
      const data = await res.json();
      if (!res.ok || !data?.ok) throw new Error(data?.error ?? "The Dressing Room didn't answer.");
      type W = { id: string; name: string; thumb_key: string | null; archived: boolean; fate: string };
      type O = { id: string; name: string; picture_key: string | null };
      const outfits = ((data.outfits ?? []) as O[])
        .filter((o) => o.picture_key)
        .map((o): WardrobeChoice => ({ source: `outfit:${o.id}`, name: o.name, thumb: o.picture_key!, kind: 'outfit' }));
      const pieces = ((data.items ?? []) as W[])
        .filter((i) => i.thumb_key && !i.archived && i.fate !== 'donate' && i.fate !== 'bin')
        .map((i): WardrobeChoice => ({ source: `piece:${i.id}`, name: i.name, thumb: i.thumb_key!, kind: 'piece' }));
      setWardrobe({ status: 'ready', choices: [...outfits, ...pieces] });
    } catch (err) {
      setWardrobe({ status: 'error', choices: [], error: err instanceof Error ? err.message : 'no Dressing Room' });
    }
  }

  function pick(c: WardrobeChoice) {
    setWardrobe(null);
    attach(apiUrl(`/wardrobe/file/${c.thumb}`), async () => {
      const res = await api('/gallery/oneoff-wardrobe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: c.source }),
      });
      const data = await res.json();
      if (!data.ok || typeof data.path !== 'string') throw new Error(data.error ?? "couldn't use that");
      return { path: data.path, note: typeof data.note === 'string' ? data.note : undefined };
    });
  }

  return {
    chip: (
      <button className={`gal-chip ${wardrobe ? 'gal-chip--on' : ''}`} aria-expanded={!!wardrobe} onClick={() => void openWardrobe()}>
        <i className="ti ti-hanger" aria-hidden="true" /> From the Dressing Room
      </button>
    ),
    panel: wardrobe && (
      <div className="gal-wardrobe" role="listbox" aria-label="Outfits and pieces">
        {wardrobe.status === 'loading' && <span className="gal-composer__hint">Opening the Dressing Room…</span>}
        {wardrobe.status === 'error' && <span className="gal-composer__hint">{wardrobe.error}</span>}
        {wardrobe.status === 'ready' && wardrobe.choices.length === 0 && (
          <span className="gal-composer__hint">Nothing with a picture yet — outfits get theirs when first opened.</span>
        )}
        {wardrobe.choices.map((c) => (
          <button key={c.source} className="gal-wardrobe__pick" role="option" aria-selected={false} onClick={() => pick(c)}>
            <img src={apiUrl(`/wardrobe/file/${c.thumb}`)} alt="" loading="lazy" />
            <span>
              {c.kind === 'outfit' && <i className="ti ti-layout-collage" aria-hidden="true" />} {c.name}
            </span>
          </button>
        ))}
      </div>
    ),
  };
};
