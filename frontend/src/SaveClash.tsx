/**
 * "This changed while you had it open" — the question (audit 3.14, Wave 3,
 * 6 Dec 2026; Elle's ruling: offer both, never pick for her). The rule
 * behind it is in changedFields.ts.
 *
 * Shown in an edit form when a save was refused because a field she changed
 * was also changed underneath her (Jay added to the write-up, say). Nothing
 * has been saved at that point and her version is still in the form.
 */
import { listWords } from './changedFields';

const capital = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function SaveClash({
  what,
  busy,
  onMine,
  onLatest,
}: {
  /** The fields that clashed, in plain words: "the write-up", "the status". */
  what: string[];
  busy: boolean;
  onMine: () => void;
  onLatest: () => void;
}) {
  const named = what.length > 0 ? capital(listWords(what)) : 'This';
  return (
    <div className="save-clash" role="alertdialog" aria-label="Changed while you had it open">
      <p className="save-clash__what">{named} changed while you had it open.</p>
      <p className="save-clash__sub">Nothing has been saved yet, and yours is still here.</p>
      <div className="save-clash__btns">
        <button type="button" className="save-clash__btn" onClick={onLatest} disabled={busy}>
          Use the latest
        </button>
        <button type="button" className="save-clash__btn save-clash__btn--mine" onClick={onMine} disabled={busy}>
          Keep mine
        </button>
      </div>
    </div>
  );
}
