import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Attachment } from '@zichan/core';
import type { AttachmentReplicaBlobRow } from '@zichan/db';
import {
  ATTACHMENT_ROLE_LABELS,
  attachmentRoleLabel,
  classifyAttachmentHealth,
  formatAttachmentDate,
  formatAttachmentSize,
  resolveAttachmentTargets,
  suggestAttachmentFileName,
  type AttachmentHealthIssue,
  type ResolvedAttachmentTarget,
} from '../attachment-presentation.js';
import { attachmentPreviewKind } from '../attachment-content.js';
import { ATTACHMENT_SYNC_STATE_EVENT, ensureAttachmentBlobAvailable } from '../attachment-sync.js';
import {
  attachmentStorageStatus,
  getLocalAttachmentTrashSummary,
  purgeLocalAttachmentTrash,
  reconcileAttachmentStorage,
  type LocalAttachmentTrashSummary,
} from '../db/attachment-storage.js';
import type { Snapshot } from '../db/snapshot.js';
import { useStore } from '../db/store.js';
import { navigateTo } from '../screen-target.js';
import { loadSyncConnections } from '../sync-config.js';
import { AttachmentPreview } from './AttachmentPreview.js';
import { AttachmentOpenButton } from './AttachmentViewer.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { th as thStyle, td as tdStyle } from './styles.js';

type AttachmentFilter = 'all' | AttachmentHealthIssue;

const ROLE_OPTIONS: Array<{ value: '' | NonNullable<Attachment['role']>; label: string }> = [
  { value: '', label: '不指定用途' },
  { value: 'invoice', label: '发票' },
  { value: 'warranty', label: '保修卡' },
  { value: 'manual', label: '说明书' },
  { value: 'image', label: '图片' },
  { value: 'other', label: '其他' },
];

const norm = (value: unknown) => String(value ?? '').trim().toLowerCase();

function replicaStateLabel(state: AttachmentReplicaBlobRow['state']): string {
  const labels: Record<AttachmentReplicaBlobRow['state'], string> = {
    missing: '缺失',
    queued: '待上传',
    uploading: '上传中',
    available: '可用',
    downloading: '下载中',
    deleting: '删除中',
    trash: '回收区',
    error: '失败',
  };
  return labels[state];
}

function badgeStyle(tone: 'neutral' | 'positive' | 'warning' | 'danger'): React.CSSProperties {
  const palette = {
    neutral: { bg: 'var(--surface-2)', fg: 'var(--text-secondary)', border: 'var(--border)' },
    positive: { bg: 'color-mix(in srgb, var(--positive) 12%, transparent)', fg: 'var(--positive)', border: 'color-mix(in srgb, var(--positive) 30%, transparent)' },
    warning: { bg: 'color-mix(in srgb, var(--accent) 14%, transparent)', fg: 'var(--accent)', border: 'color-mix(in srgb, var(--accent) 32%, transparent)' },
    danger: { bg: 'color-mix(in srgb, var(--negative) 12%, transparent)', fg: 'var(--negative)', border: 'color-mix(in srgb, var(--negative) 32%, transparent)' },
  }[tone];
  return {
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: 'var(--fs-meta)',
    fontWeight: 'var(--fw-semibold)',
    lineHeight: 1.2,
    padding: '2px 7px',
    borderRadius: 'var(--r-sm)',
    background: palette.bg,
    color: palette.fg,
    border: `1px solid ${palette.border}`,
    whiteSpace: 'nowrap',
  };
}

