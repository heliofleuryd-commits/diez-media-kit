-- Ideas: links shared from the phone, and notes
CREATE TABLE ideas (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  link TEXT UNIQUE,              -- Empty for a note
  source TEXT NOT NULL,          -- Instagram, TikTok, YouTube, Link or Note
  title TEXT,
  author TEXT,
  note TEXT NOT NULL DEFAULT '',
  shared INTEGER NOT NULL DEFAULT 0, -- 1: came in through the share link
  done_at INTEGER,
  cover BLOB,
  cover_type TEXT
);
CREATE INDEX ideas_at ON ideas(at);
