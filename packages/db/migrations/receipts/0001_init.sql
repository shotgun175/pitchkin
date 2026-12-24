-- Migration 0001 of a receipt database: its two tables (spec 7.4), one logical change.
-- Both are guarded with IF NOT EXISTS, so the file can run twice.

-- The bytes of files, as base64 text in parts of at most 90,000 characters. The owner is part of the
-- key because phones choose the ids of files: two owners may have a file of the same id.
CREATE TABLE IF NOT EXISTS blobs (
  owner_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  part INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, file_id, part)
);

-- One row, which says whose database this is, so that a wrong binding is noticed.
CREATE TABLE IF NOT EXISTS slot_meta (
  environment TEXT NOT NULL,
  slot INTEGER NOT NULL,
  PRIMARY KEY (slot)
);
