-- Task metadata belongs to the synced block. This index is only the delivery queue.
ALTER TABLE nodeira_pilot.reminders ADD COLUMN task_block uuid;
CREATE UNIQUE INDEX task_notifications ON nodeira_pilot.reminders(account_id,page_id,task_block)
 WHERE task_block IS NOT NULL;
