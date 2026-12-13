import { fileUrl, type ImageRow } from './rows';

/** One square of the grid: a picture, one still being made, or one that failed. */
export function Tile({ row, onOpen, onRetry, onDismiss }: { row: ImageRow; onOpen: () => void; onRetry: () => void; onDismiss: () => void }) {
  if (row.status === 'pending') {
    return (
      <div className="gal-tile gal-tile--skeleton" title={row.prompt_raw}>
        <i className="ti ti-photo" aria-hidden="true" />
      </div>
    );
  }
  if (row.status === 'error') {
    return (
      <div className="gal-tile gal-tile--error" title={row.error ?? 'failed'}>
        <i className="ti ti-photo-x" aria-hidden="true" />
        <div className="gal-tile__err">{row.error ?? 'failed'}</div>
        <div className="gal-tile__acts">
          <button onClick={onRetry} aria-label="Retry">
            <i className="ti ti-refresh" aria-hidden="true" />
          </button>
          <button onClick={onDismiss} aria-label="Dismiss">
            <i className="ti ti-x" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }
  const src = row.thumbnail_path ?? row.storage_path;
  return (
    <button className="gal-tile" data-gal-id={row.id} onClick={onOpen}>
      {src && <img src={fileUrl(src)} alt={(row.title ?? row.prompt_raw).slice(0, 80)} loading="lazy" />}
      {row.favourite && <i className="ti ti-heart gal-tile__fav" aria-hidden="true" />}
    </button>
  );
}
