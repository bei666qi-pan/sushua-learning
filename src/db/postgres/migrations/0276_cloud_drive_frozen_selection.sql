-- Browsing snapshots can be refreshed; accepted files keep their own immutable,
-- encrypted selection. Nullable only for imports accepted before this migration.
ALTER TABLE drive_import_files ADD COLUMN source_secret text CHECK(octet_length(source_secret)<1000000);
