-- Each version can have its own caption. Empty: the one of the batch.
ALTER TABLE posts ADD COLUMN own_caption TEXT;
