/** The one thing only the owner can do for an older house's database, said as steps. Once, and never again. */
const HAVEN = 'https://github.com/rainbowllamaspatula/haven-os';

export function HouseNeeds() {
  return (
    <div className="fusebox__needs" role="status">
      <p>Your house needs one last paste in Supabase first. After that it looks after its own database.</p>
      <ol>
        <li>
          Open{' '}
          <a href={`${HAVEN}/blob/main/supabase/setup.sql`} target="_blank" rel="noreferrer">
            the setup file
          </a>{' '}
          and press <b>Copy raw file</b>.
        </li>
        <li>
          In Supabase, open your project&apos;s <b>SQL Editor</b>, paste it in and press <b>Run</b>. It warns you that it changes
          things. That&apos;s expected, and nothing you&apos;ve made is lost.
        </li>
        <li>Come back here and try again.</li>
      </ol>
    </div>
  );
}
