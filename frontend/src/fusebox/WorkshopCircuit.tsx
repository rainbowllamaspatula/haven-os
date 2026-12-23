/**
 * The Workshop circuit: where it points in Notion, its own blocks, and between them the
 * settings of the rooms that keep theirs here.
 */
import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { useOnLeave } from '../hooks';
import { Labelled } from './Labelled';
import { fbFetch, useSavedCopies, type CircuitProps } from './shared';
import { inFormWords, notionIdIn } from './notionIds';
import { UnsavedMark } from './UnsavedMark';
import { NOTION_PICKS, NOTION_ROOTS } from '../this-house';

type WorkshopMappings = Record<string, string>;
// Generic parent blocks (18 Jul brief) — a Workshop block as data: one or
// more Notion sources, per-source properties + VDS accent, one sorted list.
type BlockSource = { data_source_id: string; accent: string; properties: string[] };
type WorkshopBlock = {
  name: string;
  icon: string;
  sources: BlockSource[];
  sort: { property: string; direction: 'asc' | 'desc' };
};
type SchemaProp = { name: string; type: string; supported: boolean };
// The design system is the guardrail — named VDS accents only, no hex.
const VDS_ACCENTS = ['teal', 'bronze', 'sage', 'amber', 'red', 'muted'];
// Outline glyphs only — the bundled webfont carries no filled variants
// (the ghost-glyphs lesson).
const BLOCK_ICONS = [
  'ti-database', 'ti-notebook', 'ti-checklist', 'ti-book', 'ti-school',
  'ti-flask', 'ti-clipboard-text', 'ti-files', 'ti-list-details', 'ti-tag',
];
// Mapping KEYS are stable config identifiers (the Décor slot-key ruling);
// the labels are neutral descriptions of what each root does.
const MAPPING_FIELDS: Array<{ key: string; label: string }> = [
  // What these three are for depends on where the house keeps its journal and projects.
  { key: 'journal_ds', label: NOTION_ROOTS.journal_ds },
  { key: 'projects_db', label: NOTION_ROOTS.projects_db },
  { key: 'projects_ds', label: NOTION_ROOTS.projects_ds },
  { key: 'jayhq_page', label: "The companion's HQ root (page)" },
  { key: 'snugglezone_page', label: 'Workspace root (page)' },
  { key: 'tasks_ds', label: 'Tasks (data source)' },
];

