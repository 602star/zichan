/** Storage and backups: physical usage, dual-DB breakdown, maintenance plan, records and drills. */
import { useState } from 'react';
import type { AdminClient } from './client.js';
import { adminIdempotencyKey } from './idempotency.js';
import { UsageBar } from './MetricTile.js';
import { toneForRatio } from './metric-series.js';
import { PageHeader, Badge, Button, ColumnPicker, DataTable, Field, InfoDisclosure, Loading, Notice, Pager, Panel, RefreshControls, Select, Stat, bytes, message, muted, row, useActionError, useCursorPager, useHiddenColumns, usePolling, useResource, when, canWrite } from './ui.js';
import { PageSizeSelect, listParamsQuery, readListParams, sortableHeader, type SortChoice } from './list-controls.js';
import type { BackupsPayload, SettingsPayload, Storage } from './types.js';

/** Sortable columns; only these have a server-side ordering behind them. */
const SORTS: SortChoice[] = [
  { key: 'created', label: '创建时间' },
  { key: 'status', label: '状态', first: 'asc' },
  { key: 'kind', label: '类型', first: 'asc' },
  { key: 'files', label: '文件数' },
  { key: 'size', label: '总大小' },
];

/** Optional columns, listed once so the picker and the table cannot disagree. */
const OPTIONAL_COLUMNS = [
  { key: 'files', header: '文件数', optional: true },
  { key: 'size', header: '总大小', optional: true },
  { key: 'retention', header: '保留清理', optional: true },
  { key: 'path', header: '位置', optional: true },
];

/** One line of the declared plan: the raw value plus how the page should show it. */
function planField(settings: SettingsPayload | undefined, name: string): { raw: string; display: string } {
  const field = settings?.settings.find((entry) => entry.name === name);
  if (!field) return { raw: '', display: '暂无数据' };
  const raw = String(field.value ?? '');
  const display = field.source === 'env' ? `${raw || '空'}（环境变量 ${field.envVar}）` : (raw || '未配置');
  return { raw, display };
}

