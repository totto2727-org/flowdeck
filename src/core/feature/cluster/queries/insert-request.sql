INSERT INTO cluster_machine_requests (shard_group, shard_id, entity_type, entity_id, request_id)
SELECT :shardGroup::text, :shardId::integer, :entityType::text, :entityId::text, :requestId::text
WHERE changes() = 1;
