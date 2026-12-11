ALTER TABLE resource_imports
 ADD COLUMN archive_active BOOLEAN NOT NULL DEFAULT FALSE,
 DROP CONSTRAINT resource_imports_resume_task_check,
 ADD CONSTRAINT resource_imports_resume_task_check CHECK(resume_task IN ('titles','cleanup','recovery','archive'));
ALTER TABLE resource_import_items
 ADD COLUMN archive_state TEXT NOT NULL DEFAULT 'unchecked' CHECK(archive_state IN ('unchecked','pending','archiving','archived','missing','held')),
 ADD COLUMN archive_reason TEXT,
 ADD COLUMN archive_checked_at TIMESTAMPTZ;
-- Queue existing confirmed imports, but do not activate a paused import or publish.
UPDATE resource_import_items SET archive_state='pending' WHERE status='sent' AND thread_id IS NOT NULL;
CREATE INDEX resource_import_archive_work ON resource_import_items(guild_id,import_id,archive_state) WHERE status='sent';
