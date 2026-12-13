# Instagram Reels uploader — build plan

Goal: drag and drop a batch of videos (typically 10 versions of one Reel) on `admin.diez.gg/upload`, give each a caption built from one description plus a saved tag preset, and have them post to Instagram at scheduled times (e.g. first at 20:00 UK, then every 2 min). Posting uses the official Instagram API. No third-party scheduler.

**No Claude API tokens, ever.** The website itself has no AI. Anything that needs AI (caption rewrites, "schedule this batch" in plain English) happens in the Claude app on Helio's normal subscription, through a custom connector (MCP server) hosted on diez.gg.

`diez.gg/upload` redirects to `admin.diez.gg/upload`. Never make the upload page or connector public: anyone could post to the account.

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

## Working notes for Claude sessions

- Sonnet 5.5, medium effort, for Steps 1–5. Opus for Step 6 (OAuth + MCP) or for a problem Sonnet fails twice.
- One fresh session per step; start with "read docs/ig-upload-plan.md and do Step N".
- Test with one or two videos, never scan the whole Drive folder.
