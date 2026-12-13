import { useEffect, useState } from 'react';

// "Unsaved changes", beside a Save button, with a two-tap Discard that puts
// the saved copy back. Shown only while the editor differs from what is saved.
export function UnsavedMark({ show, onDiscard }: { show: boolean; onDiscard: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4_000);
    return () => clearTimeout(t);
  }, [armed]);
  if (!show) return null;
  return (
    <span className="fusebox__unsaved" role="status">
      <i className="ti ti-pencil" aria-hidden="true" /> Unsaved changes
      <button
        className="fusebox__unsavedbtn"
        onClick={() => {
          if (!armed) return setArmed(true);
          setArmed(false);
          onDiscard();
        }}
      >
        {armed ? 'Sure? Discard' : 'Discard'}
      </button>
    </span>
  );
}
