ALTER TABLE resource_imports
 ADD COLUMN originals_active BOOLEAN NOT NULL DEFAULT FALSE,
 DROP CONSTRAINT resource_imports_resume_task_check,
 ADD CONSTRAINT resource_imports_resume_task_check CHECK(resume_task IN ('titles','cleanup','recovery','archive','modo','originals'));
ALTER TABLE resource_import_items
 ADD COLUMN original_link_state TEXT NOT NULL DEFAULT 'unchecked' CHECK(original_link_state IN ('unchecked','pending','editing','updated','unchanged','missing','held')),
 ADD COLUMN original_link_reason TEXT,
 ADD COLUMN original_link_checked_at TIMESTAMPTZ,
 ADD COLUMN original_restore_archive BOOLEAN NOT NULL DEFAULT FALSE,
 ADD COLUMN original_restore_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX resource_original_link_work ON resource_import_items(guild_id,import_id,original_link_state) WHERE status='sent';
CREATE INDEX resource_original_restore_work ON resource_import_items(guild_id,original_restore_at) WHERE original_restore_archive;
-- No job is started, no source link is removed, and no thread is reopened by migration.
