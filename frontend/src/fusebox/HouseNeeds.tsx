/** The two things only the owner can do for their house, said as steps. Once each, and never again. */
import type { Needs } from './house';

const HAVEN = 'https://github.com/rainbowllamaspatula/haven-os';

export function HouseNeeds({ what }: { what: Needs }) {
  return (
    <div className="fusebox__needs" role="status">
      {what === 'paste' ? (
        <>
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
              In Supabase, open your project&apos;s <b>SQL Editor</b>, paste it in and press <b>Run</b>. It warns you that it
              changes things. That&apos;s expected, and nothing you&apos;ve made is lost.
            </li>
            <li>Come back here and try again.</li>
          </ol>
        </>
      ) : (
        <>
          <p>Your house&apos;s Cloudflare token isn&apos;t allowed to start a build. It needs a new one, once.</p>
          <ol>
            <li>
              Open{' '}
              <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noreferrer">
                your Cloudflare tokens
              </a>{' '}
              and press <b>Create token</b>, then <b>Custom token</b>. It has to be this page: one from the account&apos;s own
              token page can&apos;t do it.
            </li>
            <li>
              Give it three permissions, all under <b>Account</b>: <b>Account Settings, Read</b>; <b>Secrets Store, Edit</b>;{' '}
              <b>Workers Builds Configuration, Edit</b>. Create it and copy it.
            </li>
            <li>
              Open your house under <b>Workers &amp; Pages</b>, then <b>Settings</b>, then <b>Variables and secrets</b>. Put the
              new token in <code>CF_SECRETS_STORE_TOKEN</code> and save.
            </li>
            <li>Come back here and try again.</li>
          </ol>
        </>
      )}
    </div>
  );
}
