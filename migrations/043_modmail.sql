CREATE TABLE modmail_settings (
 guild_id TEXT PRIMARY KEY REFERENCES guild_settings(guild_id) ON DELETE CASCADE,
 enabled BOOLEAN NOT NULL DEFAULT FALSE,
 staff_channel TEXT, log_channel TEXT, panel_channel TEXT,
 revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE modmail_tickets (
 id UUID PRIMARY KEY, guild_id TEXT NOT NULL REFERENCES guild_settings(guild_id) ON DELETE CASCADE,
 user_id TEXT NOT NULL, staff_channel TEXT NOT NULL, log_channel TEXT NOT NULL,
 thread_id TEXT UNIQUE, state TEXT NOT NULL DEFAULT 'opening' CHECK(state IN ('opening','open','closing','closed')),
 close_reason TEXT, closed_by TEXT, transcript_id TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), closed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX modmail_one_active ON modmail_tickets(guild_id,user_id) WHERE state <> 'closed';
CREATE TABLE modmail_routes(user_id TEXT PRIMARY KEY,guild_id TEXT NOT NULL REFERENCES guild_settings(guild_id) ON DELETE CASCADE);
CREATE TABLE modmail_inbox (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, body TEXT NOT NULL,
 selected_guild TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX modmail_inbox_user_time ON modmail_inbox(user_id,created_at);
CREATE INDEX modmail_inbox_expiry ON modmail_inbox(created_at);
CREATE TABLE modmail_entries (
 seq BIGSERIAL PRIMARY KEY, ticket_id UUID NOT NULL REFERENCES modmail_tickets(id) ON DELETE CASCADE,
 source_id TEXT NOT NULL UNIQUE, actor_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('member','reply','note','close')),
 body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE modmail_jobs (
 seq BIGSERIAL PRIMARY KEY, id UUID NOT NULL UNIQUE, guild_id TEXT NOT NULL REFERENCES guild_settings(guild_id) ON DELETE CASCADE,
 ticket_id UUID REFERENCES modmail_tickets(id) ON DELETE CASCADE, entry_seq BIGINT REFERENCES modmail_entries(seq),
 kind TEXT NOT NULL CHECK(kind IN ('open','member','reply','transcript','archive','panel','receipt','closed_notice')),
 actor_id TEXT NOT NULL, target_channel TEXT,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','sent','failed','unknown','cancelled')),
 result_id TEXT, error TEXT, started_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX modmail_jobs_pending ON modmail_jobs(seq) WHERE state IN ('pending','sending');
