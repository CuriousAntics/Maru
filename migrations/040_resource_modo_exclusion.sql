ALTER TABLE resource_imports
 ADD COLUMN modo_active BOOLEAN NOT NULL DEFAULT FALSE,
 DROP CONSTRAINT resource_imports_resume_task_check,
 ADD CONSTRAINT resource_imports_resume_task_check CHECK(resume_task IN ('titles','cleanup','recovery','archive','modo'));
ALTER TABLE resource_import_items
 ADD COLUMN modo_state TEXT NOT NULL DEFAULT 'unchecked' CHECK(modo_state IN ('unchecked','pending','removing','removed','held','kept')),
 ADD COLUMN modo_reason TEXT,
 ADD COLUMN modo_checked_at TIMESTAMPTZ;
-- Exclude unsent Modo titles/URLs, but never guess an unknown delivery outcome.
UPDATE resource_import_items SET status='skipped',error='LINK_MODO',revision=revision+1
 WHERE status IN ('pending','approved','failed') AND
 (title ~* '(^|[^a-z0-9])modo([ -]?[0-9]{1,4}(\.[0-9]+)?)?($|[^a-z0-9])'
 OR url ~* '(^|[^a-z0-9])modo([ -]?[0-9]{1,4}(\.[0-9]+)?)?($|[^a-z0-9])');
CREATE INDEX resource_import_modo_work ON resource_import_items(guild_id,import_id,modo_state) WHERE status='sent';
