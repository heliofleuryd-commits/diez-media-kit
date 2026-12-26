-- How each post is doing, one row a day, for Diez Content Studio (the desktop analytics app reads these tables).
CREATE TABLE post_stats (
  post_id TEXT NOT NULL REFERENCES posts(id),
  day TEXT NOT NULL,                 -- YYYY-MM-DD, Spanish time
  views INTEGER, engaged_views INTEGER, likes INTEGER, comments INTEGER, shares INTEGER, saves INTEGER,
  reach INTEGER, avg_watch_s REAL, avg_view_pct REAL, watch_time_s REAL, skip_rate REAL, subs_gained INTEGER,
  PRIMARY KEY (post_id, day)
);
-- YouTube's retention curve, read 3, 7 and 28 days after posting. An empty list means YouTube had none.
CREATE TABLE post_retention (
  post_id TEXT NOT NULL REFERENCES posts(id),
  day TEXT NOT NULL,                 -- the day it was read
  points TEXT NOT NULL,              -- JSON [[elapsedRatio, audienceWatchRatio, relativeRetentionPerformance], ...]
  PRIMARY KEY (post_id, day)
);
