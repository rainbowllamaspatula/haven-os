/** A block of code in the chat, with a Copy button that stays in view while you scroll through it. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { copyText } from './copyText';

export function CopyBlock({ children }: { children?: ReactNode }) {
  const block = useRef<HTMLPreElement>(null);
  const [said, setSaid] = useState<'copied' | 'failed' | null>(null);

  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(null), 2000);
    return () => window.clearTimeout(timer);
  }, [said]);

  const copy = async () => {
    const text = (block.current?.textContent ?? '').replace(/\n$/, '');
    setSaid((await copyText(text)) ? 'copied' : 'failed');
  };

  return (
    <div className="copyblock">
      <div className="copyblock__bar">
        <button type="button" className="copyblock__btn" onClick={() => void copy()}>
          <i className={`ti ${said === 'copied' ? 'ti-check' : 'ti-copy'}`} aria-hidden="true" />
          <span aria-live="polite">{said === 'copied' ? 'Copied' : said === 'failed' ? "Couldn't copy" : 'Copy'}</span>
        </button>
      </div>
      <pre ref={block}>{children}</pre>
    </div>
  );
}
