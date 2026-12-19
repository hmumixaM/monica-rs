-- Keep a user-requested sweep distinct from the regular hourly retry sweep,
-- including when a worker restarts partway through paging.
ALTER TABLE crm.ai_dispatches ADD COLUMN manual_refresh boolean NOT NULL DEFAULT false;

-- The model can fail after new evidence arrives. Compare the version read
-- by its final attempt, not the time when the provider returned the error.
ALTER TABLE crm.ai_jobs ADD COLUMN attempted_memory_generation bigint;

-- The input and its queue position commit together, even for older producers.
-- The trigger also blocks concurrent writers until the one-time repair commits.
CREATE FUNCTION crm.queue_media_import() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO crm.media_import_progress(batch_id) VALUES(NEW.batch_id) ON CONFLICT DO NOTHING;
 RETURN NULL;
END $$;
CREATE TRIGGER queue_media_import AFTER INSERT ON crm.import_batch_inputs
 FOR EACH ROW EXECUTE FUNCTION crm.queue_media_import();

INSERT INTO crm.media_import_progress(batch_id)
 SELECT i.batch_id FROM crm.import_batch_inputs i
 JOIN crm.import_batches b ON b.id=i.batch_id
 WHERE NOT EXISTS (SELECT 1 FROM crm.media_import_progress p WHERE p.batch_id=i.batch_id)
 ORDER BY b.received_at ON CONFLICT DO NOTHING;
