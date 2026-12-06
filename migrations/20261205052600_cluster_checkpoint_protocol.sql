-- Keep existing checkpoint bytes and receipts; older origins are rejected by the current codec.
ALTER TABLE `cluster_machine_checkpoints` RENAME COLUMN `machine_id` TO `definition_id`;
ALTER TABLE `cluster_machine_checkpoints` RENAME COLUMN `request_id` TO `origin_json`;
ALTER TABLE `cluster_machine_checkpoints` ADD COLUMN `revision` integer NOT NULL DEFAULT 1 CHECK (revision > 0);
ALTER TABLE `cluster_machine_checkpoints` ADD COLUMN `status_json` text NOT NULL DEFAULT '{}' CHECK (json_valid(status_json));