export function StoragePage({ client, role, query, navigate, onJob }: {
  client: AdminClient; role: string; query: URLSearchParams; navigate: (to: string) => void; onJob: (jobId: string) => void;
}) {
  const writable = canWrite(role);
  const actionError = useActionError();
  const [paused, setPaused] = useState(false);
  const storage = useResource(() => client.request<Storage>('/storage'), []);
  const backupStatus = query.get('status') ?? '';
  const backupKind = query.get('kind') ?? '';
  const cursor = query.get('cursor') ?? '';
  const pager = useCursorPager({ query, path: '/storage', navigate });
  const listParams = readListParams(query, { sort: 'created', dir: 'desc', limit: 25 });
  const { hidden, toggle, reset } = useHiddenColumns('backups', OPTIONAL_COLUMNS);
  const backups = useResource(() => client.request<BackupsPayload>(
    `/backups?${listParamsQuery(listParams)}${backupStatus ? `&status=${backupStatus}` : ''}${backupKind ? `&kind=${backupKind}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : pager.page > 1 ? `&page=${pager.page}` : ''}`,
  ), [backupStatus, backupKind, cursor, pager.page, listParams.sort, listParams.direction, listParams.limit]);
  const settings = useResource(() => client.request<SettingsPayload>('/settings'), []);
  const composition = storage.data;
  const obsStorage = composition?.observabilityStorage;
  const appliedSort = backups.data?.sort ?? { key: listParams.sort, direction: listParams.direction };
  const sortHeader = (key: string, label: string) => sortableHeader(
    SORTS.find((entry) => entry.key === key) ?? { key, label },
    appliedSort.key,
    appliedSort.direction,
    (next) => pager.apply({ sort: next.sort, dir: next.dir, cursor: undefined }),
  );

  const autoPlan = planField(settings.data, 'backupAutoEnabled');
  const directory = planField(settings.data, 'backupDirectory');
  const windowLabel = planField(settings.data, 'backupWindow');
  const retentionPlan = planField(settings.data, 'backupRetentionCount');
  const intervalHours = planField(settings.data, 'backupIntervalHours');
  const autoEnabled = autoPlan.raw === 'on';
  const planIncomplete = autoEnabled && (!directory.raw || !windowLabel.raw);
  const reloadAll = () => { storage.reload(); backups.reload(); settings.reload(); };
  usePolling(backups.reload, 10_000, !paused);

  const summary = backups.data?.summary;
  const executor = backups.stale ? undefined : backups.data?.executor;
  const executorLabel = { unknown: '运行状态未知', offline: '心跳已失联', starting: '正在启动', disabled: '在线 · 自动备份未启用', waiting: '在线 · 等待执行', running: '正在备份', error: '执行异常', stopped: '执行器已停止' };
  const executorBad = Boolean(executor && ['offline', 'error', 'stopped'].includes(executor.status));

  const startJob = (type: 'storage.cleanup' | 'backup.verify' | 'restore.drill', recordId?: string) => {
    actionError.clear();
    void client.request<{ job: { jobId: string } }>('/jobs', { type, ...(recordId ? { recordId } : {}) }, { idempotencyKey: adminIdempotencyKey(`${type}-${recordId ?? 'all'}`) })
      .then((result) => onJob(result.job.jobId))
      .catch((error) => actionError.setError(message(error)));
  };

  // Disk & data directory breakdown
  const diskTotal = composition?.diskTotalBytes ?? null;
  const diskFree = composition?.diskFreeBytes ?? null;
  const diskUsed = diskTotal !== null && diskFree !== null ? Math.max(0, diskTotal - diskFree) : null;
  const diskUsedRatio = diskTotal && diskUsed !== null ? diskUsed / diskTotal : null;

  const mainDbTotal = (composition?.databaseBytes ?? 0) + (composition?.walBytes ?? 0) + (composition?.shmBytes ?? 0);
  const obsDbTotal = (obsStorage?.databaseBytes ?? 0) + (obsStorage?.walBytes ?? 0) + (obsStorage?.shmBytes ?? 0);
  const activeBlobBytes = composition?.objectBytes ?? 0;
  const tempBlobBytes = (composition?.trashBytes ?? 0) + (composition?.stagingBytes ?? 0) + (composition?.quarantineBytes ?? 0);
  const trackedBytes = mainDbTotal + obsDbTotal + activeBlobBytes + tempBlobBytes;
  const compositionBars = [
    { key: 'main-db', label: '主库（含 WAL）', bytes: mainDbTotal, color: 'var(--cat-1)', backup: '纳入' },
    { key: 'obs-db', label: '监控日志库（含 WAL）', bytes: obsDbTotal, color: 'var(--cat-2)', backup: '不纳入' },
    { key: 'objects', label: '有效附件', bytes: activeBlobBytes, color: 'var(--cat-3)', backup: '纳入' },
    { key: 'temp-blobs', label: '回收站 / 暂存 / 隔离区', bytes: tempBlobBytes, color: 'var(--cat-4)', backup: '纳入' },
  ];

  return (
    <>
      <PageHeader
        title="存储与备份"
        meta={<>
          <Badge tone={executorBad ? 'bad' : backups.stale ? 'warn' : 'muted'}>
            {executor ? executorLabel[executor.status] : '状态读取中'}
          </Badge>
          <InfoDisclosure label="备份范围与流程">
            <p>默认备份包含：业务主库（server.sqlite）、认证与托管密钥、有效附件、回收站、暂存上传与隔离区；<strong>默认不包含监控日志库（observability.sqlite）</strong>，以保持主库快照轻快，恢复后监控库会自动重建。</p>
            <p>备份与恢复由部署侧维护程序在服务停止时执行（停止服务 → 备份 → 校验 → 恢复启动）；后台只登记与展示结果，不提供浏览器下载整套服务器备份。</p>
            <p>恢复演练在隔离目录验证清单、数据库、附件引用及旧会话吊销；保留策略仅清理校验成功的历史备份，未通过校验的一律保留。手动清理命令：<code>{`npm run server:prune-backups -- --backup-dir <目录> --keep ${retentionPlan.raw || '3'} --dry-run`}</code></p>
          </InfoDisclosure>
        </>}
        actions={<>
          <RefreshControls onRefresh={reloadAll} paused={paused} onTogglePause={() => setPaused(!paused)} intervalLabel="10s" />
          {role === 'owner' ? <Button onClick={() => navigate('/settings?group=backup')}>配置备份计划</Button> : null}
        </>}
      />
      <Loading loading={storage.loading} error={storage.error} stale={storage.stale} />
      {actionError.error ? <Notice tone="bad">{actionError.error}</Notice> : null}

      <div className="zc-admin-resource-workspace">
        <Panel title="空间组成" action={<Button disabled={!writable} onClick={() => startJob('storage.cleanup')}>清理回收站与暂存</Button>}>
          <div className="zc-admin-usage-list">
            <UsageBar
              label="数据卷磁盘占用"
              detail={diskTotal !== null && diskUsed !== null ? `${bytes(diskUsed)} / ${bytes(diskTotal)}（可用 ${bytes(diskFree)}）` : '无法读取磁盘信息'}
              ratio={diskUsedRatio}
              tone={toneForRatio(diskUsedRatio, 0.75, 0.9)}
              statusText={diskUsedRatio !== null && diskUsedRatio >= 0.9 ? '空间告急' : '空间偏紧'}
            />
          </div>
          {trackedBytes > 0 ? (
            <div className="zc-admin-bar-list" role="list" aria-label="数据目录占用构成">
              {compositionBars.map((entry) => {
                const share = (entry.bytes / trackedBytes) * 100;
                return (
                  <div key={entry.key} className="zc-admin-bar-row" role="listitem">
                    <div className="zc-admin-bar-row-head">
                      <span>{entry.label} <Badge tone={entry.backup === '纳入' ? 'ok' : 'muted'}>{entry.backup === '纳入' ? '纳入备份' : '不纳入默认备份'}</Badge></span>
                      <span className="zc-admin-usage-reading">{bytes(entry.bytes)}<b>{share.toFixed(1)}%</b></span>
                    </div>
                    <div className="zc-admin-usage-track">
                      <span style={{ width: `${entry.bytes > 0 ? Math.max(1, share) : 0}%`, background: entry.color }} />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
          <DataTable
            columns={[
              { key: 'item', header: '项目', render: (entry) => entry.item },
              { key: 'size', header: '占用', render: (entry) => entry.size },
              { key: 'backup', header: '默认备份', render: (entry) => entry.backup === 'yes' ? <Badge tone="ok">纳入</Badge> : entry.backup === 'no' ? <Badge tone="muted">不纳入</Badge> : '—' },
              { key: 'detail', header: '说明', render: (entry) => entry.detail },
            ]}
            rows={[
              { item: '主库（server.sqlite）', size: bytes(composition?.databaseBytes), backup: 'yes', detail: `WAL ${bytes(composition?.walBytes)} · SHM ${bytes(composition?.shmBytes)}；账号、同步提交与审计` },
              { item: '监控日志库（observability.sqlite）', size: bytes(obsStorage?.databaseBytes), backup: 'no', detail: `WAL ${bytes(obsStorage?.walBytes)} · SHM ${bytes(obsStorage?.shmBytes)}；日志与指标，恢复后自动重建` },
              { item: '有效附件', size: bytes(composition?.objectBytes), backup: 'yes', detail: `对象 ${composition?.objectCount ?? 0} 个` },
              { item: '回收站', size: bytes(composition?.trashBytes), backup: 'yes', detail: `对象 ${composition?.trashCount ?? 0} 个；计入用户配额` },
              { item: '暂存上传', size: bytes(composition?.stagingBytes), backup: 'yes', detail: `上传 ${composition?.stagingCount ?? 0} 个；计入用户配额` },
              { item: '损坏附件隔离区', size: bytes(composition?.quarantineBytes), backup: 'yes', detail: '保留供排查与备份；占用物理磁盘空间' },
              { item: '备份目录', size: composition?.backupDirectory ?? '暂无数据', backup: 'none', detail: '由部署侧维护程序写入选定位置' },
            ]}
            rowKey={(entry) => entry.item}
            empty="暂无数据。"
          />
        </Panel>

        <Panel title="备份执行状态" action={<Button onClick={() => navigate('/storage?status=failed')}>查看失败记录</Button>}>
          <Loading loading={backups.loading} error={backups.error} stale={backups.stale} />
          <div className="zc-admin-ops-band">
            <Stat label="最近执行" value={!summary ? '状态未知' : !summary.lastAttempt ? '尚无执行记录' : summary.lastAttempt.status === 'failed' || summary.lastAttempt.verificationOk === false ? '失败或未通过' : '已完成'}
              tone={summary?.lastAttempt?.status === 'failed' || summary?.lastAttempt?.verificationOk === false ? 'bad' : undefined}
              hint={summary?.lastAttempt ? `${when(summary.lastAttempt.createdAt)} · ${summary.lastAttempt.errorMessage ?? summary.lastAttempt.recordId}` : '等待部署侧执行并登记'} />
            <Stat label="最近成功备份" value={!summary ? '状态未知' : summary.lastVerified ? '存在已校验备份' : summary.lastSuccess ? '尚未校验通过' : '尚无成功备份'}
              hint={summary?.lastVerified ? `${summary.lastVerified.recordId} · 最近校验 ${when(summary.lastVerified.verifiedAt)}` : summary?.lastSuccess ? `${summary.lastSuccess.recordId} · 创建于 ${when(summary.lastSuccess.createdAt)}` : '还原能力需通过演练验证'} />
            <Stat label="自动执行程序" value={executor ? executorLabel[executor.status] : '状态未知'}
              tone={executorBad ? 'bad' : undefined}
              hint={executor?.heartbeatAt ? `${executor.executorId ? `${executor.executorId} · ` : ''}心跳 ${when(executor.heartbeatAt)}` : '尚未收到执行器心跳'} />
            <Stat label="下一次执行" value={executor?.nextRunAt ? when(executor.nextRunAt) : '暂无计划时间'}
              hint={`时区：${executor?.timezone ?? '未知'} · 上次结果：${executor?.lastResult === 'completed' ? '备份与校验完成' : executor?.lastResult === 'failed' ? '失败' : executor?.lastResult === 'interrupted' ? '中断' : '无'}`} />
          </div>
          {executor?.error ? <Notice tone="warn">{executor.error}</Notice> : null}
          {planIncomplete ? <Notice tone="bad">已启用自动备份，但备份位置或维护窗口仍为空：请到「系统设置」补齐，否则计划无法执行。</Notice> : null}
          {autoEnabled && !summary?.lastVerified ? <Notice tone="warn">已启用自动备份，但还没有校验通过的备份记录：请确认部署侧程序正在运行。</Notice> : null}
        </Panel>

        <Panel title="备份记录">
          <div style={{ ...row, marginBottom: 10 }}>
            <Field label="状态">
              <Select value={backupStatus} onChange={(event) => pager.apply({ status: event.target.value || undefined, cursor: undefined })}>
                <option value="">全部</option>
                <option value="completed">已完成</option>
                <option value="failed">失败</option>
                <option value="planned">计划中</option>
              </Select>
            </Field>
            <Field label="类型">
              <Select value={backupKind} onChange={(event) => pager.apply({ kind: event.target.value || undefined, cursor: undefined })}>
                <option value="">全部</option>
                <option value="scheduled">计划备份</option>
                <option value="manual">手动备份</option>
                <option value="drill">恢复演练</option>
              </Select>
            </Field>
            <PageSizeSelect value={listParams.limit} onApply={(size) => pager.apply({ limit: String(size), cursor: undefined })} />
            <ColumnPicker columns={OPTIONAL_COLUMNS} hidden={hidden} onToggle={toggle} onReset={reset} />
          </div>
          <DataTable
            columns={[
              { key: 'record', header: '记录', render: (record) => <code style={{ fontSize: 'var(--fs-sm)' }}>{record.recordId}</code> },
              { key: 'status', header: '状态', ...sortHeader('status', '状态'), render: (record) => <Badge tone={record.status === 'failed' ? 'bad' : 'ok'}>{record.status === 'failed' ? '失败' : record.status === 'planned' ? '计划中' : '已完成'}</Badge> },
              { key: 'created', header: '创建时间', ...sortHeader('created', '创建时间'), render: (record) => when(record.createdAt) },
              { key: 'files', header: '文件数', secondary: true, optional: true, ...sortHeader('files', '文件数'), render: (record) => record.fileCount === undefined ? '暂无数据' : String(record.fileCount) },
              { key: 'size', header: '总大小', secondary: true, optional: true, ...sortHeader('size', '总大小'), render: (record) => bytes(record.totalBytes) },
              { key: 'kind', header: '类型', ...sortHeader('kind', '类型'), render: (record) => record.kind === 'scheduled' ? '计划备份' : record.kind === 'manual' ? '手动备份' : '恢复演练' },
              { key: 'verify', header: '校验状态', render: (record) => record.verification ? (record.verification['ok'] === false ? <Badge tone="bad">未通过</Badge> : <Badge tone="ok">通过</Badge>) : '尚未校验' },
              { key: 'drill', header: '恢复演练', render: (record) => record.drill ? (record.drill['ok'] === false ? <Badge tone="bad">未通过</Badge> : <Badge tone="ok">通过</Badge>) : '尚未演练' },
              {
                key: 'retention', header: '保留清理', secondary: true, optional: true, render: (record) => {
                  const retention = record.retention;
                  if (!retention) return '—';
                  if (retention['dryRun'] === true) return '预演（未删除）';
                  const removed = Array.isArray(retention['removed']) ? retention['removed'].length : 0;
                  const unverified = Number(retention['unverifiedCount'] ?? 0);
                  return `${removed ? `已清理 ${removed} 份` : '无需清理'}${unverified ? ` · 保留未通过校验 ${unverified} 份` : ''}`;
                },
              },
              { key: 'path', header: '位置', secondary: true, optional: true, render: (record) => record.outputPath ?? '暂无数据' },
              {
                key: 'actions', header: '操作', render: (record) => (
                  <div style={row}>
                    <Button disabled={role !== 'owner' || !writable} onClick={() => startJob('backup.verify', record.recordId)}>校验</Button>
                    <Button disabled={role !== 'owner' || !writable} onClick={() => startJob('restore.drill', record.recordId)}>恢复演练</Button>
                  </div>
                ),
              },
            ]}
            rows={backups.data?.backups ?? []}
            rowKey={(record) => record.recordId}
            hiddenColumns={hidden}
            empty="还没有备份记录。备份位置与维护窗口需要在部署侧配置后才能启用自动备份。"
          />
          <Pager
            page={pager.page}
            total={backups.data?.total}
            totalPages={backups.data?.totalPages}
            hasNext={Boolean(backups.data?.nextCursor)}
            hasPrevious={pager.hasPrevious}
            onNext={() => backups.data?.nextCursor && pager.next(backups.data.nextCursor)}
            onPrevious={pager.previous}
            onGoToPage={pager.goToPage}
          />
        </Panel>

        <div className="zc-admin-monitor-grid">
          <Panel title="维护计划">
            <dl className="zc-admin-ops-facts">
              <div><dt>自动备份计划</dt><dd>{!settings.data ? '状态未知' : planIncomplete ? '配置不完整' : autoEnabled ? '已配置启用' : '未启用'}</dd></div>
              <div><dt>备份位置</dt><dd>{directory.display}</dd></div>
              <div><dt>维护窗口</dt><dd>{windowLabel.display}</dd></div>
              <div><dt>保留份数 / 逾期告警</dt><dd>{retentionPlan.display} 份 · {intervalHours.raw === '0' ? '不检查逾期' : `超过 ${intervalHours.display} 小时告警`}</dd></div>
              <div><dt>最近成功 / 校验</dt><dd>{summary?.lastSuccess ? when(summary.lastSuccess.createdAt) : '无'} / {summary?.lastVerified ? when(summary.lastVerified.verifiedAt) : '无'}</dd></div>
            </dl>
            {summary?.lastRetention ? (
              <p style={muted}>
                最近保留清理：{when(summary.lastRetention.createdAt)} · {summary.lastRetention.note ?? '已执行'}
              </p>
            ) : null}
          </Panel>

          <Panel title="附件清理状态">
            <div className="zc-admin-ops-band">
              <Stat label="最近运行" value={when(composition?.cleanup.lastFinishedAt)} />
              <Stat label="结果" tone={composition?.cleanup.lastOk === false ? 'bad' : undefined}
                value={composition?.cleanup.lastOk === null || composition?.cleanup.lastOk === undefined ? '暂无数据' : composition.cleanup.lastOk ? '成功' : '失败'}
                hint={composition?.cleanup.lastError ?? undefined} />
              <Stat label="连续失败" tone={(composition?.cleanup.consecutiveFailures ?? 0) > 1 ? 'bad' : undefined}
                value={String(composition?.cleanup.consecutiveFailures ?? 0)} />
              <Stat label="释放空间" value={bytes(composition?.cleanup.lastFreedBytes)} hint={`对象 ${composition?.cleanup.lastRemovedObjects ?? 0} · 上传 ${composition?.cleanup.lastRemovedUploads ?? 0}`} />
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
