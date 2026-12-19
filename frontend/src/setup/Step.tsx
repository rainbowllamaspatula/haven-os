/** One step of keyHelp.ts, with what it says on the page in **bold**, and [a link](https://…) where there's another page to open. */
const PARTS = /\*\*(.+?)\*\*|\[(.+?)\]\((https:\/\/[^)]+)\)/;

export function Step({ says }: { says: string }) {
  const found = PARTS.exec(says);
  if (!found) return <>{says}</>;
  const [whole, bold, link, to] = found;
  return (
    <>
      {says.slice(0, found.index)}
      {bold ? (
        <b>{bold}</b>
      ) : (
        <a href={to} target="_blank" rel="noreferrer">
          {link}
        </a>
      )}
      <Step says={says.slice(found.index + whole.length)} />
    </>
  );
}
