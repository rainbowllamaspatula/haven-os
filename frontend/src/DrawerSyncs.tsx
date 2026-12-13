import { syncLine, type SyncHealth } from './syncLine.ts';

/** The foot of the drawer. `now` is when `health` was read, so "last ok 3m ago" is true of what it describes. */
export function DrawerSyncs({ health, now }: { health: SyncHealth[]; now: number }) {
  const { bad, lines } = syncLine(health, now);
  return (
    <div className={`drawer__sync ${bad ? 'drawer__sync--bad' : ''}`}>
      <span className={`drawer__syncdot ${bad ? '' : 'drawer__syncdot--ok'}`} />
      <div>
        {lines.map((line) => (
          <div key={line}>{line}</div>
        ))}
      </div>
    </div>
  );
}
