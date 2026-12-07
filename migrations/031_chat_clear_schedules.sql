-- Preserve legacy schedules, including orphaned historical work, before adding IDs.
INSERT INTO chat_clear_settings(guild_id,enabled,revision,updated_by)
SELECT guild_id,FALSE,1,'system:chat-clear-migration'
FROM (SELECT guild_id FROM chat_clear_runs UNION SELECT guild_id FROM chat_clear_notices) history
WHERE NOT EXISTS(SELECT 1 FROM chat_clear_settings settings WHERE settings.guild_id=history.guild_id);

ALTER TABLE chat_clear_settings ADD COLUMN id UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE chat_clear_settings ADD COLUMN deleted BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE chat_clear_settings ADD COLUMN last_work_at TIMESTAMPTZ NOT NULL DEFAULT '1970-01-01T00:00:00Z';
ALTER TABLE chat_clear_settings DROP CONSTRAINT chat_clear_settings_pkey;
ALTER TABLE chat_clear_settings ADD PRIMARY KEY(guild_id,id);
CREATE UNIQUE INDEX chat_clear_channel_schedule ON chat_clear_settings(guild_id,channel_id) WHERE NOT deleted AND channel_id IS NOT NULL;

ALTER TABLE chat_clear_runs ADD COLUMN schedule_id UUID;
UPDATE chat_clear_runs run SET schedule_id=settings.id FROM chat_clear_settings settings WHERE settings.guild_id=run.guild_id;
ALTER TABLE chat_clear_runs ALTER COLUMN schedule_id SET NOT NULL;
ALTER TABLE chat_clear_runs ADD FOREIGN KEY(guild_id,schedule_id) REFERENCES chat_clear_settings(guild_id,id);
DROP INDEX chat_clear_one_active;
CREATE UNIQUE INDEX chat_clear_one_active ON chat_clear_runs(guild_id,schedule_id) WHERE status='running';
CREATE INDEX chat_clear_schedule_history ON chat_clear_runs(guild_id,schedule_id,run_id DESC);

ALTER TABLE chat_clear_notices ADD COLUMN schedule_id UUID;
UPDATE chat_clear_notices notice SET schedule_id=settings.id FROM chat_clear_settings settings WHERE settings.guild_id=notice.guild_id;
ALTER TABLE chat_clear_notices ALTER COLUMN schedule_id SET NOT NULL;
ALTER TABLE chat_clear_notices DROP CONSTRAINT chat_clear_notices_pkey;
ALTER TABLE chat_clear_notices ADD PRIMARY KEY(guild_id,schedule_id,revision,scheduled_at,seconds_before);
ALTER TABLE chat_clear_notices ADD FOREIGN KEY(guild_id,schedule_id) REFERENCES chat_clear_settings(guild_id,id);
