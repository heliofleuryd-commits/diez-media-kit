# Instagram Reels uploader — build plan

Goal: upload a video at `admin.diez.gg/upload` (behind the existing admin login) and have it posted as an Instagram Reel through the official Instagram API. No third-party scheduler. No Claude API tokens used at runtime.

`diez.gg/upload` just redirects to `admin.diez.gg/upload`. Do NOT make the upload page public: anyone could post to the account.

## How it works

1. Browser uploads the video directly to Vercel Blob (client upload; server functions cap bodies at 4.5 MB).
2. Server calls Instagram: `POST /{ig-user-id}/media` with `media_type=REELS`, `video_url=<blob url>`, `caption`, optional `cover_url`, `share_to_feed`.
3. Poll `GET /{container-id}?fields=status_code` until `FINISHED` (errors: `ERROR`, `EXPIRED`).
4. `POST /{ig-user-id}/media_publish` with `creation_id`.
5. Fetch the permalink, show it, delete the Blob file.

## Instagram limits to enforce in the UI

- File size: **max 300 MB** (treat borderline 286–300 MB files as over; confirm when testing)
- Length: 3 s – 15 min. Frame rate 23–60 fps. 9:16 ideal. H.264 + AAC, MP4/MOV.
- ~100 API-published posts per 24 h.
- Not possible via API: Instagram's music library, filters, stickers.

Helio's current exports are 1080x1920, 59.94 fps, ~21 Mbps, so anything over ~1:50 exceeds 300 MB. For long videos, export at 12–15 Mbps or 30 fps. (Later option: auto-compress with ffmpeg in GitHub Actions.)

## Project facts

- Next.js 14 app on Vercel. Admin host is `admin.diez.gg`; `middleware.ts` rewrites it to `/admin/*` and checks an `admin_token` JWT cookie (jose).
- **`middleware.ts` lets every `/api/*` request through with no auth check.** Every new route under `app/api/admin/ig/` must verify the `admin_token` cookie itself.
- Existing cron: `vercel.json` runs `/api/cron` daily. Protected by `CRON_SECRET`.
- `@vercel/kv` already installed. Need to add `@vercel/blob`.

## Env vars (Vercel + `.env.local`, also add names to `.env.example`)

- `IG_ACCESS_TOKEN` — Instagram user access token (60-day, refreshable)
- `IG_USER_ID` — Instagram account ID
- `BLOB_READ_WRITE_TOKEN` — from the Vercel Blob store

## Steps

### Step 0 — Meta setup (Helio, ~20 min)
1. Instagram account must be Creator or Business.
2. developers.facebook.com → create app (type Business) → add Instagram product → "API setup with Instagram login".
3. Add the Instagram account as Instagram Tester; accept invite in the Instagram app (Settings → Website permissions → Apps and websites → Tester invites).
4. Generate token with `instagram_business_basic` and `instagram_business_content_publish`. Note the user ID.
5. Vercel → Storage → create Blob store.
6. Add the three env vars above to Vercel and `.env.local`.

### Step 1 — Test post (small)
`scripts/ig-test-post.mjs`: publish one short throwaway Reel from a public video URL to prove token + permissions. It really posts; delete it afterwards.

### Step 2 — Backend
- `lib/instagram.ts`: createReelContainer, getContainerStatus, publishContainer, getPermalink, refreshToken.
- `lib/admin-auth.ts` (or reuse existing): verify `admin_token` JWT from the request cookie.
- Routes in `app/api/admin/ig/`: `upload` (Blob client-upload token handler), `create`, `status`, `publish` (publishes, fetches permalink, deletes Blob).
- All routes: 401 without a valid admin cookie. Validate input with zod.

### Step 3 — Upload page
`app/admin/upload/page.tsx`, mobile-first: file picker (reject > 300 MB with a clear message), caption, cover frame offset, "also show in feed" toggle, upload progress, processing status, link to posted Reel. Match the existing admin styling.

### Step 4 — Token renewal
Add to `/api/cron`: call `GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=...` and store the new token (KV, since env vars can't be rewritten at runtime; `lib/instagram.ts` reads KV first, env second).

### Step 5 — Go live
Redirect `diez.gg/upload` → `admin.diez.gg/upload` (next.config redirects), deploy, post one real Reel from a phone.

### Later
Scheduled posts (KV queue + cron; Vercel Hobby cron is once/day), auto-compression for > 300 MB, TikTok and YouTube Shorts.

## Working notes for Claude sessions

- Use Sonnet 5.5, medium effort. Opus only for a problem Sonnet fails twice.
- One fresh session per step; start with "read docs/ig-upload-plan.md and do Step N".
- Test with one video, never scan the whole Drive folder.
- Commits: do not sign as Helio/gmail; follow the repo's existing commit identity rules.
