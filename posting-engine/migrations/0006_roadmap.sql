-- The video to make out of an idea, and whether it is on the roadmap
ALTER TABLE ideas ADD COLUMN topic TEXT;          -- "Top 3 cars with no tracker"
ALTER TABLE ideas ADD COLUMN points TEXT;         -- What the original says, one per line
ALTER TABLE ideas ADD COLUMN looked_at INTEGER;   -- When its transcript was read; empty: still to do
ALTER TABLE ideas ADD COLUMN planned_at INTEGER;  -- On the roadmap since
