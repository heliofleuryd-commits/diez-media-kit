-- How a posted reel is doing. The version with the most views goes to Facebook.
ALTER TABLE posts ADD COLUMN views INTEGER;
ALTER TABLE posts ADD COLUMN likes INTEGER;
