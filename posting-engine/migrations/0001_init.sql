-- One row per "Schedule" press = one video folder.
CREATE TABLE batches (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL,
  video_name TEXT NOT NULL,
  caption TEXT NOT NULL,
  auto_shift INTEGER NOT NULL DEFAULT 0,
  dry_run INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- A Drive file Meta downloads through /media/<token>. The link works only while the status is ready.
-- status: pending | ready | failed | deleted (link closed; the file in Drive is never touched)
CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES batches(id),
  kind TEXT NOT NULL,
  drive_file_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  md5 TEXT NOT NULL,
  size INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  UNIQUE (batch_id, drive_file_id)
);
CREATE INDEX assets_status ON assets(status);

-- status: waiting (Facebook, until the first Instagram post) | scheduled | preparing | ready
--       | publishing | posted | failed | blocked | cancelled | skipped
CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES batches(id),
  platform TEXT NOT NULL,
  version INTEGER,
  file_name TEXT NOT NULL,
  unique_key TEXT NOT NULL,
  video_md5 TEXT NOT NULL,
  video_asset_id TEXT NOT NULL REFERENCES assets(id),
  thumb_asset_id TEXT NOT NULL REFERENCES assets(id),
  trial INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER,
  status TEXT NOT NULL,
  remote_id TEXT,              -- Instagram container ID / Facebook video ID
  remote_created_at INTEGER,
  create_tries INTEGER NOT NULL DEFAULT 0,
  publish_tries INTEGER NOT NULL DEFAULT 0,
  attempted_at INTEGER,        -- set before a publish call; cleared only once we know it did NOT publish
  accepted INTEGER NOT NULL DEFAULT 0,  -- platform accepted the publish, waiting for confirmation
  next_check_at INTEGER,
  media_id TEXT,
  permalink TEXT,
  published_at INTEGER,
  error TEXT,
  note TEXT,
  dry_run INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX posts_due ON posts(status, due_at);
CREATE INDEX posts_batch ON posts(batch_id);
CREATE INDEX posts_published ON posts(platform, published_at);
-- Duplicate protection: the same video can't be queued or posted twice. A failed post frees the slot
-- only if we know for certain nothing was published.
CREATE UNIQUE INDEX posts_unique ON posts(unique_key)
  WHERE attempted_at IS NOT NULL OR status NOT IN ('failed', 'blocked', 'cancelled', 'skipped');

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  post_id TEXT,
  level TEXT NOT NULL,
  message TEXT NOT NULL
);

CREATE TABLE checks (file_id TEXT PRIMARY KEY, md5 TEXT NOT NULL, result TEXT NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE locks (name TEXT PRIMARY KEY, until INTEGER NOT NULL, owner TEXT NOT NULL);
CREATE TABLE login_fails (at INTEGER NOT NULL);
