-- Existing progress, pauses and posted threads are preserved. Old approvals are
-- checked by the worker before their next publication; no cached check grants permission.
ALTER TABLE resource_import_items
 ADD COLUMN link_state TEXT NOT NULL DEFAULT 'unchecked' CHECK(link_state IN ('unchecked','working','broken','review')),
 ADD COLUMN link_reason TEXT,
 ADD COLUMN link_http_status INTEGER CHECK(link_http_status BETWEEN 100 AND 599),
 ADD COLUMN link_checked_at TIMESTAMPTZ;
