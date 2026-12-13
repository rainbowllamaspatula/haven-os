// The most one brain call may write: his words, any thinking, AND the content
// of a tool call — a journal entry or an Attic page is written inside one.
// It was 2,048, which a long entry overran: the call was cut off mid-way,
// nothing was written, and nothing said so (audit 3.5, 10 Nov 2026). This is a
// ceiling, not a target — he stops when he's done — and it sits inside the
// output limit of every model the Fuse Box picker can offer. Rate limits count
// tokens actually written, never this number.
//
// It lives in its own file, not in index.ts, for one reason: index.ts is the
// Worker's entry module, and the local runtime refuses to start if that module
// exports anything that isn't a function or a handler. Exporting this number
// from there (10 Nov) stopped the local sandbox starting at all, while
// production deploys carried on. The value has not changed.
export const BRAIN_MAX_OUTPUT_TOKENS = 16_000;
