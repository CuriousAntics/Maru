ALTER TABLE resource_imports ADD COLUMN title_refresh_active BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE resource_import_items
 ADD COLUMN title_manual BOOLEAN NOT NULL DEFAULT FALSE,
 ADD COLUMN title_job_state TEXT NOT NULL DEFAULT 'unchecked' CHECK(title_job_state IN ('unchecked','pending','sending','updated','unchanged','unavailable','missing','manual','failed')),
 ADD COLUMN title_job_previous TEXT,
 ADD COLUMN title_job_title TEXT,
 ADD COLUMN title_job_reason TEXT,
 ADD COLUMN title_checked_at TIMESTAMPTZ;
-- Preserve titles previously reviewed/edited in Maru. Old audits do not distinguish
-- title changes from tag-only edits, so preserve both rather than overwrite them.
UPDATE resource_import_items item SET title_manual=TRUE
WHERE EXISTS (SELECT 1 FROM audit_events audit WHERE audit.guild_id=item.guild_id
 AND audit.event_type='RESOURCE_IMPORT_CHANGED' AND audit.details->>'action'='edit'
 AND audit.details->>'item_id'=item.id::text);
