CREATE TABLE dashboard_identities (
 token_hash TEXT PRIMARY KEY,
 user_id TEXT NOT NULL,
 display_name TEXT NOT NULL,
 preferred_guild_id TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX dashboard_identity_expiry ON dashboard_identities(expires_at);
ALTER TABLE dashboard_sessions ADD COLUMN is_scoped BOOLEAN NOT NULL DEFAULT FALSE;
