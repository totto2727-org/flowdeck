SELECT request_id FROM cluster_machine_requests
WHERE shard_group = :shardGroup::text AND shard_id = :shardId::integer
  AND entity_type = :entityType::text AND entity_id = :entityId::text AND request_id = :requestId::text;
