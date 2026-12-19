# Haven's connect service

When someone presses **Connect Supabase** in a new house, Supabase asks them for permission and sends the answer to one fixed address. A house can have any address, so this small service stands at the fixed one and passes the answer on. It runs at `haven-connect.pages.dev`. Houses don't copy it: everybody uses this one.

What it does, and all it does (`site/_worker.js`):

1. Shows the address of the house that's asking, and waits for a yes.
2. Sends the person to Supabase to give permission.
3. Passes Supabase's answer, a one-time code, to that house and no other.
4. Swaps the code for the permission when the house asks, because that needs Haven's own secret.
5. Gives the permission back to Supabase when the house says it has finished.

It has no storage and writes no logs. For a moment in step 4 the permission passes through it, and that permission can make and change projects in the person's Supabase organisation. That's why a house hands it back as soon as its database is ready.

Why a code can't be used by somebody else:

- The house makes a puzzle for each try and keeps the answer. The code is worth nothing without it.
- The yes in step 1 and the answer in step 3 have to come from the same browser, within fifteen minutes.
- The house's address is signed here in step 2, so it can't be changed on the way.

If it's ever down, a house can still be set up with a Supabase access token. The wizard has a link for that.

## Putting it up

It needs two secrets from the Supabase OAuth app (**Organization settings**, **OAuth Apps**): `CLIENT_ID` and `CLIENT_SECRET`. The app's callback address is `https://haven-connect.pages.dev/back`, and its permissions are Organizations read, Projects read and write, Database write, Secrets read.

```
cd connect
npx wrangler pages project create haven-connect --production-branch main
npx wrangler pages secret put CLIENT_ID
npx wrangler pages secret put CLIENT_SECRET
npx wrangler pages deploy --branch main
```

`node --test` runs its tests.
