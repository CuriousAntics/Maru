CREATE TABLE action_log_settings (
 guild_id TEXT PRIMARY KEY REFERENCES guild_settings(guild_id),
 enabled BOOLEAN NOT NULL DEFAULT FALSE,
 events TEXT[] NOT NULL,
 include_bots BOOLEAN NOT NULL DEFAULT FALSE,
 excluded_channel_ids TEXT[] NOT NULL DEFAULT '{}',
 revision INTEGER NOT NULL CHECK(revision>0),
 updated_by TEXT NOT NULL,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE action_log_jobs (
 guild_id TEXT NOT NULL REFERENCES guild_settings(guild_id), id UUID NOT NULL,
 event_key TEXT NOT NULL, event_type TEXT NOT NULL,
 payload JSONB NOT NULL,
 revision INTEGER NOT NULL, channel_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','unknown','cancelled')),
 message_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ,
 PRIMARY KEY(guild_id,id), UNIQUE(guild_id,event_key)
);
CREATE INDEX action_log_pending ON action_log_jobs(guild_id,status,available_at);
