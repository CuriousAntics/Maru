ALTER TABLE resource_imports
 ADD COLUMN resume_task TEXT CHECK(resume_task IN ('titles','cleanup','recovery')),
 ADD COLUMN retry_attempts INTEGER NOT NULL DEFAULT 0 CHECK(retry_attempts BETWEEN 0 AND 4);
-- Recover the task identity discarded by the previous operational-error handler.
-- This records intent only: no paused job is activated and nothing is published.
UPDATE resource_imports run SET resume_task=CASE
 WHEN EXISTS(SELECT 1 FROM resource_import_items item WHERE item.guild_id=run.guild_id AND item.import_id=run.id AND NOT item.title_manual AND item.status IN ('pending','approved','failed','sent') AND item.title_job_state IN ('pending','sending')) THEN 'titles'
 WHEN EXISTS(SELECT 1 FROM resource_import_items item WHERE item.guild_id=run.guild_id AND item.import_id=run.id AND item.status='sent' AND item.cleanup_state IN ('pending','removing')) THEN 'cleanup'
 WHEN EXISTS(SELECT 1 FROM resource_import_items item WHERE item.guild_id=run.guild_id AND item.import_id=run.id AND item.recovery_state='pending') THEN 'recovery'
 ELSE NULL END
WHERE run.paused;
