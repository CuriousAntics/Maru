-- Exclude only unsent, retryable/reviewable entries. Sent and unknown deliveries
-- are preserved; an unknown create must still be reconciled against Discord.
UPDATE resource_import_items SET status='skipped',error='LINK_PLATFORM',revision=revision+1
 WHERE status IN ('pending','approved','failed')
 AND url ~* '^https?://([a-z0-9-]+\.)*(facebook\.com|fb\.watch|fb\.com|twitch\.tv|artstation\.com)(\.[/:?#]|\.$|[:/?#]|$)';
