/** A box with its name above it. A placeholder goes the moment the box is filled, and then nobody can tell what it's for. */
import type { ReactNode } from 'react';

export const Labelled = ({ as, children }: { as: string; children: ReactNode }) => (
  <label className="fusebox__field">
    <span>{as}</span>
    {children}
  </label>
);
