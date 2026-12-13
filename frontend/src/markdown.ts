// The house markdown setup — the chat's, shared with the Workshop's project
// write-ups so both read in one voice.
//
// Markdown is rendered on display only — the stored/sent text stays raw.
// react-markdown ignores raw HTML by default, so nothing gets injected.
// remark-breaks keeps single newlines as line breaks, matching how the
// composer is written in (Enter = new line).

import { createElement } from 'react';
import { followInApp, postBoxMailId } from './inAppLink';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';

export const MD_PLUGINS = [remarkGfm, remarkBreaks];
export const MD_COMPONENTS: Components = {
  // Links open outside the app, never navigating it away — except a link
  // into the mail room, which opens the email in place.
  a: ({ href, children }) =>
    postBoxMailId(href)
      ? createElement('a', { href, onClick: (e: { preventDefault: () => void }) => followInApp(e, href) }, children)
      : createElement('a', { href, target: '_blank', rel: 'noreferrer' }, children),
};
