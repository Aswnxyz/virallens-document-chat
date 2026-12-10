CREATE EXTENSION IF NOT EXISTS vector;
CREATE SCHEMA IF NOT EXISTS lens;
SET LOCAL search_path TO lens, public;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL
);
CREATE TABLE sessions (
  digest bytea PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE documents (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users,
  title text NOT NULL,
  latest_id uuid NOT NULL,
  UNIQUE (owner_id, id)
);
CREATE TABLE document_versions (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  document_id uuid NOT NULL,
  number integer NOT NULL CHECK (number BETWEEN 1 AND 5),
  filename text NOT NULL,
  byte_count integer NOT NULL CHECK (byte_count BETWEEN 1 AND 10485760),
  sha256 bytea NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','ready','failed','superseded')),
  job_id uuid NOT NULL UNIQUE,
  phase text CHECK (phase IN ('extracting','embedding')),
  attempt integer,
  page_count integer,
  textless_count integer,
  error_code text,
  pipeline_revision text NOT NULL DEFAULT 'g1.1',
  encoder_revision text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  indexed_at timestamptz,
  UNIQUE (owner_id, document_id, id),
  UNIQUE (owner_id, document_id, number),
  FOREIGN KEY (owner_id, document_id) REFERENCES documents (owner_id, id) ON DELETE CASCADE
);
ALTER TABLE documents ADD FOREIGN KEY (owner_id, id, latest_id)
  REFERENCES document_versions (owner_id, document_id, id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE document_files (
  owner_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version_id uuid NOT NULL PRIMARY KEY,
  body bytea NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 10485760),
  FOREIGN KEY (owner_id, document_id, version_id) REFERENCES document_versions (owner_id, document_id, id) ON DELETE CASCADE
);
CREATE TABLE document_pages (
  owner_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version_id uuid NOT NULL,
  page integer NOT NULL CHECK (page BETWEEN 1 AND 200),
  body text NOT NULL,
  layout jsonb NOT NULL,
  PRIMARY KEY (owner_id, document_id, version_id, page),
  FOREIGN KEY (owner_id, document_id, version_id) REFERENCES document_versions (owner_id, document_id, id) ON DELETE CASCADE
);
CREATE TABLE document_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version_id uuid NOT NULL,
  page integer NOT NULL,
  ordinal integer NOT NULL,
  kind text NOT NULL,
  body text NOT NULL,
  embedding vector(384) NOT NULL,
  search tsvector GENERATED ALWAYS AS (to_tsvector('simple', body)) STORED,
  UNIQUE (owner_id, document_id, version_id, page, ordinal),
  UNIQUE (owner_id, document_id, version_id, id),
  FOREIGN KEY (owner_id, document_id, version_id, page)
    REFERENCES document_pages (owner_id, document_id, version_id, page) ON DELETE CASCADE
);
CREATE INDEX document_chunks_search ON document_chunks USING gin (search);
CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users,
  title text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, id)
);
CREATE INDEX conversations_owner_time ON conversations (owner_id, updated_at DESC);
CREATE TABLE conversation_documents (
  owner_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version_id uuid NOT NULL,
  PRIMARY KEY (owner_id, conversation_id, document_id),
  UNIQUE (owner_id, conversation_id, document_id, version_id),
  FOREIGN KEY (owner_id, conversation_id) REFERENCES conversations (owner_id, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, document_id, version_id) REFERENCES document_versions (owner_id, document_id, id)
);
CREATE INDEX conversation_documents_owner_document ON conversation_documents (owner_id, document_id);
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  turn_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, conversation_id, turn_id, role),
  UNIQUE (owner_id, conversation_id, id),
  FOREIGN KEY (owner_id, conversation_id) REFERENCES conversations (owner_id, id) ON DELETE CASCADE
);
CREATE TABLE message_citations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version_id uuid NOT NULL,
  chunk_id uuid NOT NULL,
  claim integer NOT NULL CHECK (claim >= 0),
  quote text NOT NULL,
  FOREIGN KEY (owner_id, conversation_id, message_id) REFERENCES messages (owner_id, conversation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, conversation_id, document_id, version_id)
    REFERENCES conversation_documents (owner_id, conversation_id, document_id, version_id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, document_id, version_id, chunk_id) REFERENCES document_chunks (owner_id, document_id, version_id, id)
);
CREATE INDEX message_citations_message ON message_citations (owner_id, conversation_id, message_id);
CREATE TABLE provider_dispatches (
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX provider_dispatches_time ON provider_dispatches (sent_at);
