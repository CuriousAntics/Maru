ALTER TABLE resource_imports ADD COLUMN cleanup_active BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE resource_import_items
 ADD COLUMN cleanup_state TEXT NOT NULL DEFAULT 'unchecked' CHECK(cleanup_state IN ('unchecked','pending','removing','kept','held','removed','failed')),
 ADD COLUMN cleanup_reason TEXT,
 ADD COLUMN cleanup_checked_at TIMESTAMPTZ;
