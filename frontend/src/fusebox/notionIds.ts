/**
 * What the Workshop mappings form does with what's pasted into it, and how it
 * words what comes back.
 */

const ID = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi;

/**
 * The Notion id in what was pasted: a bare id, a copied link
 * (notion.so/Title-<id>?pvs=4), or an id with a stray space or invisible
 * character. In a link, what follows `?` is left out (a database link's `?v=`
 * is its view, not the database), and the last id before it wins. Nothing
 * that looks like an id: left as it was, for the house to say why.
 */
export function notionIdIn(pasted: string): string {
  const found = pasted.replace(/[\u200B-\u200D\uFEFF\s]/g, '').split('?')[0].match(ID);
  return found ? found[found.length - 1] : pasted;
}

/** The house's message, with each field's code name replaced by its label on the form. */
export function inFormWords(message: string, fields: Array<{ key: string; label: string }>): string {
  return fields.reduce((said, f) => said.split(f.key).join(`"${f.label}"`), message);
}
