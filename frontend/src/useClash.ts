/**
 * What an edit form remembers so it can ask "this changed while you had it
 * open" (audit 3.14). The rule is in changedFields.ts and the question is
 * SaveClash.tsx; this is the little a form has to hold between the two.
 *
 *     const clash = useClash<Shape, Record>(shapeOf(record));   // null for a new record
 *     …
 *     const changed = whatToSend(clash.from, mine);             // null: nothing to send
 *     try { await post({ ...changed.patch, _was: changed.was }) }
 *     catch (e) {
 *       const held = movedRecord<Record>(e, 'record');
 *       if (held) return clash.refused(mine, shapeOf(held), held);
 *       …
 *     }
 *     …
 *     {clash.clash && <SaveClash what={clash.words(WORDS)} onMine={() => choose('mine')} onLatest={() => choose('latest')} />}
 *
 * and `choose` calls `clash.settle(choice)`, puts what it hands back into
 * the form, and saves again from there.
 */
import { useState } from 'react';
import { afterChoice, clashingKeys, type Choice } from './changedFields';

export function useClash<D extends object, R = unknown>(start: D | null) {
  // What the next save is compared with: the record as the form last knew it.
  const [from, setFrom] = useState<D | null>(start);
  const [clash, setClash] = useState<{ mine: D; latest: D; held: R } | null>(null);

  return {
    from,
    clash,
    /** The house refused: keep her version, the house's, and the record it sent back. */
    refused: (mine: D, latest: D, held: R) => setClash({ mine, latest, held }),
    /**
     * She chose. Hands back what the form should hold now, what its next save
     * starts from (the house's latest, either way), and the record the house
     * sent. Null if there was nothing to settle.
     */
    settle: (choice: Choice): { form: D; opened: D; held: R } | null => {
      if (!from || !clash) return null;
      const next = afterChoice(from, clash.mine, clash.latest, choice);
      setFrom(next.opened);
      setClash(null);
      return { ...next, held: clash.held };
    },
    /** The fields that clashed, in the form's own words, for the question. */
    words: (names: Partial<Record<keyof D & string, string>>): string[] =>
      from && clash ? clashingKeys(from, clash.mine, clash.latest).map((k) => names[k] ?? 'this') : [],
    /** Put the question away without choosing (Cancel). */
    clear: () => setClash(null),
  };
}
