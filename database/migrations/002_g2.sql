ALTER TABLE lens.document_versions ADD COLUMN created_at timestamptz;
UPDATE lens.document_versions SET created_at = updated_at;
ALTER TABLE lens.document_versions
  ALTER COLUMN created_at SET DEFAULT now(),
  ALTER COLUMN created_at SET NOT NULL;

CREATE INDEX document_versions_pending_age ON lens.document_versions (updated_at) WHERE state = 'pending';
