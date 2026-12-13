// Links into the mail room (a task's "Open the email", Dec 2026) stay in the
// app window: /?room=post_box&mail=<id> switches room and opens the email
// in place, instead of a new window or a full reload.

export const OPEN_MAIL_EVENT = 'vale:open-mail';

/** The email id an in-app mail link points at, or null for any other link. */
export function postBoxMailId(href: string | null | undefined): string | null {
  if (!href || !href.startsWith('/?')) return null;
  const params = new URLSearchParams(href.slice(2));
  const id = params.get('mail');
  if (params.get('room') !== 'post_box' || !id || !/^[A-Za-z0-9_-]{1,255}$/.test(id)) return null;
  return id;
}

/** Click handler: a mail link opens in place; anything else is left alone. */
export function followInApp(e: { preventDefault: () => void }, href: string | null | undefined): void {
  const id = postBoxMailId(href);
  if (!id) return;
  e.preventDefault();
  window.dispatchEvent(new CustomEvent(OPEN_MAIL_EVENT, { detail: { id } }));
}
