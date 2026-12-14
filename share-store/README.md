# SkillQ share store

Lets share links be `https://skillq.net/s/<id>` instead of carrying the whole
snapshot in the URL. It keeps the same text a full link would carry, under a
random 8-character ID, for 30 days. The site still checks every snapshot
exactly as it does for a full link.

- Only a signed-in pilot can save a snapshot, and only for their own
  character (their EVE login token is checked against EVE, never stored).
- If the store is not configured or cannot be reached, SkillQ quietly falls
  back to the full link, so nothing breaks.

## Deploy on Deno Deploy (free tier, recommended)

1. Sign in at [console.deno.com](https://console.deno.com) with GitHub and
   create an organization.
2. **+ New App**, pick this repository, and set the entrypoint to
   `share-store/src/deno.js` (no install or build command).
3. **Databases → Provision Database → Deno KV**, then **Assign** it to the app
   and wait for "Connected".
4. Optional: set the `ALLOWED_ORIGINS` environment variable
   (default `https://skillq.net`; comma-separated, e.g. add
   `http://localhost:22222` for local testing).
5. Copy the app's production URL into `SHARE_STORE_URL` near the top of
   `js/app.js` and deploy the site.

## Or deploy on Cloudflare Workers

1. `npx wrangler kv namespace create SHARES` and put the printed id in
   `wrangler.toml`.
2. `npx wrangler deploy` from this folder.
3. Copy the `*.workers.dev` URL into `SHARE_STORE_URL` in `js/app.js`.

## API

- `POST /v1/shares` with `Authorization: Bearer <EVE SSO access token>` and
  `{ "characterId": "...", "payload": "..." }` returns `{ "id": "AbCd2345" }`.
- `GET /v1/shares/<id>` returns `{ "payload": "..." }`, or 404 once expired.

Tests: `node --test tests/share-store.test.mjs` from the repository root.