/** `rooms`: the settings of the rooms that keep theirs here (circuits.tsx). */
/** `mappings: false`: a house that sets where its Notion is on a page of its own leaves the form off. */
export function WorkshopCircuit({ open, ready, onBack, rooms, mappings = true }: CircuitProps & { rooms?: ReactNode; mappings?: boolean }) {
  const { markSaved, arrive, unsaved, discard } = useSavedCopies();

  const [wsMappings, setWsMappings] = useState<WorkshopMappings | null>(null);
  const [wsMsg, setWsMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [wsBusy, setWsBusy] = useState(false);
  const [wsDatabases, setWsDatabases] = useState<Array<{ id: string; title: string }> | null>(null);
  // The generic-block builder (18 Jul extension).
  const [wsBlocks, setWsBlocks] = useState<WorkshopBlock[] | null>(null);
  const [blocksMsg, setBlocksMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [blocksBusy, setBlocksBusy] = useState(false);
  // Fetched per-source schemas: ds id → property list (or 'loading').
  const [schemas, setSchemas] = useState<Record<string, SchemaProp[] | 'loading'>>({});
  useEffect(() => {
    if (!open || !ready) return;
    fbFetch('/fusebox/workshop')
      .then((r) => r.json())
      .then((d) => {
        if (d.ok && d.mappings) arrive('workshop', d.mappings, setWsMappings);
        else setWsMsg({ ok: false, text: d.error ?? 'The workshop circuit is not answering.' });
      })
      .catch(() => setWsMsg({ ok: false, text: 'The workshop circuit is not answering.' }));
    fbFetch('/fusebox/workshop/blocks')
      .then((r) => r.json())
      .then((d) => {
        if (d.ok && Array.isArray(d.blocks)) arrive('blocks', d.blocks, setWsBlocks);
        else setBlocksMsg({ ok: false, text: d.error ?? 'The blocks are not answering.' });
      })
      .catch(() => setBlocksMsg({ ok: false, text: 'The blocks are not answering.' }));
  }, [open, ready, arrive]);
  useOnLeave(open, () => {
    setWsMsg(null);
    setWsDatabases(null);
    setBlocksMsg(null);
    setSchemas({});
  });

  const fetchWsDatabases = useCallback(async () => {
    setWsDatabases(null);
    setWsMsg({ ok: true, text: 'Asking Notion what the token can see…' });
    try {
      const res = await fbFetch('/fusebox/workshop/databases');
      const data = await res.json();
      if (data.ok) {
        setWsDatabases(data.databases);
        setWsMsg(null);
      } else {
        setWsMsg({ ok: false, text: data.error ?? 'Notion did not answer.' });
      }
    } catch {
      setWsMsg({ ok: false, text: 'Notion did not answer.' });
    }
  }, []);

  // ── Generic-block builder handlers ────────────────────────────────────────

  // Per-source schema fetch: properties are ticked from what the source
  // actually has, never typed from memory. Unsupported types come back
  // flagged so the panel can show them greyed with their type named.
  const fetchSchema = useCallback(async (dsId: string) => {
    setSchemas((s) => ({ ...s, [dsId]: 'loading' }));
    try {
      const res = await fbFetch(`/fusebox/workshop/schema?id=${encodeURIComponent(dsId)}`);
      const data = await res.json();
      if (data.ok && Array.isArray(data.properties)) {
        setSchemas((s) => ({ ...s, [dsId]: data.properties }));
      } else {
        setSchemas((s) => {
          const rest = { ...s };
          delete rest[dsId];
          return rest;
        });
        setBlocksMsg({ ok: false, text: data.error ?? 'Notion did not answer with a schema.' });
      }
    } catch {
      setSchemas((s) => {
        const rest = { ...s };
        delete rest[dsId];
        return rest;
      });
      setBlocksMsg({ ok: false, text: 'Notion did not answer with a schema.' });
    }
  }, []);

  const patchBlock = useCallback((bi: number, patch: (b: WorkshopBlock) => WorkshopBlock) => {
    setWsBlocks((blocks) => {
      if (!blocks) return blocks;
      const next = [...blocks];
      next[bi] = patch(next[bi]);
      return next;
    });
  }, []);

  const saveBlocks = useCallback(async () => {
    if (!wsBlocks || blocksBusy) return;
    setBlocksBusy(true);
    setBlocksMsg(null);
    try {
      const res = await fbFetch('/fusebox/workshop/blocks/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(wsBlocks),
      });
      const data = await res.json();
      if (data.ok) markSaved('blocks', wsBlocks);
      setBlocksMsg(
        data.ok
          ? { ok: true, text: 'Saved. The Workshop grows the block on its next open — no deploy.' }
          : { ok: false, text: data.error ?? 'Save failed.' },
      );
    } catch {
      setBlocksMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setBlocksBusy(false);
    }
  }, [wsBlocks, blocksBusy, markSaved]);

  const saveWorkshop = useCallback(async () => {
    if (!wsMappings || wsBusy) return;
    setWsBusy(true);
    setWsMsg(null);
    try {
      // A copied Notion link, or an id with a stray space or invisible character, goes in as the id.
      const sent = Object.fromEntries(Object.entries(wsMappings).map(([k, v]) => [k, notionIdIn(v)]));
      const res = await fbFetch('/fusebox/workshop/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sent),
      });
      const data = await res.json();
      if (data.ok) {
        setWsMappings(sent);
        markSaved('workshop', sent);
      }
      setWsMsg(
        data.ok
          ? { ok: true, text: 'Saved. The Workshop reads the new mappings on its next fetch.' }
          : { ok: false, text: data.error ? inFormWords(data.error, MAPPING_FIELDS) : 'Save failed.' },
      );
    } catch {
      setWsMsg({ ok: false, text: 'Save failed — the panel is not answering.' });
    } finally {
      setWsBusy(false);
    }
  }, [wsMappings, wsBusy, markSaved]);

  // The rooms' settings stay mounted while this is shut, and show nothing: that's
  // what keeps an unsaved edit of theirs (shared.ts).
  return (
    <div className="fusebox__workshop" hidden={!open}>
      {open && (
        <>
          <button className="fusebox__back" onClick={onBack}>
            <i className="ti ti-arrow-left" aria-hidden="true" /> board
          </button>

          {mappings && !wsMappings && <div className="fusebox__checking">Reading the mappings…</div>}

          {mappings && wsMappings && (
            <>
              {MAPPING_FIELDS.map((f) => (
                <div key={f.key} className="fusebox__memformrow fusebox__wsrow">
                  <span className="fusebox__wslabel">{f.label}</span>
                  <input
                    className="fusebox__keyinput fusebox__wsid"
                    value={wsMappings[f.key] ?? ''}
                    spellCheck={false}
                    onChange={(e) =>
                      setWsMappings((m) => m && { ...m, [f.key]: e.target.value })
                    }
                  />
                </div>
              ))}
              <div className="fusebox__memformrow">
                <button className="fusebox__keybtn" onClick={fetchWsDatabases}>
                  List data sources the token can see
                </button>
                <span className="fusebox__memformspacer" />
                <UnsavedMark show={unsaved('workshop', wsMappings)} onDiscard={() => discard('workshop', setWsMappings)} />
                <button
                  className="fusebox__keybtn fusebox__keybtn--primary"
                  disabled={wsBusy}
                  onClick={saveWorkshop}
                >
                  {wsBusy ? 'Saving…' : 'Save mappings'}
                </button>
              </div>
              {wsDatabases && (
                <div className="fusebox__wspicker">
                  {wsDatabases.map((d) => (
                    <div key={d.id} className="fusebox__memformrow fusebox__wsrow">
                      <span className="fusebox__wslabel">{d.title}</span>
                      <span className="fusebox__wsidtext">{d.id}</span>
                      {NOTION_PICKS.map((slot) => (
                        <button
                          key={slot}
                          className="fusebox__keybtn"
                          onClick={() => setWsMappings((m) => m && { ...m, [slot]: d.id })}
                        >
                          → {slot.replace('_ds', '')}
                        </button>
                      ))}
                    </div>
                  ))}
                  {wsDatabases.length === 0 && (
                    <div className="fusebox__checking">The token sees no data sources.</div>
                  )}
                </div>
              )}
              {wsMsg && (
                <div className={`fusebox__keynote ${wsMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
                  {wsMsg.text}
                </div>
              )}
              <div className="fusebox__foot">
                Page ids (the HQ root, the workspace root) come from Notion&apos;s copy-link —
                the picker lists data sources only. Consumers read these per call:
                a repoint is live on the next fetch.
              </div>
            </>
          )}
        </>
      )}

      {rooms}

      {open && (
        <>
          {/* ── Generic parent blocks (18 Jul extension) ─────────────── */}
          <div className="fusebox__seclabel">
            Parent blocks (composable — one or more sources, one sorted list)
          </div>
          {!wsBlocks && <div className="fusebox__checking">Reading the blocks…</div>}
          {wsBlocks && (
            <>
              {wsBlocks.map((block, bi) => {
                const tickedUnion = [
                  'title',
                  ...new Set(block.sources.flatMap((s) => s.properties)),
                ];
                return (
                  <div key={bi} className="fusebox__roster">
                    <div className="fusebox__memformrow fusebox__lightrow">
                      <Labelled as="Block name">
                        <input
                          className="fusebox__keyinput"
                          placeholder="Assessments"
                          value={block.name}
                          onChange={(e) => patchBlock(bi, (b) => ({ ...b, name: e.target.value }))}
                        />
                      </Labelled>
                      <Labelled as="Icon">
                        <select
                          className="fusebox__select"
                          value={block.icon}
                          onChange={(e) => patchBlock(bi, (b) => ({ ...b, icon: e.target.value }))}
                        >
                          {[...new Set([block.icon, ...BLOCK_ICONS])].map((ic) => (
                            <option key={ic} value={ic}>{ic.replace('ti-', '')}</option>
                          ))}
                        </select>
                      </Labelled>
                      <button
                        className="fusebox__keybtn"
                        onClick={() => setWsBlocks((bs) => bs && bs.filter((_, i) => i !== bi))}
                      >
                        Remove block
                      </button>
                    </div>

                    {block.sources.map((src, si) => {
                      const dsTitle =
                        wsDatabases?.find((d) => d.id === src.data_source_id)?.title ??
                        `${src.data_source_id.slice(0, 8)}…`;
                      const schema = schemas[src.data_source_id];
                      return (
                        <div key={src.data_source_id} className="fusebox__blocksrc">
                          <div className="fusebox__memformrow fusebox__lightrow">
                            <span className="fusebox__rosterarea" title={src.data_source_id}>
                              {dsTitle}
                            </span>
                            <Labelled as="Colour">
                              <select
                                className="fusebox__select"
                                value={src.accent}
                                onChange={(e) =>
                                  patchBlock(bi, (b) => ({
                                    ...b,
                                    sources: b.sources.map((s, i) =>
                                      i === si ? { ...s, accent: e.target.value } : s,
                                    ),
                                  }))
                                }
                              >
                                {VDS_ACCENTS.map((a) => (
                                  <option key={a} value={a}>{a}</option>
                                ))}
                              </select>
                            </Labelled>
                            <span
                              className={`fusebox__accentdot fusebox__accentdot--${src.accent}`}
                              aria-hidden="true"
                            />
                            <button
                              className="fusebox__keybtn"
                              disabled={schema === 'loading'}
                              onClick={() => void fetchSchema(src.data_source_id)}
                            >
                              {schema === 'loading' ? 'Fetching…' : 'Fetch properties'}
                            </button>
                            <button
                              className="fusebox__keybtn"
                              onClick={() =>
                                patchBlock(bi, (b) => ({
                                  ...b,
                                  sources: b.sources.filter((_, i) => i !== si),
                                }))
                              }
                            >
                              ×
                            </button>
                          </div>
                          {Array.isArray(schema) ? (
                            <div className="fusebox__halights">
                              {schema.map((p) => (
                                <button
                                  key={p.name}
                                  className={`fusebox__keybtn ${src.properties.includes(p.name) ? 'fusebox__keybtn--primary' : ''}`}
                                  disabled={!p.supported}
                                  title={p.supported ? p.type : `${p.type} — renders as "—"`}
                                  onClick={() =>
                                    patchBlock(bi, (b) => ({
                                      ...b,
                                      sources: b.sources.map((s, i) =>
                                        i === si
                                          ? {
                                              ...s,
                                              properties: s.properties.includes(p.name)
                                                ? s.properties.filter((x) => x !== p.name)
                                                : [...s.properties, p.name],
                                            }
                                          : s,
                                      ),
                                    }))
                                  }
                                >
                                  {p.name}
                                  {!p.supported && ` (${p.type})`}
                                </button>
                              ))}
                            </div>
                          ) : (
                            src.properties.length > 0 && (
                              <div className="fusebox__halights">
                                {src.properties.map((p) => (
                                  <span key={p} className="fusebox__keybtn" aria-disabled="true">
                                    {p}
                                  </span>
                                ))}
                              </div>
                            )
                          )}
                        </div>
                      );
                    })}

                    {wsDatabases ? (
                      <div className="fusebox__halights">
                        {wsDatabases
                          .filter((d) => !block.sources.some((s) => s.data_source_id === d.id))
                          .map((d) => (
                            <button
                              key={d.id}
                              className="fusebox__keybtn"
                              disabled={block.sources.length >= 4}
                              onClick={() =>
                                patchBlock(bi, (b) => ({
                                  ...b,
                                  sources: [
                                    ...b.sources,
                                    {
                                      data_source_id: d.id,
                                      accent:
                                        VDS_ACCENTS.find(
                                          (a) => !b.sources.some((s) => s.accent === a),
                                        ) ?? 'teal',
                                      properties: [],
                                    },
                                  ],
                                }))
                              }
                            >
                              + {d.title}
                            </button>
                          ))}
                      </div>
                    ) : (
                      <div className="fusebox__memformrow">
                        <button className="fusebox__keybtn" onClick={fetchWsDatabases}>
                          List data sources the token can see
                        </button>
                        <span className="fusebox__edithint">to add sources to this block</span>
                      </div>
                    )}

                    <div className="fusebox__memformrow">
                      <span className="fusebox__edithint">sorted by</span>
                      <select
                        className="fusebox__select"
                        value={block.sort.property}
                        onChange={(e) =>
                          patchBlock(bi, (b) => ({
                            ...b,
                            sort: { ...b.sort, property: e.target.value },
                          }))
                        }
                      >
                        {[...new Set([block.sort.property, ...tickedUnion])].map((p) => (
                          <option key={p} value={p}>{p}</option>
                        ))}
                      </select>
                      <select
                        className="fusebox__select"
                        value={block.sort.direction}
                        onChange={(e) =>
                          patchBlock(bi, (b) => ({
                            ...b,
                            sort: {
                              ...b.sort,
                              direction: e.target.value === 'desc' ? 'desc' : 'asc',
                            },
                          }))
                        }
                      >
                        <option value="asc">ascending</option>
                        <option value="desc">descending</option>
                      </select>
                      <span className="fusebox__edithint">
                        one merged list — source shows as the tile&apos;s accent bar
                      </span>
                    </div>
                  </div>
                );
              })}

              <div className="fusebox__memformrow">
                <button
                  className="fusebox__keybtn"
                  disabled={wsBlocks.length >= 8}
                  onClick={() =>
                    setWsBlocks((bs) =>
                      bs && [
                        ...bs,
                        {
                          name: '',
                          icon: 'ti-database',
                          sources: [],
                          sort: { property: 'title', direction: 'asc' as const },
                        },
                      ],
                    )
                  }
                >
                  + Add block
                </button>
                <span className="fusebox__edithint">
                  read-only tiles; five property types render, the rest show an honest —
                </span>
                <span className="fusebox__memformspacer" />
                <UnsavedMark show={unsaved('blocks', wsBlocks)} onDiscard={() => discard('blocks', setWsBlocks)} />
                <button
                  className="fusebox__keybtn fusebox__keybtn--primary"
                  disabled={blocksBusy}
                  onClick={saveBlocks}
                >
                  {blocksBusy ? 'Saving…' : 'Save blocks'}
                </button>
              </div>
            </>
          )}
          {blocksMsg && (
            <div className={`fusebox__keynote ${blocksMsg.ok ? '' : 'fusebox__keynote--bad'}`}>
              {blocksMsg.text}
            </div>
          )}
        </>
      )}
    </div>
  );
}
