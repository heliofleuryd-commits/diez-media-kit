# Posting engine: setup

Posts Reels from Google Drive to Instagram, then v1 to the Facebook Page one hour later. Runs on Cloudflare's free plan.
Run every command from the `posting-engine` folder. Type secrets only into the prompt that `wrangler secret put` opens, never into a chat or a file.

## 1. Cloudflare

1. Create a free account at dash.cloudflare.com. No card is needed: the engine doesn't use R2, the paid-signup storage.
2. Log in from this computer:
   ```powershell
   npx wrangler login --scopes account:read user:read workers:write workers_scripts:write workers_tail:read d1:write
   ```
3. Create the database:
   ```powershell
   npx wrangler d1 create diez-posting
   ```
   Copy the `database_id` it prints into `wrangler.jsonc`. If it offers to edit the config for you, say no.
4. Create the tables, then deploy. It starts in **dry run**: nothing is posted.
   ```powershell
   npm run migrate
   ```
   ```powershell
   npm run deploy
   ```
5. The deploy prints an address like `https://diez-posting-engine.NAME.workers.dev`. Put it in `WORKER_URL` in `wrangler.jsonc` (no slash at the end) and deploy again.
6. The page opens with the diez.gg admin login. Also choose a password of its own, as a spare: 12+ characters, not used anywhere else.
   ```powershell
   npx wrangler secret put UPLOAD_PASSWORD
   ```

## 2. Google Drive

1. At console.cloud.google.com create a project, then in **APIs & Services > Library** enable the **Google Drive API**.
2. Set up the **OAuth consent screen / Google Auth Platform**: app name "Diez upload", audience **External**.
3. Set the publishing status to **In production**. This matters: in "Testing", Google ends the sign-in every 7 days. You don't need verification for an app only you use; Google just shows an "unverified app" warning when you connect.
4. Create an **OAuth client ID** of type **Web application** with this redirect URI (your own address):
   `https://diez-posting-engine.NAME.workers.dev/upload/oauth/google/callback`
5. Store the two values:
   ```powershell
   npx wrangler secret put GOOGLE_CLIENT_ID
   ```
   ```powershell
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```
6. Open `diez.gg/upload`, log in and press **Connect Google Drive**. On the warning screen choose Advanced, then continue, and tick the Drive permission.

The Drive sign-in is stored encrypted in the database, because a Worker can't write its own secrets.

## 3. Meta

1. business.facebook.com > **Settings > Users > System users**, in the diez.gg portfolio. Add one with the Admin role.
2. **Assign assets**, full control for each: the Diez Page, the @diez.gg Instagram account, the Diez Uploader app.
3. **Generate token**: app Diez Uploader, expiry **Never**, permissions `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`.
   If `pages_manage_engagement` and `pages_read_user_content` are offered, tick them too: Meta's docs list them for setting a custom Facebook thumbnail. Without them the Reel still posts, and the queue says if the thumbnail failed.
4. Store it:
   ```powershell
   npx wrangler secret put META_TOKEN
   ```
5. On the upload page press **Check Meta connection**. It should name the Diez Page and @diez.gg.

## 4. Go live

1. Export into `GTA6` with `NAME.txt` (caption) and `NAME.jpg` (cover) beside `NAME 1.mp4`, `NAME 2.mp4`... A folder per video with `caption.txt` and `thumb.jpg` works too. Without a thumbnail nothing is posted anywhere.
2. Schedule one while still in dry run and read the Log at the bottom of the queue.
3. Set `DRY_RUN` to `"false"` in `wrangler.jsonc` and deploy. Dry-run posts are never sent afterwards.
4. Schedule **one** version. Check on Instagram: public, a Reel, on the main grid, right cover. One hour later check the Facebook Page the same way.

`diez.gg/upload` opens this page: `next.config.mjs` passes it on to the Worker. The old uploader stays at `/admin/upload`. If the Worker's address ever changes, update it there, or set `POSTING_ENGINE_URL` in Vercel.

## How it behaves

