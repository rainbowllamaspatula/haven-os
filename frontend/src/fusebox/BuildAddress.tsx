/**
 * The first update asks for one thing: the house's build address, a Deploy Hook
 * the owner makes in Cloudflare. Pasted once, kept scrambled, never shown again
 * (backend house-updates.ts). Cloudflare's words, checked in December 2026.
 */
import { useState } from 'react';

type Props = {
  busy: boolean;
  /** Keeps the address, and starts the update with it. */
  onGive: (address: string) => void;
};

export function BuildAddress({ busy, onGive }: Props) {
  const [address, setAddress] = useState('');
  return (
    <div className="fusebox__needs" role="status">
      <p>
        <b>One thing first, and only this once.</b> Your house needs its build address. It&apos;s a private web address that
        tells Cloudflare to build your house again. It can&apos;t do anything else.
      </p>
      <ol>
        <li>
          Open{' '}
          <a href="https://dash.cloudflare.com/?to=/:account/workers-and-pages" target="_blank" rel="noreferrer">
            Workers &amp; Pages in Cloudflare
          </a>
          , and choose your house.
        </li>
        <li>
          Open <b>Settings</b>, then <b>Builds</b>, and find <b>Deploy Hooks</b>.
        </li>
        <li>
          Name it <b>Haven updates</b>, choose the branch <b>main</b>, and press <b>Create</b>.
        </li>
        <li>Copy the address it gives you, and paste it here.</li>
      </ol>
      <form
        className="fusebox__keyedit"
        onSubmit={(e) => {
          e.preventDefault();
          onGive(address);
        }}
      >
        <input
          type="password"
          className="fusebox__keyinput"
          aria-label="Build address"
          placeholder="https://api.cloudflare.com/…"
          autoComplete="off"
          spellCheck={false}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
        <button type="submit" className="fusebox__keybtn fusebox__keybtn--primary" disabled={busy || !address.trim()}>
          {busy ? 'Starting…' : 'Save and update'}
        </button>
      </form>
      <p className="fusebox__small">Keep it to yourself. Your house keeps it scrambled, and won&apos;t ask for it again.</p>
    </div>
  );
}
