# Handoff: finish setting up the diez.gg posting engine (local session with Claude in Chrome)

You are continuing work from a cloud session. You run on Helio's PC (Windows, PowerShell) with Claude in Chrome connected, so you can use his browser sign-ins and run `wrangler login` directly.

Read these first, in this order:
1. `docs/posting-engine-brief.md`: the full brief (goal, posting rules, IDs, edge cases).
2. `posting-engine/SETUP.md`: the setup steps. Follow it; this file only adds context.

## 0. Get the right code

The engine is **not on `main`**. It is on the branch `claude/inspiring-bell-khkwgd` (it also has the brief and this file). In the repo folder:

```powershell
git fetch origin claude/inspiring-bell-khkwgd
git checkout claude/inspiring-bell-khkwgd
cd posting-engine
npm install
npm test
```

`npm test` should report 21 passing tests.

## 1. Where things stand

- Steps 1–3 of the brief's setup order are done and tested: the Worker in `posting-engine/` (cron every minute, D1 queue, R2 storage), dry-run mode, and the `/upload` page.
- A review against the brief found every rule and edge case covered. The tests use fake Drive and Meta servers only; nothing has run against real accounts or on Cloudflare yet.
- Helio has a Cloudflare account and is signed in to it in Chrome. Nothing has been created on Cloudflare yet (no bucket, database, Worker or token).
- `wrangler.jsonc` still has the placeholder `database_id` and an empty `WORKER_URL`.

## 2. What to do now

> **Changed 21 Dec 2026:** R2 was dropped, because it needs a card on file. Skip the R2 steps; `posting-engine/SETUP.md` is up to date. Risk 1 in section 4 (copying to R2) no longer applies: watch instead that Meta can download the video through the Worker.

Follow `posting-engine/SETUP.md` in order. Where a step is in the browser, use Claude in Chrome. Where it is a command, run it in PowerShell from `posting-engine`.

**Part 1, Cloudflare**
- Browser: dash.cloudflare.com → R2 → complete the free-plan checkout. A card may be asked for; **Helio enters any payment details himself**. Stop and hand over to him at that point.
- `npx wrangler login` (opens Chrome; Helio approves).
- `npx wrangler r2 bucket create diez-posting`
- `npx wrangler d1 create diez-posting` → put the printed `database_id` in `wrangler.jsonc` (decline Wrangler's offer to edit the config itself).
- `npm run migrate`, then `npm run deploy`. It starts in dry run.
- Put the printed `https://diez-posting-engine.<name>.workers.dev` address in `WORKER_URL` (no trailing slash), deploy again.
- `npx wrangler secret put UPLOAD_PASSWORD`: Helio types the password into that prompt himself.

**Part 2, Google Drive** (browser work in console.cloud.google.com; follow SETUP.md section 2 exactly, especially publishing status **In production** and the redirect URI built from `WORKER_URL`). Helio runs `wrangler secret put GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` and pastes the values himself, then presses **Connect Google Drive** on the page.

**Part 3, Meta** (business.facebook.com, the diez.gg portfolio; SETUP.md section 3). Guide the System User, asset assignment and token clicks. Also tick `pages_manage_engagement` and `pages_read_user_content` if offered (needed for the Facebook Reel thumbnail). Helio runs `wrangler secret put META_TOKEN` and pastes the token himself. Then **Check Meta connection** on the page should name the Diez Page and @diez.gg.

**Part 4, Go live**: a dry-run schedule first, then `DRY_RUN` to `"false"`, deploy, schedule **one** version, check it on Instagram (public, Reel, main grid, right cover) and the Facebook Page Reel one hour later. Only then the Vercel `POSTING_ENGINE_URL` variable and real batches.

After parts 1 and 4, commit the `wrangler.jsonc` changes (database ID, Worker URL, DRY_RUN) to `claude/inspiring-bell-khkwgd` and push. Neither value is secret.

## 3. Rules

- **Secrets:** never ask Helio to paste a token, password or client secret into the chat, never read them off a page, and never write them to a file or log. He types them into the `wrangler secret put` prompt himself.
- **Payments and logins:** Helio does these himself. Stop and tell him when one comes up.
- **Don't skip the one-video test** before real batches.

## 4. Known risks to watch on the first real run

1. **Free-plan CPU limit:** copying a 300–400 MB video from Drive into R2 runs in 32 MB slices and should stay inside Cloudflare's free CPU limit, but this is untested. Check the Log on the upload page and `npx wrangler tail` during the first copy.
2. **Facebook thumbnail** may not be set without the two extra permissions above; the Reel still posts and the queue says so.
3. **Post links:** all versions share one caption, so after an unclear answer from Meta a post's link in the queue could point to another version. The post itself is unaffected.

## 5. Leftover from the cloud session

A personal cloud environment named "diez-media-kit" (allows api.cloudflare.com) was created for an API-token route that was not used. No token was saved in it. Helio can delete it in his Claude environment settings.
