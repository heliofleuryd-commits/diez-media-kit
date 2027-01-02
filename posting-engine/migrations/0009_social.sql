-- Posts for X (pictures, picture sets and videos) and picture sets for the Facebook Page. Apart from the posts table, so nothing here can touch the Reels.
CREATE TABLE social_posts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,              -- x | facebook
  text TEXT NOT NULL,
  media TEXT NOT NULL,                 -- JSON [{id, name, mime, size, md5}], in the order they show
  unique_key TEXT NOT NULL,            -- platform and checksums, so the same files don't go out twice
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL,                -- scheduled | publishing | posted | failed | cancelled
  prepared TEXT,                       -- JSON, per file: what the platform has of it so far
  prepared_at INTEGER,
  next_at INTEGER,                     -- Leave it alone until then
  tries INTEGER NOT NULL DEFAULT 0,
  attempted_at INTEGER,                -- Set before the publish call; cleared only when it certainly did NOT go out
  remote_id TEXT,
  permalink TEXT,
  published_at INTEGER,
  error TEXT,
  dry_run INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX social_open ON social_posts(due_at) WHERE status IN ('scheduled', 'publishing');
CREATE INDEX social_due ON social_posts(due_at);
CREATE UNIQUE INDEX social_unique ON social_posts(unique_key) WHERE attempted_at IS NOT NULL OR status NOT IN ('failed', 'cancelled');
