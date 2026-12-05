CREATE TABLE social_drafts (
 guild_id TEXT NOT NULL REFERENCES guild_settings(guild_id),
 id UUID NOT NULL,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 100),
 platforms TEXT[] NOT NULL CHECK(cardinality(platforms) BETWEEN 1 AND 4 AND platforms <@ ARRAY['x','bluesky','linkedin','instagram']::text[]),
 captions JSONB NOT NULL CHECK(jsonb_typeof(captions)='object'),
 notes TEXT NOT NULL DEFAULT '' CHECK(length(notes)<=2000),
 schedule JSONB,
 state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','archived')),
 revision INTEGER NOT NULL CHECK(revision>0),
 updated_by TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(guild_id,id)
);
CREATE INDEX social_drafts_recent ON social_drafts(guild_id,state,updated_at DESC);
CREATE TABLE social_draft_media (
 guild_id TEXT NOT NULL,
 id UUID NOT NULL,
 draft_id UUID NOT NULL,
 filename TEXT NOT NULL CHECK(length(filename) BETWEEN 1 AND 255),
 alt_text TEXT NOT NULL DEFAULT '' CHECK(length(alt_text)<=1000),
 position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 3),
 mime_type TEXT NOT NULL CHECK(mime_type IN ('image/jpeg','image/png')),
 width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 20000),
 height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 20000),
 data BYTEA NOT NULL CHECK(octet_length(data) BETWEEN 1 AND 5242880),
 PRIMARY KEY(guild_id,id),
 FOREIGN KEY(guild_id,draft_id) REFERENCES social_drafts(guild_id,id) ON DELETE CASCADE
);
