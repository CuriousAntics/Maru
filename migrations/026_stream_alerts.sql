CREATE TABLE stream_alerts (
 guild_id TEXT NOT NULL REFERENCES guild_settings(guild_id), id UUID NOT NULL,
 provider TEXT NOT NULL CHECK(provider IN ('twitch','youtube')), account_input TEXT NOT NULL,
 source JSONB, enabled BOOLEAN NOT NULL DEFAULT FALSE, deleted BOOLEAN NOT NULL DEFAULT FALSE,
 channel_id TEXT, role_ids TEXT[] NOT NULL DEFAULT '{}', everyone BOOLEAN NOT NULL DEFAULT FALSE, here BOOLEAN NOT NULL DEFAULT FALSE,
 template TEXT NOT NULL CHECK(length(template) BETWEEN 1 AND 1000), poll_minutes INTEGER NOT NULL CHECK(poll_minutes BETWEEN 1 AND 60),
 revision INTEGER NOT NULL CHECK(revision>0), updated_by TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 initialized BOOLEAN NOT NULL DEFAULT FALSE, last_poll_at TIMESTAMPTZ, next_poll_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 error_code TEXT, PRIMARY KEY(guild_id,id), CHECK(NOT enabled OR (source IS NOT NULL AND channel_id IS NOT NULL)), CHECK(NOT deleted OR NOT enabled)
);
CREATE INDEX stream_alert_due ON stream_alerts(guild_id,enabled,next_poll_at);
CREATE TABLE stream_alert_seen (
 guild_id TEXT NOT NULL, alert_id UUID NOT NULL, event_key TEXT NOT NULL, first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(guild_id,alert_id,event_key), FOREIGN KEY(guild_id,alert_id) REFERENCES stream_alerts(guild_id,id)
);
CREATE TABLE stream_alert_jobs (
 guild_id TEXT NOT NULL, id UUID NOT NULL, alert_id UUID NOT NULL, revision INTEGER NOT NULL,
 event_key TEXT NOT NULL, event JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','unknown','cancelled')),
 message_id TEXT, channel_id TEXT NOT NULL, started_at TIMESTAMPTZ, available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(guild_id,id), UNIQUE(guild_id,alert_id,event_key), FOREIGN KEY(guild_id,alert_id) REFERENCES stream_alerts(guild_id,id)
);
CREATE INDEX stream_alert_delivery ON stream_alert_jobs(guild_id,status,created_at);
