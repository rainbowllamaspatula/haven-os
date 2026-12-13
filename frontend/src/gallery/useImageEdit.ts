/**
 * What's being done to the open picture: its edit form, the Delete button's
 * first tap, and the "copied" flash. Held by the Gallery rather than by the view
 * (ImageDetail.tsx), because a save and a delete change the Gallery's own list.
 */
import { useRef, useState } from 'react';
import { api } from '../api';
import type { ImageRow } from './rows';

/** The edit form's draft — strings while typing, parsed on save. */
type EditDraft = { title: string; prompt_author: string; subjects: string[]; tags: string; prompt_raw: string };

const ARM_MS = 3_000; // delete two-tap, same rhythm as the Hearth's Everything off

export function useImageEdit(detailId: string | null, { onSaved, onDelete }: { onSaved: (row: ImageRow) => void; onDelete: (id: string) => void }) {
  const [armedDelete, setArmedDelete] = useState(false);
  const armTimer = useRef<number | null>(null);
  const [copied, setCopied] = useState<string | null>(null); // which copy button just fired
  const [editing, setEditing] = useState<EditDraft | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Copy with a per-button "copied" flash; execCommand fallback for older iOS.
  function copyText(key: string, text: string) {
    void (async () => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopied(key);
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
    })();
  }

  function armDelete(id: string) {
    if (!armedDelete) {
      setArmedDelete(true);
      if (armTimer.current) clearTimeout(armTimer.current);
      armTimer.current = window.setTimeout(() => setArmedDelete(false), ARM_MS);
      return;
    }
    if (armTimer.current) clearTimeout(armTimer.current);
    setArmedDelete(false);
    onDelete(id);
  }

  // Detail closes or changes → the delete arm and any open edit reset with it,
  // before the next image is drawn.
  const [armedFor, setArmedFor] = useState(detailId);
  if (armedFor !== detailId) {
    setArmedFor(detailId);
    setArmedDelete(false);
    setEditing(null);
    setEditError(null);
  }

  function startEdit(row: ImageRow) {
    setEditError(null);
    setEditing({
      title: row.title ?? '',
      prompt_author: row.prompt_author ?? '',
      subjects: row.subjects ?? [],
      tags: (row.tags ?? []).join(', '),
      prompt_raw: row.prompt_raw,
    });
  }

  // Only what changed goes up; prompt_raw only on imports (the server
  // refuses it elsewhere — a door-made prompt is the record of what was asked).
  async function saveEdit(row: ImageRow) {
    if (!editing || saving) return;
    const tags = [...new Set(editing.tags.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean))];
    const body: Record<string, unknown> = { id: row.id };
    if (editing.title.trim() !== (row.title ?? '')) body.title = editing.title;
    if (editing.prompt_author.trim() !== (row.prompt_author ?? '')) body.prompt_author = editing.prompt_author;
    if ([...editing.subjects].sort().join() !== [...(row.subjects ?? [])].sort().join()) body.subjects = editing.subjects;
    if (tags.join() !== (row.tags ?? []).join()) body.tags = tags;
    if (row.source === 'import' && editing.prompt_raw.trim() !== row.prompt_raw) body.prompt_raw = editing.prompt_raw;
    if (Object.keys(body).length === 1) {
      setEditing(null);
      return;
    }
    setSaving(true);
    setEditError(null);
    try {
      const res = await api(`/gallery/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!data.ok) {
        setEditError(data.error ?? 'save failed');
        return;
      }
      onSaved(data.image);
      setEditing(null);
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return { armedDelete, armDelete, copied, copyText, editing, setEditing, startEdit, saveEdit, editError, saving };
}

export type ImageEdit = ReturnType<typeof useImageEdit>;
