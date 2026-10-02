CREATE TABLE IF NOT EXISTS sync_blobs (
    peer_id TEXT NOT NULL,
    seq INTEGER NOT NULL CHECK (seq > 0),
    blob_id TEXT NOT NULL CHECK (length(blob_id) = 64),
    blob BLOB NOT NULL,
    created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
    PRIMARY KEY (peer_id, seq)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS trusted_peers (
    peer_id TEXT PRIMARY KEY,
    registered_at_ms INTEGER NOT NULL CHECK (registered_at_ms >= 0)
) WITHOUT ROWID;
