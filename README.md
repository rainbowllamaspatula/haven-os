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
- A **Cloudflare** account (free tier works) — runs the Worker, stores files,
  holds your keys.
- A **Supabase** project (free tier works) — the database.
- An **Anthropic API key** — the one key the house can't open without.
- Optional, each unlocking a room or ability, addable any time later from the
  admin panel: **Notion** (Workshop), **Home Assistant** URL + token (Hearth),
  **ElevenLabs** (voice notes), **getimg** (Gallery), **OpenRouter**
  (long-term-memory embeddings).

## Setting up

1. **Create the Supabase project**, then open its SQL Editor, paste the whole
   of [`supabase/setup.sql`](supabase/setup.sql), and Run once. That's the
   entire database step, now and later: the house looks after it from here.
2. **Click Deploy to Cloudflare** (button below). It clones this repo into
   your GitHub, provisions the two storage buckets and the secrets store, asks
   you for the three deploy-time values (see [`.env.example`](.env.example) —
   all copy-paste), builds, and deploys.
3. **Open your Worker's URL.** A fresh install boots to a short setup wizard:
   pick the app password, paste the Anthropic key, name the house and the two
   of you, paste your companion's prompt, choose your rooms. Then the front door
   works and your companion can talk.
4. Everything else — more keys, smart-home rosters, Workshop blocks, reference
   images, a memory seed, the décor — is a panel in **the Fuse Box** (drawer →
   The Fuse Box, desktop only), flipped whenever you're ready. No deploys.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/rainbowllamaspatula/haven-os)

**New here? Follow the [install guide](https://haven-os-docs.pages.dev)** — every
step illustrated, about an hour, no terminal required.

## Honest requirements & limits

- **Single-user by design.** One password, one person, one companion. There is
  no multi-tenant anything.
- **The Anthropic key is load-bearing**; every other key degrades gracefully —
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
- **The mood system's calibration prose currently uses she/her** for the user —
  a known v1 limitation.
- The admin panel (Fuse Box) is **desktop-only**, deliberately.

## Updates and rooms

**Updates.** The Fuse Box says when a newer Haven is ready and what's in it.
Press **Update** and the house does the rest: its database first, then it asks
Cloudflare to build it again from the new release. It carries on as it is until
the new version is ready. If a build doesn't finish, nothing changes and the page
says why. Nothing updates by itself.

**Rooms.** The Front Room is always there. The others are yours to pick, at setup
and any time after, on the Fuse Box's Rooms page. Adding one makes what it needs.
Removing one takes it out of the drawer and keeps everything in it.

### A house from before 1.0.0

It needs three things from you, once. After that it's all in the Fuse Box.

1. **The database.** In Supabase's SQL Editor, paste the whole of
   [`supabase/setup.sql`](supabase/setup.sql) and Run. Supabase warns that it
   changes things; that's expected. It adds what's missing and leaves every
   message, memory, picture and setting as it is.
2. **A Cloudflare token that can start a build.** Make a new one on
   [your own tokens page](https://dash.cloudflare.com/profile/api-tokens) (one
   from the account's token page can't do it), with **Account Settings: Read**,
   **Secrets Store: Edit** and **Workers Builds Configuration: Edit**. Put it in
   your Worker's settings as `CF_SECRETS_STORE_TOKEN`.
3. **How it's built.** In your Worker's settings, under Builds, change the build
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
  with the house's own name, buckets and key store.
- `npm run check` — every check there is, the same ones GitHub runs.

## Security posture

- One password gates the app; a second prompt of the same password gates the
  admin panel (15-minute sessions).
- The house's key can do one thing to the shape of its database: put in a room's
  file, through one locked function. Those files come from the release you chose.
- Outbound API keys live in Cloudflare Secrets Store: write-only from the
  panel, readable only by the Worker at runtime, rotatable without a deploy.
- The database is service-role only — no anonymous Supabase access exists.
- R2 buckets are never public; media serves through session-gated routes.
