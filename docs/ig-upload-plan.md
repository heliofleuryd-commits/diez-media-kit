# Instagram Reels uploader — build plan

Goal: drag and drop a batch of videos (typically 10 versions of one Reel) on `admin.diez.gg/upload`, give each a caption built from one description plus a saved tag preset, and have them post to Instagram at scheduled times (e.g. first at 20:00 UK, then every 2 min). Posting uses the official Instagram API. No third-party scheduler.

**No Claude API tokens, ever.** The website itself has no AI. Anything that needs AI (caption rewrites, "schedule this batch" in plain English) happens in the Claude app on Helio's normal subscription, through a custom connector (MCP server) hosted on diez.gg.

`diez.gg/upload` redirects to `/admin/upload` (login required). `admin.diez.gg` is NOT a configured domain in Vercel (checked 13 Dec 2026), so the live URL is `www.diez.gg/admin/upload`. Never make the upload page or connector public: anyone could post to the account.

## Build status (13 Dec 2026)

Code for Steps 2–6 is written, typechecks and builds. Tested with fakes (no real Instagram/QStash/KV calls): OAuth + MCP protocol (24 checks), batch/schedule/publish flow (28 checks), UK-time/DST maths. **Not yet tested against the real Instagram API** — that needs Step 0.

Remaining:
1. **Step 0** (Helio): Meta app, token, Blob store, QStash keys → Vercel env + `.env.local`.
2. **Step 1**: `scripts/ig-test-post.mjs` — one throwaway real post + one trial Reel, to confirm `trial_params` works. If trial isn't supported, switch default `restMode` to `feed` in `lib/scheduler.ts` and the page.
3. Deploy, then add `https://diez.gg/api/mcp` as a custom connector in Claude (Settings → Connectors); approve with the admin password.
4. Look at `/admin/upload` in a browser once logged in (only the code path was checked, not the visuals).
5. Set `PUBLIC_BASE_URL=https://diez.gg` on Vercel so QStash calls back to the public host.

Also fixed: `middleware.ts` rewrote `/api/*` on `admin.diez.gg` to a non-existent `/admin/api/*`; API paths now pass through.

Where things live: `lib/instagram.ts` (API), `lib/batches.ts` (KV models), `lib/scheduler.ts` (QStash + publish steps), `lib/mcpAuth.ts` + `lib/mcpTools.ts` + `app/api/mcp/**` + `app/.well-known/**` (connector), `app/admin/(dashboard)/upload/page.tsx` (UI), `app/api/admin/ig/**` (admin API), `app/api/ig/publish-item` + `publish-failed` (QStash callbacks).

## How it works

### Upload
1. Browser uploads each video directly to Vercel Blob (client upload; server functions cap bodies at 4.5 MB). Reject files > 300 MB before upload.
2. Right after upload, the server creates the Instagram container (`POST /{ig-user-id}/media`, `media_type=REELS`, `video_url`, `caption`, `share_to_feed`, trial params if trial) so Instagram processes it ahead of time. Containers expire after 24 h, so if a post is scheduled further out, create the container ~1 h before its time instead.
3. Batch + items are stored in KV: `batch:{id}` → { name, tagPresetId, startAt, gapMinutes, items: [{ blobUrl, caption, mode: "feed" | "trial", containerId, status, scheduledAt, permalink }] }.

### Captions
- Caption = per-video description (1–2 lines) + blank line + tag preset text.
- Tag presets stored in KV (`tagpresets`), e.g. "GTA", "Call of Duty". Create / edit / delete on the page.
- Helio writes the v1 description. Variations for v2–v10 (same idea, different hook) come from Claude in chat via the connector, or Helio types them. They show on the page and stay editable until posted.

### Scheduling
- Vercel Hobby cron is once a day and GitHub Actions schedules run late, so use **Upstash QStash** (free tier ~500 msgs/day): one delayed message per item, delivered to `/api/admin/ig/publish-item` at `scheduledAt`. Verify the QStash signature on that route.
- At the scheduled time: check container `status_code` is `FINISHED` (retry for a few minutes if still `IN_PROGRESS`), `POST /{ig-user-id}/media_publish`, save permalink, delete the Blob file.
- Times are entered and shown in Europe/London; stored as UTC.
- Default pattern: v1 = main feed, v2+ = trial Reels (avoids 10 near-identical posts on the main grid). Confirm trial Reels work via API in Step 1 (`trial_params` with `graduation_strategy`); if not supported, fall back to v1 only + manual.

