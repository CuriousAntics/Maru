CREATE TABLE resource_imports (
 guild_id TEXT NOT NULL REFERENCES guild_settings(guild_id), id UUID NOT NULL,
 source_id TEXT NOT NULL, forum_id TEXT NOT NULL, actor_id TEXT NOT NULL,
 phase TEXT NOT NULL DEFAULT 'forum-list' CHECK(phase IN ('forum-list','forum-messages','source','review','publishing','completed')),
 paused BOOLEAN NOT NULL DEFAULT FALSE, publishing BOOLEAN NOT NULL DEFAULT FALSE,
 source_done BOOLEAN NOT NULL DEFAULT FALSE, active_listed BOOLEAN NOT NULL DEFAULT FALSE,
 archive_before TEXT, source_before TEXT, scanned BIGINT NOT NULL DEFAULT 0,
 revision INTEGER NOT NULL DEFAULT 1, error TEXT, heartbeat TIMESTAMPTZ,
 next_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(guild_id,id), UNIQUE(guild_id,source_id,forum_id)
);
CREATE TABLE resource_import_threads (
 guild_id TEXT NOT NULL, import_id UUID NOT NULL, thread_id TEXT NOT NULL,
 before_id TEXT, done BOOLEAN NOT NULL DEFAULT FALSE,
 PRIMARY KEY(guild_id,import_id,thread_id),
 FOREIGN KEY(guild_id,import_id) REFERENCES resource_imports(guild_id,id)
);
CREATE TABLE resource_import_links (
 guild_id TEXT NOT NULL, import_id UUID NOT NULL, url_key TEXT NOT NULL CHECK(length(url_key)=64),
 thread_id TEXT NOT NULL, marker UUID,
 PRIMARY KEY(guild_id,import_id,url_key),
 FOREIGN KEY(guild_id,import_id) REFERENCES resource_imports(guild_id,id)
);
CREATE TABLE resource_import_items (
 guild_id TEXT NOT NULL, import_id UUID NOT NULL, id UUID NOT NULL,
 url_key TEXT NOT NULL CHECK(length(url_key)=64), url TEXT NOT NULL, source_message TEXT NOT NULL,
 author_name TEXT NOT NULL, author_username TEXT NOT NULL, author_id TEXT NOT NULL,
 source_text TEXT NOT NULL, source_date TEXT NOT NULL, title TEXT NOT NULL,
 tags TEXT[] NOT NULL DEFAULT '{}', revision INTEGER NOT NULL DEFAULT 1,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','skipped','duplicate','sending','sent','unknown','failed')),
 thread_id TEXT, started_at TIMESTAMPTZ, error TEXT,
 PRIMARY KEY(guild_id,id), UNIQUE(guild_id,import_id,url_key),
 FOREIGN KEY(guild_id,import_id) REFERENCES resource_imports(guild_id,id)
);
CREATE INDEX resource_import_work ON resource_import_items(guild_id,import_id,status);
