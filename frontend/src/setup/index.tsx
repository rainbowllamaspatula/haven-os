/** The setup wizard, fetched only by a house that isn't set up yet: after that day nobody needs it again. */
import { Suspense, lazy } from 'react';

const Wizard = lazy(() => import('./SetupWizard').then((m) => ({ default: m.SetupWizard })));

export const SetupWizard = () => (
  <Suspense fallback={null}>
    <Wizard />
  </Suspense>
);
