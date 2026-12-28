-- Retire the completed one-time importer without deleting any saved results.
-- Run inside the migration runner's transaction; pause concurrent old workers.
LOCK TABLE resource_imports,resource_import_items IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM resource_import_items WHERE original_restore_archive) THEN
  RAISE EXCEPTION 'RESOURCE_ARCHIVE_RESTORE_PENDING';
 END IF;
END $$;
ALTER TABLE resource_imports ADD COLUMN IF NOT EXISTS retired_at TIMESTAMPTZ;
INSERT INTO audit_events(guild_id,actor_id,event_type,details)
 SELECT guild_id,'system','RESOURCE_IMPORT_RETIRED',jsonb_build_object(
  'import_id',id,'previous_phase',phase,'previous_paused',paused,
  'previous_publishing',publishing,'previous_resume_task',resume_task,
  'previous_cleanup_active',cleanup_active,'previous_recovery_active',recovery_active,
  'previous_title_refresh_active',title_refresh_active,'previous_archive_active',archive_active,
  'previous_modo_active',modo_active,'previous_originals_active',originals_active)
 FROM resource_imports WHERE retired_at IS NULL;
UPDATE resource_imports SET paused=TRUE,publishing=FALSE,cleanup_active=FALSE,
 recovery_active=FALSE,title_refresh_active=FALSE,archive_active=FALSE,
 modo_active=FALSE,originals_active=FALSE,resume_task=NULL,
 revision=revision+1,retired_at=NOW()
 WHERE retired_at IS NULL;
