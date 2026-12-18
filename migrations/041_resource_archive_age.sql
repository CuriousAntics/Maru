ALTER TABLE resource_import_items
 DROP CONSTRAINT resource_import_items_archive_state_check,
 ADD CONSTRAINT resource_import_items_archive_state_check
 CHECK(archive_state IN ('unchecked','pending','archiving','archived','missing','held','recent'));
-- Policy applies to future archive attempts only. Previously archived posts,
-- saved jobs, publication status, and unknown outcomes are left unchanged.
