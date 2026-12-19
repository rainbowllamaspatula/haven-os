/** Matching the columns of somebody's Notion database to what the house can use (NotionCircuit.tsx). */
export type Role = { key: string; label: string; types: string[]; called?: string[] };
export type Column = { name: string; type: string };

/** Notion's own names for its kinds of column. */
const KINDS: Record<string, string> = {
  title: 'Title',
  date: 'Date',
  created_time: 'Created time',
  status: 'Status',
  select: 'Select',
  multi_select: 'Multi-select',
  checkbox: 'Checkbox',
  rich_text: 'Text',
};

/** "Select or Status": the kinds of column this can be. */
export function kindsOf(role: Role): string {
  const names = role.types.map((t) => KINDS[t] ?? t);
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}

const plain = (s: string) => s.trim().toLowerCase();

/**
 * The plain ones, filled in for the owner to check: a column of the right kind with the
 * same name, or one it often goes by. Each column once. Anything else stays "not used".
 */
export function likely(roles: Role[], columns: Column[]): Record<string, string> {
  const out: Record<string, string> = {};
  const taken = new Set<string>();
  const names = (r: Role) => [r.label, ...(r.called ?? [])].map(plain);
  // Its own name first, for all of them, so nothing borrows a column another one is named after.
  for (const pick of [(r: Role) => names(r).slice(0, 1), names]) {
    for (const r of roles) {
      if (out[r.key]) continue;
      const found = r.types.includes('title')
        ? columns.find((c) => c.type === 'title')
        : pick(r)
            .map((name) => columns.find((c) => plain(c.name) === name && r.types.includes(c.type) && !taken.has(c.name)))
            .find(Boolean);
      if (!found) continue;
      out[r.key] = found.name;
      taken.add(found.name);
    }
  }
  return out;
}
