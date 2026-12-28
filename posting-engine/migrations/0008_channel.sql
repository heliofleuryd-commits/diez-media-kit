-- Every reel and Short on the football accounts, also the ones posted by hand, for the Reposts tab in Diez Content Studio.
CREATE TABLE channel_videos (
  platform TEXT NOT NULL,            -- instagram | youtube
  code TEXT NOT NULL,                -- YouTube video ID, or the reel's code in its link
  title TEXT NOT NULL, text TEXT, link TEXT NOT NULL,
  published_at INTEGER NOT NULL, seconds INTEGER,
  views INTEGER, likes INTEGER, comments INTEGER,
  day7_views INTEGER, day7_likes INTEGER,  -- as they stood 7 to 9 days after posting, kept for good
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (platform, code)
);
