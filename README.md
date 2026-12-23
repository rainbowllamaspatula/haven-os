# Haven OS

A self-hosted home for one person and their AI companion.

One Cloudflare Worker serves a private PWA — a house with rooms: a **Front
Room** where you and your companion talk (streaming, with long-term memory), a
**Workshop** of read-only Notion views you compose yourself, a **Hearth** that
drives your Home Assistant lights, scenes, vacuum and speakers, and a
**Gallery** where the companion can make real images of your world. Behind a
second lock sits the **Fuse Box** — the admin panel where every key, name,
memory, theme and mapping lives as editable config. Nothing personal is in this
code: who lives in the house, how it looks, and what it remembers are all data
in your own database.

You run it on your own accounts. Your keys, your bill, your canon.

## What you need

- A **GitHub** account (the deploy button clones this template into it).
- A **Cloudflare** account (free plan works) — runs the Worker and stores files.
  Storing files needs a card on the account. It's $0 a month for up to 10 GB.
- A **Supabase** account (free tier works) — the database. The house makes its
  own project there.
- A key for **something to think with**. Any one of these: **Anthropic** (what
  Haven was written for), **OpenRouter** (one key, hundreds of models), or
  another service that works like OpenAI's. You can change it later.
- Optional, each unlocking a room or ability, addable any time later from the
  admin panel: **Notion** (Workshop), **Home Assistant** URL + token (Hearth),
  **ElevenLabs** (voice notes), **getimg** (Gallery), **OpenRouter**
  (long-term-memory embeddings; the same key can do the thinking).

## Setting up

1. **Make up a session secret**: 30 characters or more. Keep a copy.
2. **Click Deploy to Cloudflare** (button below). It clones this repo into
   your GitHub, makes two storage buckets, asks you for that one secret, then
   builds and deploys. If it says **Upgrade now**, that's for the storage. Delete
   the example in the secret's box before you paste yours. If you land on **Select
   a repository** after connecting GitHub, press the button above again.
3. **Open your house.** When it's built, press **Domains** at the top, switch on
   **Production**, then press **Visit**. The house asks for the secret once, to know it's
   you. Press **Connect Supabase** and it builds its own database. Then you
   choose the password, pick your rooms, choose what your companion thinks
   with, add the keys your rooms need one at a time, and say who lives there. Everything is kept as you go, so you can stop and
   come back.
4. Everything else — the keys you skipped, smart-home rosters, Workshop blocks,
   reference images, a memory seed, the décor — is in **the Fuse Box** (drawer →
   The Fuse Box, desktop only), whenever you're ready. No deploys.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/rainbowllamaspatula/haven-os)

**New here? Follow the [install guide](https://haven-os-docs.pages.dev)** — every
step illustrated, about an hour, no terminal required.

## Honest requirements & limits

- **Single-user by design.** One password, one person, one companion. There is
  no multi-tenant anything.
- **The key it thinks with is load-bearing**; every other key degrades gracefully —
  a room without its key says exactly what it needs and where to set it.
- **Memory writes without the OpenRouter key are refused, not degraded** — the
  house never stores a memory it can't embed (retrieval integrity beats
  convenience).
- **Updates and new rooms** arrive as releases, and only when you press Update.
  Only rooms that actually exist in Haven ship — nothing sits in the drawer as
  an empty promise.
- **Internal identifiers:** a few database enums use the slugs `elle`/`jay`
  (user/companion roles) and `vosjay`/`chatjay` (image-door sources). They are
  stable internal identifiers from the source house — every visible surface
  resolves the names *you* configure. Code comments likewise carry the source
  house's build history.
- The admin panel (Fuse Box) is **desktop-only**, deliberately.

## Updates and rooms

**Updates.** The Fuse Box says when a newer Haven is ready and what's in it.
Press **Update** and the house does the rest: its database first, then it asks
Cloudflare to build it again from the new release. It carries on as it is until
the new version is ready. If a build doesn't finish, nothing changes and the page
says where to look. Nothing updates by itself.

The first time, it asks for your house's **build address**: a Deploy Hook you make
in Cloudflare, with the steps on the page. A house that has a Cloudflare token from
before 1.2.0 carries on with that.

**Rooms.** The Front Room is always there. The others are yours to pick, at setup
and any time after, on the Fuse Box's Rooms page. Adding one makes what it needs.
Removing one takes it out of the drawer and keeps everything in it.

### A house from before 1.0.0

It needs two things from you, once. After that it's all in the Fuse Box.

1. **The database.** In Supabase's SQL Editor, paste the whole of
   [`supabase/setup.sql`](supabase/setup.sql) and Run. Supabase warns that it
   changes things; that's expected. It adds what's missing and leaves every
   message, memory, picture and setting as it is.
2. **How it's built.** In your Worker's settings, under Builds, change the build
   command to the line below, then run the build again.

   ```
   curl -fsSL https://raw.githubusercontent.com/rainbowllamaspatula/haven-os/main/scripts/house.mjs -o house.mjs && node house.mjs
   ```

## Layout

- `backend/` — the Cloudflare Worker: API, auth gate, the companion's brain,
  every room's server half. `backend/AGENTS.md` lists the guardrails.
- `frontend/` — the Vite + React PWA the Worker serves.
- `shared/` — what both halves need to agree on: the rooms, and the house's
  timezone, locale and currency.
- `supabase/setup.sql` — the one-paste database setup: the house itself, and
  how it takes an update. `supabase/rooms` has a file for each room.
- `scripts/house.mjs` — how Cloudflare builds a house: from the newest release,
  with the house's own name and buckets.
- `npm run check` — every check there is, the same ones GitHub runs.

## Security posture

- One password gates the app; a second prompt of the same password gates the
  admin panel (15-minute sessions).
- The house's key can do one thing to the shape of its database: put in a room's
  file, through one locked function. Those files come from the release you chose.
- Your keys are kept encrypted in your own database, and the session secret that
  unlocks them is kept in Cloudflare, so neither is any use without the other.
  The panel can write a key or test it, and never shows one. A house from before
  1.2.0 also reads the ones it has in Cloudflare Secrets Store.
- The permission Supabase gives for building the database is handed back as soon
  as it's built.
- The database is service-role only — no anonymous Supabase access exists.
- R2 buckets are never public; media serves through session-gated routes.
