# Haven OS — Agent Guardrails

Haven OS is a private, single-user AI companion app. One git repo, two halves:

- `frontend/` — Vite + React + TypeScript. The PWA.
- `backend/` — one Cloudflare Worker. Serves the built frontend as static assets **and** the API under `/api/*`. Single origin. (For Cloudflare Workers specifics, see `backend/AGENTS.md`.)

Read the task brief before starting. If a change would touch anything under "Do not touch" below and the brief didn't explicitly ask for it — stop and ask.

## Do not touch without being explicitly asked

- **The brain** — prompt assembly (`backend/src/prompt.ts`), the stored prompt core (config in the database, edited from the Fuse Box), memory, and the Anthropic API wiring.
- **Auth** — the password gate and session handling (`backend/src/auth.ts`). Respect it; do not modify it.

## Hard rules

- **Caching boundary (non-negotiable).** Any service worker / caching may precache the static app shell, but must **never** cache `/api/*` or any auth / `Set-Cookie` response — those stay network-only. A cached API or auth response is a bug, not a feature.
- **Single origin.** One Worker serves the built frontend *and* `/api/*`. Do not break that model or the static-asset serving.
- **Production-only enforcement.** Auth (and any service-worker registration) is production-only. The local sandbox must keep working, untouched.
- **`frontend/public/icons.svg` is the in-app UI icon sprite — do not overwrite it.** App/launcher icons are separate files (`icon-*.png`, `apple-touch-icon-*.png`, `favicon.*`).
- **Never commit secrets.** They live as Worker secrets / `.dev.vars` (gitignored).

## Rooms

Every room is written down once, in the manifest: the facts in `shared/rooms.ts`, its
code in `backend/src/rooms.ts`, its screen in `frontend/src/rooms.tsx` (a Workshop tool's
in `frontend/src/workshop.tsx`). The build fails if one has a room another doesn't. The
router, the companion's tools, the Fuse Box and the scheduled job all go through it, so a
new room is an entry there, not an edit in each of them.

The Dressing Room has no background remover here (`CUTTER` is null in
`frontend/src/this-house.ts`): the one its first house uses is AGPL-3.0, so
pictures are kept as taken. Its pictures live in a `wardrobe/` folder of the
Gallery's bucket (`wardrobePhotos` in `backend/src/this-house.ts`), so adding it
needs no new bucket.

A few more files are this house's own and nobody else's: `this-house.ts` (in both halves),
`backend/src/look.ts` with `frontend/src/look.css` and `fonts.ts` (the colours and fonts
before anyone has chosen a theme).

`backend/test/proof` holds snapshots of what the Worker answers, asks and offers. A change
to one is a question, not an update: it means the house behaves differently. If that was
the point, say so in the pull request, and name which snapshots it was meant to change. A
room moving in says so before it's built; any other snapshot that moves is a question for
the owner first.

## The database

Each room's part of the database is a file in `supabase/rooms`, safe to run again. The
house puts them in itself, through one function (`supabase/updates.sql`). **Raise the
version at the top of a file whenever you change it**, or no house will take the change.
`supabase/setup.sql`, the one paste, is the core and that function: after changing either,
run `npm run setup-file` in `supabase/test`.

An update only ever adds. It never drops or renames anything a house might have filled in,
and two tests prove it against houses that have been lived in: `upgrade.test.ts` (one made
on 26 September, before releases) and `release-upgrade.test.ts` (one made from v1.0.2, taking
today's files the way the Update button does). Both put in every room in `ORDER`
(`supabase/test/rooms.ts`), so a new room is in them as soon as its file is. They have to
pass: the database takes the new files while the old version is still running.

## Rooms an owner picks, and updates

- Every room but the Front Room can be added and removed (`backend/src/house-rooms.ts`).
  A new one needs a line in `shared/house-rooms.ts`, its file in `backend/src/house-files.ts`,
  and `open` in the manifest.
- **Merging reaches nobody. A release does.** A release is a tag, `v1.2.3`, the same as
  `version` in the root `package.json`, with its news at the top of `whats-new.json`.
  Write that for the person who lives in the house.
  A key it brings that no room needs goes in the release's `keys`, by name, with its words in
  `frontend/src/setup/keyHelp.ts`: it waits on the Keys page. A room's own keys come from the manifest.
- `scripts/house.mjs` is frozen in every house that's been made, so it only fetches the
  release and hands over. Anything that might change goes in `scripts/house/build.mjs`.

## Dates and money

The house's timezone, locale and currency are set in the Fuse Box (Identity) and worked out
in `shared/place.ts`. Ask it (`dayOf`, `stamp`, `houseFormat`, `houseMoney`…); never write a
timezone, an offset, a locale or a currency into the code. `npm run check` looks. In the
database, ask `house_timezone()`.

## Working style

- `npm run check` (repo root) runs every typecheck, every test suite and the linter. Green
  before a pull request. GitHub runs the same command on every pull request.
- Small, clearly-messaged commits.
- This repo is public: no names, places, keys or ids of anyone's, in the code, the tests or
  the commit messages.
- Do not guess at Cloudflare APIs or limits — retrieve current docs (see `backend/AGENTS.md`).
