-- Looking a video up by its checksum read every post ever made, several times for each video scheduled (2 January 2027).
CREATE INDEX posts_md5 ON posts(video_md5);
CREATE INDEX checks_md5 ON checks(md5);