### Chat (Claude app, subscription billing)
- MCP server at `diez.gg/api/mcp` (Streamable HTTP), added in claude.ai → Settings → Connectors → custom connector. Works in Claude desktop and mobile.
- Auth: OAuth for a single user (Helio) so only he can use it. No unauthenticated or secret-in-URL access.
- Tools:
  - `list_batches` / `get_batch` — see uploaded batches and their captions/status
  - `list_tag_presets` / `save_tag_preset`
  - `set_captions(batchId, captions[])` — Claude writes the variations in chat and saves them
  - `schedule_batch(batchId, startAt, gapMinutes, modes)` — e.g. "first at 8 PM UK, 2 min apart, trial for all but v1"
  - `cancel_item` / `cancel_batch`
- Claude must show the captions and schedule and get Helio's OK in chat before calling `schedule_batch`.

## Instagram limits to enforce

- File size **max 300 MB** (treat 286–300 MB as over until confirmed). Length 3 s – 15 min, 23–60 fps, 9:16, H.264 + AAC, MP4/MOV.
- ~100 API posts per 24 h.
- Not possible via API: Instagram music library, filters, stickers.

Helio's exports: 1080x1920, 59.94 fps, ~21 Mbps, so anything over ~1:50 exceeds 300 MB. Long videos: export at 12–15 Mbps or 30 fps. (Later option: auto-compress with ffmpeg in GitHub Actions.)

## Project facts

- Next.js 14 on Vercel. Admin host `admin.diez.gg`; `middleware.ts` rewrites to `/admin/*` and checks the `admin_token` JWT cookie (jose).
- **`middleware.ts` lets every `/api/*` request through with no auth.** Every new admin route must verify the `admin_token` cookie itself; QStash and MCP routes verify their own auth.
- Existing daily cron: `/api/cron` in `vercel.json`, protected by `CRON_SECRET`.
- `@vercel/kv` and `zod` installed. Add `@vercel/blob`, `@upstash/qstash`, and an MCP server SDK.
- Commits: use `Diez <hello@diez.gg>` (repo identity), never Helio's personal name/email.

## Env vars (Vercel + `.env.local`; add names to `.env.example`)

- `IG_ACCESS_TOKEN`, `IG_USER_ID`
- `BLOB_READ_WRITE_TOKEN`
- `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY`
- MCP OAuth secrets (decided in Step 6)

## Steps

### Step 0 — Accounts (Helio, ~30 min)
1. Instagram account is Creator or Business.
2. developers.facebook.com → app (Business) → Instagram product → "API setup with Instagram login".
3. Add the Instagram account as Instagram Tester; accept in the Instagram app (Settings → Website permissions → Apps and websites → Tester invites).
4. Generate token with `instagram_business_basic` + `instagram_business_content_publish`. Note user ID.
5. Vercel → Storage → create Blob store.
6. Create a free Upstash account → QStash → copy token + signing keys.
7. Put all env vars in Vercel and `.env.local`. Don't paste secrets into chat.

### Step 1 — Test post (small)
`scripts/ig-test-post.mjs`: publish one throwaway Reel from a public URL, then one as a trial Reel. Proves token, permissions, trial support. Really posts; ask Helio before running; delete afterwards.

### Step 2 — Core backend
- `lib/admin-auth.ts`: verify `admin_token` from request.
- `lib/instagram.ts`: createContainer (feed/trial), getStatus, publish, getPermalink, refreshToken. Token read from KV first, env second.
- `lib/batches.ts`: KV models for batches, items, tag presets.
- Routes under `app/api/admin/ig/`: `upload` (Blob client-upload handler), `batches` (CRUD), `tag-presets` (CRUD), `containers` (create for an item).