- **Videos:** Instagram's limits are 300 MB and 15 minutes. Facebook Reels must be 3 to 90 seconds; a longer v1 goes to Instagram only, and the page says so before you schedule.
- **File names:** the number at the end is the version (`MONEY GLITCH 12.mp4`, `CRIM v2.mp4`). Only v1 goes to Facebook, even if you didn't tick it.
- **Timing:** nothing is copied. Instagram and Facebook download each file from Drive through the Worker, so leave a video's folder in Drive until all its posts are out, Facebook included. The files are checked 90 minutes before the slot. The first post must be at least 15 minutes away. A post that isn't ready 30 minutes after its slot fails instead of going out late.
- **Duplicates:** the same file can't be scheduled twice, and a folder goes to Facebook once. After an unclear answer the engine checks whether the post went out before it tries again.
- **Retries:** a failed step is retried once. After that the post shows Failed with the reason and a Retry button.
- **Queue stopped:** a dead token or an account restriction stops everything. Fix it, then press **Check and resume**.

## For developers

- `npm test` runs the real Worker against fake Drive and Meta servers. `node test/demo.ts` opens the page with made-up videos at http://localhost:8787/upload.
- `src/engine.ts` publishes, `src/files.ts` checks the Drive files and streams them to Meta, `src/schedule.ts` is what the page calls. A new platform is one file in `src/platforms/` plus a line in `engine.ts`.
- Meta rules were checked against Graph API v27.0 docs on 19 Dec 2026.

## 5. Claude connector

Lets Claude see the queue and schedule, move and cancel posts from any chat, without opening the page. It runs on the website (`lib/mcpTools.ts`, `lib/studio.ts`), calls the same API as the page, and needs no key: the website signs the admin login for itself.

1. In Claude: **Settings > Connectors > Add custom connector**, address `https://www.diez.gg/api/mcp`.
2. Press **Connect** and approve with the diez.gg admin password. It lasts while it is used at least once every 6 months. Changing `ADMIN_JWT_SECRET` in Vercel disconnects it (and logs out the admin pages).

Test it with `npm ci && npx next build` in the folder above, then `npm run test:connector` here.

## 6. X, and picture sets on Facebook

`src/social.ts` posts words, 1 to 20 pictures or one video on X, and 1 to 10 pictures on the Facebook Page, from its own cron line every 3 minutes. Scheduled from chat (`schedule_social`, `list_social`); the page doesn't show these posts.

1. At console.x.com make an app: **Pay Per Use**, **Production**, permissions **Read and write**. Buy credit, leave auto-recharge off and set a spending limit. A post costs $0.015, with a link $0.20 (checked 2 January 2027), so texts with a link are refused.
2. In the app, **User authentication settings**: Read and write, **Web app, automated app or bot**, callback `<WORKER_URL>/upload/oauth/x/callback` (exactly), website `https://www.diez.gg`. Saving shows the OAuth 2.0 Client ID and Client Secret once. Store them as Worker secrets `X_CLIENT_ID` and `X_CLIENT_SECRET`. The older OAuth 1.0a keys don't work for apps made since 1 December 2026.
3. Signed in at diez.gg/upload, open `https://www.diez.gg/upload/oauth/x/start` and press **Authorize** as the account in `X_USERNAME`. Any other account is refused. It renews itself; a new client secret means connecting again.
4. `check_x` in chat says whether it works.

Pictures are saved in the Drive folder **Diez Studio pictures**. After an unclear answer a post is never sent again by itself. Facebook sets need nothing extra: the Meta key from step 3 has the permission.

## Trying a design change before it goes live

1. `node test/demo.ts` starts the real app with made-up videos at http://localhost:8787/upload (password in `test/worker.ts`). It has its own throwaway database, so nothing real can be posted and the live database is not read.
2. `test/look.mjs` opens it as an iPhone, light or dark, with a slow network, and takes screenshots. It needs Playwright, which cloud sessions have.
3. Let a few people or agents use it for real tasks, each with their own view: daily use, how it looks in light and dark, and trying to break it (slow network, quick taps, two tabs, small phone). Ask each: is this good UX or not, and why?
4. Fix what they find, run the tests, then deploy.
