WITH input AS (
  SELECT :shardGroup::text AS shard_group, :shardId::integer AS shard_id,
    :entityType::text AS entity_type, :entityId::text AS entity_id,
    :definitionId::text AS definition_id, :version::text AS version, :revision::integer AS revision,
    :requestId::nullable(text) AS request_id, :originJson::text AS origin_json,
    :snapshotJson::text AS snapshot_json, :statusJson::text AS status_json
)
INSERT INTO cluster_machine_checkpoints (
  shard_group, shard_id, entity_type, entity_id, definition_id, version, revision, origin_json, snapshot_json, status_json
)
SELECT shard_group, shard_id, entity_type, entity_id, definition_id, version, revision, origin_json, snapshot_json, status_json
FROM input
WHERE NOT EXISTS (
  SELECT 1 FROM cluster_machine_requests r
  WHERE r.shard_group = input.shard_group AND r.shard_id = input.shard_id
    AND r.entity_type = input.entity_type AND r.entity_id = input.entity_id AND r.request_id = input.request_id
)
AND COALESCE((
  SELECT c.revision FROM cluster_machine_checkpoints c
  WHERE c.shard_group = input.shard_group AND c.shard_id = input.shard_id
    AND c.entity_type = input.entity_type AND c.entity_id = input.entity_id
), 0) = input.revision - 1
ON CONFLICT (shard_group, shard_id, entity_type, entity_id) DO UPDATE SET
  definition_id = excluded.definition_id, version = excluded.version, revision = excluded.revision,
  origin_json = excluded.origin_json, snapshot_json = excluded.snapshot_json, status_json = excluded.status_json;
