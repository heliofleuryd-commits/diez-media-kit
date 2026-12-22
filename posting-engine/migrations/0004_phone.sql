-- The phone app: what was already told, the notices themselves, and the phones that get them.
ALTER TABLE posts ADD COLUMN told TEXT; -- The last result (posted, failed, blocked) a notice was made for
UPDATE posts SET told = status WHERE status IN ('posted', 'failed', 'blocked');
CREATE INDEX posts_untold ON posts(status) WHERE told IS NOT status;
-- 0: nothing yet, 1: the Instagram report is out, 2: all done
ALTER TABLE batches ADD COLUMN reported INTEGER NOT NULL DEFAULT 0;
UPDATE batches SET reported = 2 WHERE NOT EXISTS (SELECT 1 FROM posts p WHERE p.batch_id = batches.id
  AND p.status IN ('waiting', 'scheduled', 'preparing', 'ready', 'publishing'));
CREATE INDEX batches_open ON batches(reported) WHERE reported < 2;

-- kind: live | bad | report | test. sent_at is empty until it went to the phones.
CREATE TABLE notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  batch_id TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER
);
CREATE INDEX notices_unsent ON notices(at) WHERE sent_at IS NULL;
CREATE TABLE devices (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_ok INTEGER,
  error TEXT
);
