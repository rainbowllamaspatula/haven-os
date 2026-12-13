/**
 * What a photo in the chat may be. The route that takes one in and the message that sends it
 * both hold to these.
 */

// ── Inbound photos — the canon constants (Inbound Images brief) ─────────────
// Message-scoped photos live in the GALLERY bucket under chat/ (R2 doctrine:
// binary → R2, referenced from messages.metadata — but NOT Gallery objects;
// Spec §7 keeps the Gallery the only room where images are first-class).
export const CHAT_PHOTO_PREFIX = "chat/";
// Keys are minted server-side (crypto.randomUUID + a whitelisted extension);
// the same shape is enforced on the way back in — never trust a client key.
export const CHAT_PHOTO_KEY_RX =
	/^chat\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpg|png)$/;
// The downscale step guarantees these; the server still enforces them.
export const CHAT_PHOTO_TYPES: Record<string, string> = {
	"image/webp": "webp",
	"image/jpeg": "jpg",
	"image/png": "png",
};
export const CHAT_PHOTO_MAX_PER_MESSAGE = 4;
// Post-encode ceiling per photo — reject louder, never silently.
export const CHAT_PHOTO_MAX_BYTES = 4 * 1024 * 1024;

export const photoMediaType = (key: string): string =>
	key.endsWith(".webp") ? "image/webp" : key.endsWith(".png") ? "image/png" : "image/jpeg";