export function AttachmentManagerSection({
  items,
  snap,
  preview,
  onDelete,
  onChanged,
}: {
  items: Attachment[];
  snap: Snapshot;
  preview: boolean;
  onDelete: (attachment: Attachment) => Promise<void>;
  onChanged: () => void;
}) {
  const { store, downloadPreviewAttachment } = useStore();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AttachmentFilter>('all');
  const [deleting, setDeleting] = useState<Attachment | null>(null);
  const [editing, setEditing] = useState<Attachment | null>(null);
  const [editFileName, setEditFileName] = useState('');
  const [editRole, setEditRole] = useState<'' | NonNullable<Attachment['role']>>('');
  const [editNote, setEditNote] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');

  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanOrphans, setCleanOrphans] = useState(true);
  const [cleanVoided, setCleanVoided] = useState(false);
  const [cleanMissingBody, setCleanMissingBody] = useState(false);
  const [cleanupBusy, setCleanupBusy] = useState(false);

  const [localStates, setLocalStates] = useState<Record<string, 'ready' | 'trash' | 'missing'>>({});
  const [replicas, setReplicas] = useState<AttachmentReplicaBlobRow[]>([]);
  const [trashSummary, setTrashSummary] = useState<LocalAttachmentTrashSummary>({ count: 0, totalBytes: 0 });
  const [targets, setTargets] = useState<Record<string, ResolvedAttachmentTarget>>({});
  const [fetching, setFetching] = useState('');
  const [message, setMessage] = useState('');
  const [messageTone, setMessageTone] = useState<'positive' | 'negative'>('positive');

  const profileNames = preview ? {} : Object.fromEntries(loadSyncConnections().map((profile) => [profile.id, profile.alias]));

  const refreshStates = useCallback(async () => {
    if (preview) return;
    const [entries, nextReplicas, nextTrash] = await Promise.all([
      Promise.all(items.map(async (attachment) => [attachment.sha256, await attachmentStorageStatus(attachment.sha256)] as const)),
      store.attachmentState.listReplicaBlobs(),
      getLocalAttachmentTrashSummary(store),
    ]);
    setLocalStates(Object.fromEntries(entries));
    setReplicas(nextReplicas);
    setTrashSummary(nextTrash);
  }, [items, store, preview]);

  useEffect(() => {
    let active = true;
    void resolveAttachmentTargets(store, items, snap).then((resolved) => {
      if (active) setTargets(resolved);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [store, items, snap]);

  useEffect(() => {
    if (preview) return;
    let active = true;
    const refresh = () => void refreshStates().catch(() => undefined);
    void (async () => {
      const [entries, nextReplicas, nextTrash] = await Promise.all([
        Promise.all(items.map(async (attachment) => [attachment.sha256, await attachmentStorageStatus(attachment.sha256)] as const)),
        store.attachmentState.listReplicaBlobs(),
        getLocalAttachmentTrashSummary(store),
      ]);
      if (active) {
        setLocalStates(Object.fromEntries(entries));
        setReplicas(nextReplicas);
        setTrashSummary(nextTrash);
      }
    })();
    window.addEventListener(ATTACHMENT_SYNC_STATE_EVENT, refresh);
    return () => {
      active = false;
      window.removeEventListener(ATTACHMENT_SYNC_STATE_EVENT, refresh);
    };
  }, [items, refreshStates, store, preview]);

  const healthById = useMemo(() => {
    const map: Record<string, AttachmentHealthIssue[]> = {};
    for (const attachment of items) {
      map[attachment.id] = classifyAttachmentHealth(
        attachment,
        targets[attachment.id],
        localStates[attachment.sha256],
        replicas,
        preview,
      );
    }
    return map;
  }, [items, targets, localStates, replicas, preview]);

  const counts = useMemo(() => {
    let orphan = 0;
    let voided = 0;
    let missingBody = 0;
    for (const attachment of items) {
      const issues = healthById[attachment.id] ?? [];
      if (issues.includes('orphan')) orphan += 1;
      if (issues.includes('voided')) voided += 1;
      if (issues.includes('missing_body')) missingBody += 1;
    }
    return { orphan, voided, missingBody, totalIssues: orphan + voided + missingBody };
  }, [items, healthById]);

  const openEditModal = (attachment: Attachment) => {
    setEditing(attachment);
    setEditFileName(attachment.fileName);
    setEditRole(attachment.role ?? '');
    setEditNote(attachment.note ?? '');
    setEditError('');
  };

  const applySuggestedName = () => {
    if (!editing) return;
    const target = targets[editing.id];
    const suggested = suggestAttachmentFileName(
      editing.fileName,
      {
        date: formatAttachmentDate(editing.createdAt || editing.updatedAt),
        summary: target && target.status !== 'missing' ? target.title : undefined,
        role: editRole || undefined,
        mimeType: editing.mimeType,
        fallbackLabel: target?.typeLabel || '附件',
      },
    );
    setEditFileName(suggested);
  };

  const saveEdit = async () => {
    if (!editing) return;
    const nextName = editFileName.trim();
    if (!nextName) {
      setEditError('文件名不能为空');
      return;
    }
    setEditBusy(true);
    setEditError('');
    try {
      await store.runInAuditBatch(`更新附件“${nextName}”`, async (transactionStore) => {
        const latest = await transactionStore.attachments.get(editing.id);
        if (!latest || latest.isDeleted) throw new Error('附件已不存在');
        await transactionStore.attachments.put({
          ...latest,
          fileName: nextName,
          role: editRole || undefined,
          note: editNote.trim() || undefined,
        });
      });
      setEditing(null);
      setMessageTone('positive');
      setMessage(`已更新附件“${nextName}”`);
      onChanged();
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
    } finally {
      setEditBusy(false);
    }
  };

  const openCleanupModal = () => {
    setCleanOrphans(counts.orphan > 0);
    setCleanVoided(false);
    setCleanMissingBody(false);
    setCleanupOpen(true);
  };

  const cleanupCandidates = useMemo(() => {
    const selected: Attachment[] = [];
    const seen = new Set<string>();
    for (const attachment of items) {
      const issues = healthById[attachment.id] ?? [];
      const match = (cleanOrphans && issues.includes('orphan'))
        || (cleanVoided && issues.includes('voided'))
        || (cleanMissingBody && issues.includes('missing_body'));
      if (match && !seen.has(attachment.id)) {
        seen.add(attachment.id);
        selected.push(attachment);
      }
    }
    return selected;
  }, [items, healthById, cleanOrphans, cleanVoided, cleanMissingBody]);

  const runCleanup = async () => {
    if (cleanupCandidates.length === 0) return;
    setCleanupBusy(true);
    try {
      let removed = 0;
      await store.runInAuditBatch(`清理 ${cleanupCandidates.length} 个无效附件`, async (transactionStore) => {
        for (const attachment of cleanupCandidates) {
          const latest = await transactionStore.attachments.get(attachment.id);
          if (latest && !latest.isDeleted) {
            await transactionStore.attachments.remove(latest.id, latest.version);
            removed += 1;
          }
        }
      }, 'bulk_update');
      await reconcileAttachmentStorage(store);
      await refreshStates();
      setCleanupOpen(false);
      setMessageTone('positive');
      setMessage(`已清理 ${removed} 个无效附件记录，无引用正文已转入本机回收区。`);
      onChanged();
    } catch (error) {
      setMessageTone('negative');
      setMessage(`清理失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCleanupBusy(false);
    }
  };

  const runPurgeLocalTrash = async () => {
    setCleanupBusy(true);
    try {
      const result = await purgeLocalAttachmentTrash(store);
      await refreshStates();
      setMessageTone('positive');
      setMessage(result.count > 0
        ? `已清空本机回收区：移除 ${result.count} 个缓存文件，释放 ${formatAttachmentSize(result.freedBytes)}。`
        : '本机回收区已是空的。');
    } catch (error) {
      setMessageTone('negative');
      setMessage(`清空回收区失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCleanupBusy(false);
    }
  };

  const fetchBody = async (attachment: Attachment) => {
    setFetching(attachment.id);
    setMessage('');
    try {
      if (preview) {
        if (!downloadPreviewAttachment) throw new Error('当前预览不支持下载附件');
        const file = await downloadPreviewAttachment(attachment.sha256);
        const url = URL.createObjectURL(file.blob);
        try {
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = file.fileName || attachment.fileName;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
        } finally {
          URL.revokeObjectURL(url);
        }
        setMessageTone('positive');
        setMessage(`已下载 ${file.fileName || attachment.fileName}`);
        return;
      }
      await ensureAttachmentBlobAvailable(store, {
        sha256: attachment.sha256,
        sizeBytes: attachment.sizeBytes,
        mimeType: attachment.mimeType || 'application/octet-stream',
      });
      await refreshStates();
      setMessageTone('positive');
      setMessage(`已取回 ${attachment.fileName}`);
    } catch (error) {
      setMessageTone('negative');
      setMessage(`取回失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setFetching('');
    }
  };

  const q = norm(query);
  const visible = useMemo(() => items.filter((item) => {
    if (filter !== 'all' && !(healthById[item.id] ?? []).includes(filter)) return false;
    if (!q) return true;
    const target = targets[item.id];
    const roleText = attachmentRoleLabel(item.role) ?? '';
    const hay = `${item.fileName} ${item.note ?? ''} ${roleText} ${item.entityType} ${item.entityId} ${item.mimeType ?? ''} ${item.sha256} ${target?.searchText ?? ''}`;
    return hay.toLowerCase().includes(q);
  }), [items, filter, healthById, q, targets]);

  const filterButtons: Array<{ id: AttachmentFilter; label: string; count?: number }> = [
    { id: 'all', label: '全部', count: items.length },
    { id: 'orphan', label: '关联失效', count: counts.orphan },
    { id: 'voided', label: '已作废', count: counts.voided },
    ...(!preview ? [{ id: 'missing_body' as const, label: '正文缺失', count: counts.missingBody }] : []),
  ];

  const cleanupBadgeCount = counts.orphan + counts.voided + counts.missingBody + (trashSummary.count > 0 ? 1 : 0);

  return (
    <>
    <div className="zc-card">
      <div className="zc-manage-toolbar" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 'var(--fs-title)', fontWeight: 'var(--fw-bold)' }}>
            附件
            <span style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-tertiary)', marginLeft: 8, fontWeight: 'var(--fw-medium)' }}>{items.length}</span>
          </div>
          <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 3 }}>
            点击关联记录可直达原流水或物品；支持重命名、补备注，以及按类型清理无效附件。
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <input
            aria-label="搜索附件"
            className="zc-input"
            style={{ width: 240 }}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索文件名、商户、物品、日期"
          />
          {!preview && (
            <button
              type="button"
              className="zc-btn"
              onClick={openCleanupModal}
              style={{
                minHeight: 36,
                borderColor: cleanupBadgeCount > 0 ? 'var(--accent)' : undefined,
                color: cleanupBadgeCount > 0 ? 'var(--accent)' : undefined,
              }}
            >
              清理无效附件{counts.orphan + counts.voided + counts.missingBody > 0 ? ` (${counts.orphan + counts.voided + counts.missingBody})` : ''}
            </button>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 12 }}>
        {filterButtons.map((btn) => {
          const active = filter === btn.id;
          return (
            <button
              key={btn.id}
              type="button"
              onClick={() => setFilter(btn.id)}
              style={{
                border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                background: active ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text-secondary)',
                borderRadius: 'var(--r-sm)',
                padding: '4px 10px',
                fontSize: 'var(--fs-caption)',
                fontWeight: active ? 'var(--fw-semibold)' : 'var(--fw-medium)',
                cursor: 'pointer',
              }}
            >
              {btn.label}
              {btn.count !== undefined && <span style={{ marginLeft: 5, opacity: 0.78 }}>{btn.count}</span>}
            </button>
          );
        })}
        {!preview && trashSummary.count > 0 && (
          <span style={{ marginLeft: 'auto', fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)' }}>
            本机回收区：{trashSummary.count} 个文件（{formatAttachmentSize(trashSummary.totalBytes)}）
          </span>
        )}
      </div>

      {message && (
        <div style={{ marginBottom: 10, fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)', color: messageTone === 'negative' ? 'var(--negative)' : 'var(--positive)' }}>
          {message}
        </div>
      )}

      <div className="zc-scroll-x">
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={thStyle}>文件</th>
              <th style={thStyle}>关联对象</th>
              <th style={thStyle}>本机 / 副本</th>
              <th style={thStyle}></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((attachment) => {
              const local = localStates[attachment.sha256] ?? 'missing';
              const remote = replicas.filter((row) => row.sha256 === attachment.sha256);
              const target = targets[attachment.id];
              const issues = healthById[attachment.id] ?? [];
              const roleLabel = attachmentRoleLabel(attachment.role);
              const kind = attachmentPreviewKind(attachment);
              const dateLabel = formatAttachmentDate(attachment.createdAt || attachment.updatedAt);

              return (
                <tr key={attachment.id}>
                  <td style={tdStyle}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 220 }}>
                      {!preview && local === 'ready' && kind === 'image' ? (
                        <AttachmentPreview
                          attachment={attachment}
                          interactive
                          alt={attachment.fileName}
                          style={{ width: 44, height: 44, objectFit: 'cover', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', flexShrink: 0 }}
                        />
                      ) : (
                        <div
                          style={{
                            width: 44,
                            height: 44,
                            borderRadius: 'var(--r-sm)',
                            border: '1px solid var(--border)',
                            background: 'var(--surface-2)',
                            color: 'var(--text-tertiary)',
                            display: 'grid',
                            placeItems: 'center',
                            fontSize: 'var(--fs-meta)',
                            fontWeight: 'var(--fw-semibold)',
                            flexShrink: 0,
                          }}
                        >
                          {kind === 'pdf' ? 'PDF' : kind === 'image' ? '图' : '文件'}
                        </div>
                      )}
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <b style={{ wordBreak: 'break-all' }} title={`SHA-256: ${attachment.sha256}`}>{attachment.fileName}</b>
                          {roleLabel && <span style={badgeStyle('neutral')}>{roleLabel}</span>}
                        </div>
                        <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 3 }}>
                          {[dateLabel, formatAttachmentSize(attachment.sizeBytes), attachment.note].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                    </div>
                  </td>

                  <td style={tdStyle}>
                    {target ? (
                      <div style={{ minWidth: 200 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={badgeStyle(target.status === 'missing' ? 'danger' : target.status === 'voided' ? 'warning' : 'neutral')}>
                            {target.typeLabel}
                          </span>
                          {target.status === 'voided' && <span style={badgeStyle('warning')}>已作废</span>}
                          {target.status === 'missing' && <span style={badgeStyle('danger')}>关联已失效</span>}
                        </div>
                        <div style={{ marginTop: 4 }}>
                          {target.navTarget && target.status !== 'missing' ? (
                            <button
                              type="button"
                              onClick={() => navigateTo(target.navTarget!)}
                              style={{
                                border: 'none',
                                background: 'transparent',
                                padding: 0,
                                color: 'var(--accent)',
                                font: 'inherit',
                                fontWeight: 'var(--fw-medium)',
                                textAlign: 'left',
                                cursor: 'pointer',
                                textDecoration: 'underline',
                                textUnderlineOffset: 3,
                              }}
                            >
                              {target.title}
                            </button>
                          ) : (
                            <span style={{ color: target.status === 'missing' ? 'var(--negative)' : 'var(--text-primary)', fontWeight: 'var(--fw-medium)' }}>
                              {target.title}
                            </span>
                          )}
                        </div>
                        {target.subtitle && (
                          <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 2 }}>
                            {target.subtitle}
                          </div>
                        )}
                      </div>
                    ) : (
                      <span style={{ color: 'var(--text-tertiary)' }}>{attachment.entityType} · {attachment.entityId.slice(0, 8)}</span>
                    )}
                  </td>

                  <td style={{ ...tdStyle, fontSize: 'var(--fs-meta)', maxWidth: 220 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ color: preview ? 'var(--text-tertiary)' : local === 'ready' ? 'var(--positive)' : local === 'trash' ? 'var(--accent)' : 'var(--negative)', fontWeight: 'var(--fw-bold)' }}>
                        {preview ? '预览模式' : local === 'ready' ? '本机可用' : local === 'trash' ? '本机回收区' : '按需下载'}
                      </span>
                      {issues.includes('missing_body') && <span style={badgeStyle('danger')}>正文缺失</span>}
                    </div>
                    <div style={{ color: 'var(--text-secondary)', marginTop: 3 }}>
                      {preview
                        ? '预览不显示同步状态'
                        : remote.length
                          ? remote.map((row) => `${profileNames[row.profileId] ?? row.profileId.slice(0, 8)}：${replicaStateLabel(row.state)}`).join(' · ')
                          : '尚未同步'}
                    </div>
                  </td>

                  <td style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <AttachmentOpenButton attachment={attachment} style={{ marginRight: 6 }} />
                    {!preview && (
                      <button
                        type="button"
                        onClick={() => openEditModal(attachment)}
                        style={{ border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)', minHeight: 34, padding: '6px 10px', cursor: 'pointer', marginRight: 6 }}
                      >
                        重命名
                      </button>
                    )}
                    {local !== 'ready' && (
                      <button
                        type="button"
                        disabled={fetching === attachment.id}
                        onClick={() => void fetchBody(attachment)}
                        style={{ border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)', minHeight: 34, padding: '6px 10px', cursor: 'pointer', marginRight: 6 }}
                      >
                        {fetching === attachment.id ? (preview ? '下载中…' : '取回中…') : (preview ? '下载' : '取回正文')}
                      </button>
                    )}
                    {!preview && (
                      <button
                        type="button"
                        onClick={() => setDeleting(attachment)}
                        style={{ border: '1px solid var(--negative)', background: 'transparent', color: 'var(--negative)', minHeight: 34, padding: '6px 10px', cursor: 'pointer' }}
                      >
                        删除
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {visible.length === 0 && (
              <tr>
                <td style={{ ...tdStyle, color: 'var(--text-tertiary)' }} colSpan={4}>没有匹配的附件</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>

      {deleting && (
        <ConfirmDialog
          title="删除附件"
          confirmLabel="删除"
          cancelLabel="取消"
          tone="danger"
          onCancel={() => setDeleting(null)}
          onConfirm={async () => { await onDelete(deleting); setDeleting(null); }}
        >
          将同时移除附件记录并将无引用正文移入本机回收区，操作会写入历史。确定删除“{deleting.fileName}”？
        </ConfirmDialog>
      )}

      {editing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="编辑附件信息"
          style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.45)', display: 'grid', placeItems: 'center', zIndex: 1200, padding: 16 }}
          onClick={() => !editBusy && setEditing(null)}
        >
          <div
            style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', padding: 22, width: 'min(480px, 100%)', maxHeight: '90vh', overflowY: 'auto', boxShadow: 'var(--shadow-lg)' }}
            onClick={(event) => event.stopPropagation()}
          >
            <div style={{ fontSize: 'var(--fs-title)', fontWeight: 'var(--fw-bold)', marginBottom: 12 }}>编辑附件信息</div>
            <div style={{ display: 'grid', gap: 12 }}>
              <label style={{ display: 'grid', gap: 6 }}>
                <span style={{ fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)' }}>文件名</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="zc-input"
                    style={{ flex: 1 }}
                    value={editFileName}
                    onChange={(event) => setEditFileName(event.target.value)}
                    placeholder="输入易于辨认的文件名"
                  />
                  <button type="button" className="zc-btn" onClick={applySuggestedName} title="根据关联对象生成建议文件名">
                    建议名称
                  </button>
                </div>
              </label>

              <label style={{ display: 'grid', gap: 6 }}>
                <span style={{ fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)' }}>用途标签</span>
                <select
                  className="zc-input"
                  value={editRole}
                  onChange={(event) => setEditRole(event.target.value as '' | NonNullable<Attachment['role']>)}
                >
                  {ROLE_OPTIONS.map((opt) => (
                    <option key={opt.value || 'none'} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'grid', gap: 6 }}>
                <span style={{ fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)' }}>备注</span>
                <input
                  className="zc-input"
                  value={editNote}
                  onChange={(event) => setEditNote(event.target.value)}
                  placeholder="可选，例如：京东电子发票 / 保修到 2028 年"
                />
              </label>

              <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)' }}>
                SHA-256：{editing.sha256.slice(0, 24)}…（仅修改元数据，不影响文件正文和同步去重）
              </div>
              {editError && <div style={{ color: 'var(--negative)', fontSize: 'var(--fs-caption)' }}>{editError}</div>}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="zc-btn" disabled={editBusy} onClick={() => setEditing(null)}>取消</button>
              <button type="button" className="zc-btn zc-btn-primary" disabled={editBusy} onClick={() => void saveEdit()}>
                {editBusy ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {cleanupOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="清理无效附件"
          style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.45)', display: 'grid', placeItems: 'center', zIndex: 1200, padding: 16 }}
          onClick={() => !cleanupBusy && setCleanupOpen(false)}
        >
          <div
            style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', padding: 22, width: 'min(540px, 100%)', maxHeight: '90vh', overflowY: 'auto', boxShadow: 'var(--shadow-lg)' }}
            onClick={(event) => event.stopPropagation()}
          >
            <div style={{ fontSize: 'var(--fs-title)', fontWeight: 'var(--fw-bold)' }}>清理无效附件</div>
            <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 4, marginBottom: 14 }}>
              勾选需要移除的账本附件记录；若同一份正文仍被其他有效记录引用，正文会自动保留。
            </div>

            <div style={{ display: 'grid', gap: 10 }}>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: 10, border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: counts.orphan > 0 ? 'pointer' : 'default', opacity: counts.orphan > 0 ? 1 : 0.6 }}>
                <input type="checkbox" checked={cleanOrphans} disabled={counts.orphan === 0 || cleanupBusy} onChange={(event) => setCleanOrphans(event.target.checked)} style={{ marginTop: 3 }} />
                <div>
                  <div style={{ fontWeight: 'var(--fw-semibold)' }}>关联已失效的孤立附件（{counts.orphan} 个）</div>
                  <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 2 }}>关联的流水、物品或其他记录已不存在，建议清理。</div>
                </div>
              </label>

              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: 10, border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: counts.voided > 0 ? 'pointer' : 'default', opacity: counts.voided > 0 ? 1 : 0.6 }}>
                <input type="checkbox" checked={cleanVoided} disabled={counts.voided === 0 || cleanupBusy} onChange={(event) => setCleanVoided(event.target.checked)} style={{ marginTop: 3 }} />
                <div>
                  <div style={{ fontWeight: 'var(--fw-semibold)' }}>已作废记录的附件（{counts.voided} 个）</div>
                  <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 2 }}>关联流水或转换链路已作废。清理后若日后恢复该记录，凭证不会随之恢复。</div>
                </div>
              </label>

              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: 10, border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: counts.missingBody > 0 ? 'pointer' : 'default', opacity: counts.missingBody > 0 ? 1 : 0.6 }}>
                <input type="checkbox" checked={cleanMissingBody} disabled={counts.missingBody === 0 || cleanupBusy} onChange={(event) => setCleanMissingBody(event.target.checked)} style={{ marginTop: 3 }} />
                <div>
                  <div style={{ fontWeight: 'var(--fw-semibold)' }}>正文彻底丢失的空壳记录（{counts.missingBody} 个）</div>
                  <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 2 }}>本机不存在且已配置同步服务器也无可用副本，无法打开或下载。</div>
                </div>
              </label>
            </div>

            <div style={{ marginTop: 14, padding: 12, borderRadius: 'var(--r-sm)', background: 'var(--surface-2)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-semibold)' }}>
                  本机回收区：{trashSummary.count} 个文件 · {formatAttachmentSize(trashSummary.totalBytes)}
                </div>
                <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 2 }}>
                  仅清理本机已无引用的缓存正文，不修改账本记录，也不影响服务器副本。
                </div>
              </div>
              <button
                type="button"
                className="zc-btn"
                disabled={cleanupBusy || trashSummary.count === 0}
                onClick={() => void runPurgeLocalTrash()}
              >
                立即清空回收区
              </button>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="zc-btn" disabled={cleanupBusy} onClick={() => setCleanupOpen(false)}>关闭</button>
              <button
                type="button"
                className="zc-btn"
                disabled={cleanupBusy || cleanupCandidates.length === 0}
                onClick={() => void runCleanup()}
                style={{ borderColor: 'var(--negative)', color: 'var(--negative)' }}
              >
                {cleanupBusy ? '清理中…' : `清理所选附件 (${cleanupCandidates.length})`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export { ATTACHMENT_ROLE_LABELS };
