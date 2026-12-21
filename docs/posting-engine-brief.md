# Build brief: diez.gg posting engine (Instagram + Facebook Reels scheduler)

You are continuing work started in a claude.ai chat. Read this whole brief before writing code. Build inside the diez.gg repo. Ask me (Helio) only when a step needs my login, a payment or a secret.

## 1. Goal

Post up to 50 Reels a day to the **@diez.gg Instagram** automatically, at times I choose, without my phone. One hour after each video's first Instagram post, post that video to the **Diez Facebook Page**. Everything runs online 24/7; my PC can be off.

## 2. My workflow (what the app must support)

1. I put all versions of a video (v1, v2, v3…) in a Google Drive folder, e.g. `My Drive/GTA6/trial reels/<VIDEO NAME>/`.
2. Claude (in claude.ai) makes a thumbnail and caption for the video and saves them into the same Drive folder:
   - thumbnail: `thumb.jpg` (1080x1920) — one per video, used for every version unless a `<version filename>.jpg` exists
   - caption: `caption.txt` (title + description + hashtags)
3. I open **diez.gg/upload**, pick the folder, tick which versions to post, set the first post time and the gap between posts, and press **Schedule**.
4. The engine posts each ticked version to Instagram at its time. One hour after the **first** version's Instagram post, it posts **v1 only** to the Facebook Page.
5. The page shows the queue (scheduled / posting / posted / failed) and lets me cancel or change a time.

## 3. Posting rules (must be exact)

**Instagram (every ticked version):**
- A **Reel**: `media_type=REELS`, `share_to_feed=true` → appears on main feed + profile grid, public to all followers.
- **Main feed by default.** Never a trial reel unless I tick "trial" on that version; then add `trial_params={"graduation_strategy":"MANUAL"}`.
- Caption from `caption.txt`. Cover from `thumb.jpg` via `cover_url`.

**Facebook (v1 only, once per video):**
- A **Page Reel** via the Reels Publishing API (`/{page-id}/video_reels`, start → upload → finish with `video_state=PUBLISHED`), **not** a normal video post. Public.
- Same caption. Set the custom thumbnail (check current docs for the Reels thumbnail endpoint).
- Only post if at least one Instagram post of that video succeeded. Never post the same video to the Page twice.

**Limits:**
- Instagram API: 50 published posts per rolling 24 h per account. Check `GET /{ig-user-id}/content_publishing_limit` before each publish; never exceed; warn in the UI when a schedule would go over.
- Facebook Reels API: ~30 per 24 h per Page.

## 4. IDs (already set up)

| Thing | Value |
|---|---|
| Meta app | "Diez Uploader", App ID `2203767090259876` (development mode — fine, own accounts only, no App Review) |
| Business portfolio | "diez.gg", ID `1064469921758502` (owns both accounts below) |
| Facebook Page | "Diez", ID `661815067009245` |
| Instagram account | @diez.gg, ID `17841469581599896` (verify it is the IG user ID the Graph API returns via `/{page-id}?fields=instagram_business_account`) |

App permissions already added (both use cases): `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`, `public_profile`.

## 5. Architecture (decided)

> **Changed 21 Dec 2026:** no R2, because it needs a card on file. The Worker streams each file from Drive to Meta through a private link instead. Ignore the R2 parts below.

- **Vercel Hobby can't do it:** its cron runs only once per day. Keep the diez.gg site on Vercel.
- **Engine on Cloudflare (free plan):**
  - **Worker** with a **Cron Trigger every minute** → checks the queue, posts what's due.
  - **D1** for the queue (batches, posts, statuses, attempts, IG media IDs, errors).
  - **R2** to hold each video + thumbnail until posted (Meta fetches from a public or presigned URL). Delete from R2 once the Instagram and Facebook posts for it are done (keeps it in the free 10 GB).
