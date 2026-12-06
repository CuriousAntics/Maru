CREATE TABLE self_role_panels (
 guild_id TEXT NOT NULL REFERENCES guild_settings(guild_id), id UUID NOT NULL,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 100), description TEXT NOT NULL CHECK(length(description)<=2000),
 options JSONB NOT NULL, channel_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), enabled BOOLEAN NOT NULL DEFAULT FALSE, deleted BOOLEAN NOT NULL DEFAULT FALSE,
 live JSONB, message_id TEXT, posted_channel_id TEXT,
 updated_by TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(guild_id,id)
);
CREATE TABLE self_role_publications (
 guild_id TEXT NOT NULL, id UUID NOT NULL, panel_id UUID NOT NULL, revision INTEGER NOT NULL,
 snapshot JSONB NOT NULL, channel_id TEXT NOT NULL, target_id TEXT, actor_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','unknown','cancelled')),
 message_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), started_at TIMESTAMPTZ,
 available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(guild_id,id), FOREIGN KEY(guild_id,panel_id) REFERENCES self_role_panels(guild_id,id)
);
CREATE INDEX self_role_publish_queue ON self_role_publications(guild_id,status,available_at);
CREATE TABLE self_role_actions (
 guild_id TEXT NOT NULL, interaction_id TEXT NOT NULL, panel_id UUID NOT NULL,
 user_id TEXT NOT NULL, role_id TEXT NOT NULL, desired BOOLEAN NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('sending','succeeded','failed','unknown','cancelled')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(guild_id,interaction_id), FOREIGN KEY(guild_id,panel_id) REFERENCES self_role_panels(guild_id,id)
);
CREATE INDEX self_role_member_actions ON self_role_actions(guild_id,user_id,created_at);
