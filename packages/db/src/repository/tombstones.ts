import type { SqlDriver } from '../driver.js';
import { TABLES, type TableSpec } from '../tables.js';
import { ENTITY_TYPE_BY_TABLE, SYNC_DERIVED_TYPES } from './sync-helpers.js';
import {
  DEVICE_RECOVERY_TABLES,
  type BlockedTombstone,
  type TombstonePurgeCandidate,
  type TombstonePurgePreview,
} from './types.js';

export function normalizedRecoveryRows(
  table: (typeof DEVICE_RECOVERY_TABLES)[number],
  rows: Record<string, unknown>[],
): Record<string, unknown>[] {
  if (table === 'attachment_file_ops') return [];
  if (table === 'attachment_blobs') {
    return rows.map((row) => ({
      ...row,
      state: 'missing',
      verified_at: null,
      trash_after: null,
      error: '完整设备恢复后等待正文校验',
    }));
  }
  if (table === 'attachment_replica_blobs') {
    return rows.map((row) => {
      const state = String(row['state'] ?? '');
      if (!['uploading', 'downloading', 'deleting'].includes(state)) return row;
      return {
        ...row,
        state: 'queued',
        upload_id: null,
        uploaded_chunks_json: '[]',
        retry_at: null,
        error: '完整设备恢复后重新排队',
      };
    });
  }
  return rows;
}


export async function tombstonePurgePreview(
  driver: SqlDriver,
  cutoffIso: string,
): Promise<TombstonePurgePreview> {
  const activeReplicas = await driver.all<{ replica_key: string }>(
    'SELECT replica_key FROM sync_replica_state WHERE retired_at IS NULL ORDER BY replica_key',
  );
  const eligible: TombstonePurgeCandidate[] = [];
  const blocked: BlockedTombstone[] = [];
  let candidates = 0;
  for (const spec of Object.values(TABLES) as TableSpec[]) {
    const entityType = ENTITY_TYPE_BY_TABLE.get(spec.name);
    if (!entityType) throw new Error(`墓碑回收缺少 ${spec.name} 的实体类型映射`);
    const rows = await driver.all<{ id: string; updated_at: string }>(
      `SELECT id, updated_at FROM ${spec.name}
       WHERE is_deleted = 1 AND updated_at < ? ORDER BY updated_at, id`,
      [cutoffIso],
    );
    for (const row of rows) {
      candidates += 1;
      const candidate: TombstonePurgeCandidate = {
        tableName: spec.name,
        entityType,
        entityId: row.id,
        updatedAt: row.updated_at,
      };
      if (activeReplicas.length === 0 || SYNC_DERIVED_TYPES.has(entityType)) {
        eligible.push(candidate);
        continue;
      }
      const auditRow = await driver.get<{ commit_id: string }>(
        `SELECT COALESCE(batch_id, id) AS commit_id
         FROM operation_log
         WHERE entity_type = ? AND entity_id = ?
         ORDER BY rowid DESC LIMIT 1`,
        [entityType, row.id],
      );
      if (!auditRow?.commit_id) {
        blocked.push({
          ...candidate,
          reason: 'sync_commit_missing',
          waitingReplicaKeys: activeReplicas.map((replica) => replica.replica_key),
        });
        continue;
      }
      const commit = await driver.get<{ sealed: number; state: string }>(
        'SELECT sealed, state FROM sync_commits WHERE commit_id = ?',
        [auditRow.commit_id],
      );
      if (!commit || Number(commit.sealed) !== 1 || commit.state === 'invalid' || commit.state === 'pending') {
        blocked.push({
          ...candidate,
          reason: commit ? 'sync_commit_not_ready' : 'sync_commit_missing',
          commitId: auditRow.commit_id,
          waitingReplicaKeys: activeReplicas.map((replica) => replica.replica_key),
        });
        continue;
      }
      const acknowledged = new Set((await driver.all<{ replica_key: string }>(
        'SELECT replica_key FROM sync_replica_acks WHERE commit_id = ?',
        [auditRow.commit_id],
      )).map((ack) => ack.replica_key));
      const waitingReplicaKeys = activeReplicas
        .map((replica) => replica.replica_key)
        .filter((key) => !acknowledged.has(key));
      if (waitingReplicaKeys.length) {
        blocked.push({
          ...candidate,
          reason: 'awaiting_replicas',
          commitId: auditRow.commit_id,
          waitingReplicaKeys,
        });
      } else {
        eligible.push(candidate);
      }
    }
  }
  return {
    cutoffIso,
    activeReplicaCount: activeReplicas.length,
    candidates,
    eligible,
    blocked,
  };
}