### Step 3 — Upload page
`app/admin/upload/page.tsx`, mobile-first, matches admin styling:
- Drag and drop many files; per-file size check and progress.
- Tag preset picker + editor.
- One row per video: preview, caption box, feed/trial toggle, status.
- Batch controls: start time (UK), gap in minutes, "v1 feed, rest trial" shortcut, Schedule / Cancel.
- Works fully without the chat.

### Step 4 — Scheduler
- Scheduling an item enqueues a QStash message for `scheduledAt` → `app/api/admin/ig/publish-item` (signature-verified).
- Handles container not ready (retry), expired container (recreate), failures (status + error on the page).
- Cancel deletes the QStash message.

### Step 5 — Token renewal + go-live
- `/api/cron`: refresh the IG token (`GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=...`), store in KV.
- Redirect `diez.gg/upload` → `admin.diez.gg/upload`. Deploy. Run one real batch of 2–3 videos from a phone.

### Step 6 — Chat connector
- MCP server at `app/api/mcp/route.ts` with the tools above, single-user OAuth.
- Helio adds it as a custom connector in claude.ai.
- Test from the Claude mobile app: "write captions for batch X from this v1 description, then schedule first at 8 PM, 2 min apart, trial for all but v1."

### Later
Auto-compression for > 300 MB, TikTok, YouTube Shorts, Facebook/X from the same batch.

## Moving hosts (migration checklist)

No secrets in this file. Values live in the host's environment settings, with a backup copy in a password manager (not Notion/chat).

**Variables to recreate on the new host** (names also in `.env.example`):

| Variable | Where to get a fresh value |
|---|---|
| `IG_ACCESS_TOKEN` | Meta developer dashboard → your app → Instagram → generate token. Don't back this one up: it rotates weekly (live copy is in KV under `ig:token`) and is quick to regenerate. |
| `IG_USER_ID` | Same Meta page; never changes. |
| `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY` | Upstash console → QStash. Keys rotate; copy the current ones. |
| `PUBLIC_BASE_URL` | The new public https origin (QStash calls back to it). |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob only — see below. |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_JWT_SECRET` | Existing admin login. Changing `ADMIN_JWT_SECRET` signs everyone out and invalidates the Claude connector (re-add it). |
| `KV_*` / `REDIS_URL` | The database (Vercel KV = Upstash Redis). Portable: create an Upstash Redis anywhere and swap `@vercel/kv` for `@upstash/redis` in `lib/batches.ts`, `lib/instagram.ts`, `lib/mcpAuth.ts`, plus the existing `lib/crm.ts` and `lib/analytics.ts` (same get/set/sadd API). Batches/tag sets live under `ig:*` keys. |
| `CRON_SECRET` | Any random string; the new host's cron must send `Authorization: Bearer <it>` to `/api/cron`. |

**After moving**
1. Point the domains (`diez.gg`, `admin.diez.gg`) at the new host; `middleware.ts` relies on the `admin.` host.
2. Re-add `https://diez.gg/api/mcp` as a connector only if the origin or `ADMIN_JWT_SECRET` changed.
3. Daily cron: recreate the `/api/cron` schedule (`vercel.json` only works on Vercel). It refreshes the Instagram token weekly; without it the token expires after 60 days.

**Vercel-specific code (the only real lock-in): file storage.** Swapping Vercel Blob for S3 / Cloudflare R2 touches four places:
- `app/api/admin/ig/upload/route.ts` — issues the browser upload token (replace with a presigned PUT URL)
- `app/admin/(dashboard)/upload/page.tsx` — `upload()` call (replace with `fetch(presignedUrl, { method: 'PUT', body: file })`)
- `lib/batches.ts` and `lib/scheduler.ts` — `del(url)` calls (replace with the storage SDK's delete)
The file URL must be publicly readable over https, because Instagram downloads the video from it.

## Working notes for Claude sessions

- Sonnet 5.5, medium effort, for Steps 1–5. Opus for Step 6 (OAuth + MCP) or for a problem Sonnet fails twice.
- One fresh session per step; start with "read docs/ig-upload-plan.md and do Step N".
- Test with one or two videos, never scan the whole Drive folder.
