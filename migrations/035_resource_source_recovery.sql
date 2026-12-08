ALTER TABLE resource_imports ADD COLUMN recovery_active BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE resource_import_items
 ADD COLUMN recovery_state TEXT NOT NULL DEFAULT 'unchecked' CHECK(recovery_state IN ('unchecked','pending','ready','kept','held')),
 ADD COLUMN recovery_reason TEXT,
 ADD COLUMN recovery_checked_at TIMESTAMPTZ;
