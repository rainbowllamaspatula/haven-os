// The Dressing Room's bottom sheet (the Kitchen's pattern, its own lane):
// a scrim, a dialog, and the phone's back button closes it.
//
// A form that passes `dirty` gets the small guard (Wave 2): the scrim, the X
// and Back all ask before closing over unsaved changes. A form's own Cancel
// and its Save still call onClose directly — those are her saying so.

import type { ReactNode } from 'react';
import { useSheet } from '../useSheet';

export function Sheet({
  title,
  onClose,
  children,
  wide,
  dirty = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  dirty?: boolean;
}) {
  // The dim layer, the X, Back and Escape, and keeping Tab inside: useSheet.
  const guard = useSheet(onClose, { dirty, rank: 40 });
  return (
    <div className="dr__scrim" {...guard.scrim}>
      <div className={`dr__sheet ${wide ? 'dr__sheet--wide' : ''}`} aria-label={title} {...guard.panel}>
        <div className="dr__sheet-head">
          <h2 className="dr__sheet-title">{title}</h2>
          <button className="dr__iconbtn" aria-label="Close" onClick={guard.requestClose}>
            <i className="ti ti-x" aria-hidden="true" />
          </button>
        </div>
        {guard.asking && (
          <div className="dr__closeask" role="alertdialog" aria-label="Unsaved changes">
            <span>This isn’t saved yet.</span>
            <button className="dr__btn2" onClick={onClose}>
              Close without saving
            </button>
            <button className="dr__btn" onClick={guard.keepEditing}>
              Keep editing
            </button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
