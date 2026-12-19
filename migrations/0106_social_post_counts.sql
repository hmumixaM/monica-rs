-- Dashboard totals accept JSON numbers, while rankings also count numeric
-- strings. Keep both fields verbatim without fetching full archived posts.
CREATE TABLE crm.social_post_counts (
 id uuid PRIMARY KEY REFERENCES crm.timeline_events(id) ON DELETE CASCADE,
 like_count jsonb, comment_count jsonb
);

CREATE FUNCTION crm.sync_social_post_counts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.event_type='post' THEN
  INSERT INTO crm.social_post_counts(id,like_count,comment_count)
  VALUES(NEW.id,NEW.content->'like_count',NEW.content->'comment_count')
  ON CONFLICT(id) DO UPDATE SET like_count=excluded.like_count,comment_count=excluded.comment_count;
 ELSIF TG_OP='UPDATE' AND OLD.event_type='post' THEN
  DELETE FROM crm.social_post_counts WHERE id=NEW.id;
 END IF;
 RETURN NULL;
END $$;

CREATE TRIGGER social_post_counts AFTER INSERT OR UPDATE OF content,event_type
 ON crm.timeline_events FOR EACH ROW EXECUTE FUNCTION crm.sync_social_post_counts();

-- Install the trigger before the backfill in this transaction, so concurrent
-- imports cannot fall between the snapshot and incremental maintenance.
INSERT INTO crm.social_post_counts(id,like_count,comment_count)
 SELECT id,content->'like_count',content->'comment_count'
 FROM crm.timeline_events WHERE event_type='post';
ANALYZE crm.social_post_counts;