- **diez.gg/upload page:** served by the Worker. If diez.gg's DNS isn't on Cloudflare, add a Vercel rewrite from `/upload` to the Worker URL. Protect it (Cloudflare Access free tier, or a password stored as a Worker secret). It's only for me.
- **Google Drive:** Drive API with OAuth (`drive.readonly`), refresh token stored as a Worker secret. The Worker streams the chosen files from Drive into R2 (don't buffer whole files in memory; videos are 150–400 MB; the free plan's 100 MB request-body limit applies to requests coming in, so pull from Drive server-side, not through a browser upload).
- **Timezone:** I enter times in UK time (Europe/London). Store UTC; convert with the proper zone so the clock change can't shift posts.

## 6. Meta flow details

Instagram, per post:
1. `POST /{ig-user-id}/media` with `media_type=REELS`, `video_url` (R2 presigned/public URL, valid ≥ 2 h), `caption`, `share_to_feed=true`, `cover_url`, optional `trial_params`. For big files, consider resumable upload (`upload_type=resumable` + `rupload.facebook.com` with a `file_url` header).
2. Poll `GET /{container-id}?fields=status_code,status` until `FINISHED` (handle `IN_PROGRESS`, `ERROR`, `EXPIRED`; containers expire after 24 h). Do this ahead of the slot: create the container ~15–30 min early so publishing is on time.
3. At the slot: `POST /{ig-user-id}/media_publish?creation_id=…`. Save the media ID and permalink.

Facebook, per video: Reels Publishing API start → upload (hosted file URL) → finish with `video_state=PUBLISHED` and `description`. Confirm with a status check.

Use the latest Graph API version and **check every endpoint against Meta's current docs before coding**; don't rely on memory.

## 7. Edge cases to handle

- Container not ready by the slot → keep polling a few more minutes, then mark late/failed and tell me; never publish a non-FINISHED container.
- Video Meta won't accept (length, format, size, aspect ratio) → validate when queuing (ffprobe-style checks on metadata or Meta's error) so I find out at schedule time, not at midnight.
- Rate limit reached → don't post; reschedule to the next free slot only if I allowed auto-shift, otherwise mark "blocked by limit".
- Duplicate protection: each post has a unique key; a retry must check whether the previous attempt actually published before trying again. Retry a failed step once; then fail and show the error.
- Token expired/revoked → stop the queue, show a clear banner.
- Missing thumbnail or caption → block scheduling for that video and say which file is missing.
- Cron overlap → lock so two runs never post the same item.
- R2 cleanup only after both platforms are done (or failed permanently).

## 8. Secrets (I add these myself — never ask me to paste them into chat, never log them)

- `META_TOKEN`: a **System User** token from the diez.gg portfolio (Business settings → Users → System users). It should never expire. The System User needs assets assigned: the Diez Page and @diez.gg (full control) and the Diez Uploader app. Generate the token with the permissions in section 4. I'll run `npx wrangler secret put META_TOKEN` and paste it there. Guide me through the clicks; don't generate or read the token yourself.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`: from a Google Cloud project with the Drive API enabled. Walk me through creating it, and build a one-time "Connect Google Drive" route that stores the refresh token.
- `UPLOAD_PASSWORD` (if not using Cloudflare Access).

## 9. Setup order

1. Scaffold the Worker (Wrangler, TypeScript) in a `posting-engine/` folder of the diez.gg repo, with D1 schema and R2 binding. Free plan only.
2. Build the engine with a **dry-run mode** (logs what it would post, calls nothing).
3. Build the /upload page.
4. Me: create a Cloudflare account (free) and log in with `npx wrangler login`. I'm doing Cloudflare last, so build and test everything locally first (`wrangler dev`).
5. Me: System User + token → `wrangler secret put META_TOKEN`.
6. Me: Google Cloud project → Drive secrets.
7. Deploy. Test: one real Reel to Instagram at a set time, check it's public, a Reel, on the main grid, with the cover. Then one Facebook Reel 1 h later. Only then real batches.

## 10. Not in scope for now

TikTok, YouTube, X. Make the platform layer easy to extend later.
