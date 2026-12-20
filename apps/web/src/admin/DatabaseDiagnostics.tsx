/** Single database diagnostics surface; process readings live in MonitorPage. */
import { useEffect, useState, type ReactNode } from 'react';
import type { AdminClient } from './client.js';
import type { Overview, ResourcesPayload } from './types.js';
import { adminIdempotencyKey } from './idempotency.js';
import { UsageBar } from './MetricTile.js';
import { toneForRatio } from './metric-series.js';
import { Badge, Button, DataTable, InfoDisclosure, Loading, Notice, Panel, Stat, bytes, canWrite, message, muted, row, useActionError, usePolling, useResource, when } from './ui.js';

const ratioOf = (used: number | null | undefined, total: number | null | undefined) => used == null || !total ? null : used / total;

export function DatabaseDiagnostics({ client, role, onJob, paused = false, refreshTick = 0, onHeaderMeta }: { client: AdminClient; role: string; onJob: (id: string) => void; paused?: boolean; refreshTick?: number; onHeaderMeta?: (meta: ReactNode) => void }) {
  const writable = canWrite(role);
  const [tables, setTables] = useState<ResourcesPayload['tables']>();
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const actionError = useActionError();
  const resources = useResource(() => client.request<ResourcesPayload>('/resources'), []);
  const overview = useResource(() => client.request<Overview>('/overview'), []);
  usePolling(() => { resources.reload(); overview.reload(); }, 30000, !paused);
  useEffect(() => { if (refreshTick > 0) { resources.reload(); overview.reload(); } }, [refreshTick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    onHeaderMeta?.(<>
      <Badge tone={resources.stale ? 'warn' : 'muted'}>{resources.stale ? '数据过期' : resources.data ? '已更新' : '未采集'}</Badge>
      <span>{resources.data?.sampledAt ? new Date(resources.data.sampledAt).toLocaleTimeString('zh-CN', { hour12: false }) : '未采集'}</span>
      <InfoDisclosure label="口径与说明">
        <p>数据来自 SQLite 常量时间 PRAGMA 与数据卷文件统计，完整采样时间：{when(resources.data?.sampledAt)}。</p>
        <p>查询 P95、慢 SQL 和 BUSY / LOCKED 次数未接入统一 SQL 包装层，不用零代替未知。备份与恢复统一在“存储与备份”管理。</p>
        <p>「可回收空间」是 SQLite 已释放但未归还给操作系统的页，回收需停服后执行 VACUUM；监控日志库已开启 auto_vacuum=incremental 会在清理后自动渐进回收。</p>
      </InfoDisclosure>
    </>);
  }, [resources.data, resources.stale, onHeaderMeta]);
  const database = resources.data?.database;
  const obsDb = resources.data?.observabilityDatabase ?? null;
  const obsStorage = resources.data?.observabilityStorage;
  const walLimit = database?.journalSizeLimitBytes ?? 0;
  const wal = resources.data?.storage.walBytes ?? null;
  const walOver = wal !== null && walLimit > 0 && wal > walLimit;
  const walRatio = ratioOf(wal, walLimit);
  const obsWalLimit = obsDb?.journalSizeLimitBytes ?? 0;
  const obsWal = obsStorage?.walBytes ?? null;
  const obsWalRatio = ratioOf(obsWal, obsWalLimit);
  const scanTables = () => {
    setScanning(true); setScanError('');
    void client.request<ResourcesPayload>('/resources?tables=1').then((payload) => setTables(payload.tables ?? undefined)).catch((error) => setScanError(message(error))).finally(() => setScanning(false));
  };
  const analyze = () => {
    actionError.clear();
    void client.request<{ job: { jobId: string } }>('/database/analyze', {}, { idempotencyKey: adminIdempotencyKey('database-analyze') }).then((result) => onJob(result.job.jobId)).catch((error) => actionError.setError(message(error)));
  };
  const topTables = tables?.tables.slice(0, 8) ?? [];
  const totalScannedBytes = tables?.tables.reduce((sum, entry) => sum + entry.bytes, 0) ?? 0;
  return (<>
    <Loading loading={resources.loading} error={resources.error} stale={resources.stale} />
    {actionError.error ? <Notice tone="bad">{actionError.error}</Notice> : null}
    <div className="zc-admin-resource-workspace">
      <Panel title="主库状态（server.sqlite）"
        action={<div style={row}>
          <Button disabled={!writable} onClick={analyze}>重建查询计划统计</Button>
        </div>}>
        <div className="zc-admin-ops-band">
          <Stat label="文件大小" value={bytes(resources.data?.storage.databaseBytes)}
            hint={database ? `逻辑大小 ${bytes(database.logicalBytes)}（${database.pageCount} 页 × ${database.pageSize} B）` : undefined} />
          <Stat label="WAL 文件" tone={walOver ? 'warn' : undefined} value={bytes(wal)}
            hint={walLimit > 0 ? `上限 ${bytes(walLimit)}` : '未设置 journal_size_limit'} />
          <Stat label="可回收空间" tone={(database?.freelistRatio ?? 0) >= 0.25 ? 'warn' : undefined}
            value={database ? bytes(database.freelistBytes) : '暂无数据'}
            hint={database ? `空闲页占比 ${(database.freelistRatio * 100).toFixed(1)}%` : undefined} />
          <Stat label="查询计划统计" value={database ? `${database.analyzedTables} 张表` : '暂无数据'}
            hint={database?.analyzedAt ? `最近重建 ${when(database.analyzedAt)}` : '尚未执行过 ANALYZE'} />
        </div>
        <div className="zc-admin-monitor-grid">
          <div className="zc-admin-usage-list">
            <UsageBar
              label="主库 WAL 占用"
              detail={wal === null ? '暂无数据' : `${bytes(wal)} / ${walLimit > 0 ? bytes(walLimit) : '未设上限'}`}
              ratio={walRatio}
              tone={toneForRatio(walRatio, 0.75, 0.95)}
              statusText={walOver ? '超过上限' : '接近上限'}
              note={walLimit > 0 ? '超过上限通常意味着检查点尚未回收。' : undefined}
            />
            <UsageBar
              label="主库可回收页占比"
              detail={database ? `${bytes(database.freelistBytes)} / ${bytes(database.logicalBytes)}` : '暂无数据'}
              ratio={database ? database.freelistRatio : null}
              tone={toneForRatio(database ? database.freelistRatio : null, 0.25, 0.5)}
              statusText="建议停服 VACUUM"
            />
          </div>
          <dl className="zc-admin-ops-facts">
            <div><dt>日志与同步</dt><dd>{database ? `${database.journalMode} · synchronous=${database.synchronous} · auto_vacuum=${database.autoVacuum}` : '暂无数据'}</dd></div>
            <div><dt>缓存与映射</dt><dd>{database ? `${database.cacheSizeKiB ? `${database.cacheSizeKiB} KiB` : '默认'} · mmap ${database.mmapBytes > 0 ? bytes(database.mmapBytes) : '未启用'}` : '暂无数据'}</dd></div>
            <div><dt>写入等待 / 检查点</dt><dd>{database ? `${database.busyTimeoutMs} ms · ${database.walAutocheckpointPages} 页 · temp=${database.tempStore}` : '暂无数据'}</dd></div>
            <div><dt>最近完整性校验</dt><dd>{typeof overview.data?.snapshot.verification.database?.['checkedAt'] === 'string' ? `${when(String(overview.data.snapshot.verification.database['checkedAt']))}（${String(overview.data.snapshot.verification.database['result'] ?? '未知')}）` : '尚未执行'}</dd></div>
          </dl>
        </div>
        {walOver ? (
          <Notice tone="warn">WAL 文件（{bytes(wal)}）已超过配置上限（{bytes(walLimit)}）：通常意味着检查点没有完成，请确认没有长事务或长期只读连接占住快照。</Notice>
        ) : null}
      </Panel>

      {obsDb ? (
        <Panel title="监控日志库（observability.sqlite）" note="独立存放运行日志、同步事件与监控指标，与业务主库隔离写锁和默认备份，清理后自动渐进回收空间。">
          <div className="zc-admin-ops-band">
            <Stat label="文件大小" value={bytes(obsStorage?.databaseBytes ?? obsDb.logicalBytes)}
              hint={`逻辑大小 ${bytes(obsDb.logicalBytes)}（${obsDb.pageCount} 页 × ${obsDb.pageSize} B）`} />
            <Stat label="WAL 文件" value={bytes(obsWal)}
              hint={obsWalLimit > 0 ? `上限 ${bytes(obsWalLimit)}` : '未设置 journal_size_limit'} />
            <Stat label="可回收空间" value={bytes(obsDb.freelistBytes)}
              hint={`空闲页占比 ${(obsDb.freelistRatio * 100).toFixed(1)}%`} />
            <Stat label="查询计划统计" value={`${obsDb.analyzedTables} 张表`}
              hint={obsDb.analyzedAt ? `最近重建 ${when(obsDb.analyzedAt)}` : '尚未执行过 ANALYZE'} />
          </div>
          <div className="zc-admin-monitor-grid">
            <div className="zc-admin-usage-list">
              <UsageBar
                label="监控库 WAL 占用"
                detail={obsWal === null ? '暂无数据' : `${bytes(obsWal)} / ${obsWalLimit > 0 ? bytes(obsWalLimit) : '未设上限'}`}
                ratio={obsWalRatio}
                tone={toneForRatio(obsWalRatio, 0.75, 0.95)}
                statusText="接近上限"
              />
              <UsageBar
                label="监控库可回收页占比"
                detail={`${bytes(obsDb.freelistBytes)} / ${bytes(obsDb.logicalBytes)}`}
                ratio={obsDb.freelistRatio}
                tone={toneForRatio(obsDb.freelistRatio, 0.35, 0.6)}
                statusText="待渐进回收"
              />
            </div>
            <dl className="zc-admin-ops-facts">
              <div><dt>日志与同步</dt><dd>{obsDb.journalMode} · synchronous={obsDb.synchronous} · auto_vacuum={obsDb.autoVacuum}</dd></div>
              <div><dt>缓存与映射</dt><dd>{obsDb.cacheSizeKiB ? `${obsDb.cacheSizeKiB} KiB` : '默认'} · mmap {obsDb.mmapBytes > 0 ? bytes(obsDb.mmapBytes) : '未启用'}</dd></div>
              <div><dt>写入等待 / 检查点</dt><dd>{obsDb.busyTimeoutMs} ms · {obsDb.walAutocheckpointPages} 页 · temp={obsDb.tempStore}</dd></div>
              <div><dt>故障保护</dt><dd>损坏时自动隔离重建，不阻塞主服务启动</dd></div>
            </dl>
          </div>
        </Panel>
      ) : null}

      <Panel title="表与索引占用" note="这一项会扫描整库（含主库与监控日志库），因此按需执行，不随页面轮询。数据库越大耗时越长。"
        action={<div style={row}>
          <Button disabled={scanning} onClick={scanTables}>{scanning ? '扫描中…' : tables ? '重新扫描' : '扫描表占用'}</Button>
        </div>}>
        {scanError ? <Notice tone="bad">{scanError}</Notice> : null}
        {tables ? (
          <>
            <p style={muted}>扫描于 {when(tables.scannedAt)}，用时 {tables.durationMs} 毫秒；按占用降序显示（主库蓝色，监控库青绿）。</p>
            {topTables.length > 0 && totalScannedBytes > 0 ? (
              <div className="zc-admin-bar-list" role="list" aria-label="占用前八的表与索引">
                {topTables.map((entry) => {
                  const share = (entry.bytes / totalScannedBytes) * 100;
                  const isObs = entry.database === 'observability';
                  return (
                    <div key={`${entry.database ?? 'main'}:${entry.name}`} className="zc-admin-bar-row" role="listitem">
                      <div className="zc-admin-bar-row-head">
                        <span><code>{entry.name}</code> <Badge tone="muted">{isObs ? '监控库' : '主库'}</Badge></span>
                        <span className="zc-admin-usage-reading">{bytes(entry.bytes)} <b>{share.toFixed(1)}%</b></span>
                      </div>
                      <div className="zc-admin-usage-track">
                        <span style={{ width: `${Math.max(1, share)}%`, background: isObs ? 'var(--cat-2)' : 'var(--cat-1)' }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
            <DataTable
              columns={[
                { key: 'name', header: '名称', render: (entry) => <code style={{ fontSize: 'var(--fs-sm)' }}>{entry.name}</code> },
                { key: 'db', header: '所属库', render: (entry) => <Badge tone="muted">{entry.database === 'observability' ? '监控库' : '主库'}</Badge> },
                { key: 'kind', header: '类型', render: (entry) => <Badge tone={entry.kind === 'table' ? 'ok' : 'muted'}>{entry.kind === 'table' ? '表' : entry.kind === 'index' ? '索引' : '其他'}</Badge> },
                { key: 'size', header: '占用', render: (entry) => bytes(entry.bytes) },
                { key: 'pages', header: '页数', secondary: true, render: (entry) => String(entry.pages) },
                { key: 'rows', header: '行数', render: (entry) => entry.rowCount === null ? '—' : String(entry.rowCount) },
              ]}
              rows={tables.tables}
              rowKey={(entry) => `${entry.database ?? 'main'}:${entry.name}`}
              empty="没有读到任何表或索引。"
            />
            <p style={muted}>
              索引单独列出，因为它们常常比表本身更占空间；行数只对表统计，索引不重复计算。日志、指标分桶与诊断事件表存放在监控库，
              它们的保留策略可以在「系统设置」里调整。
            </p>
          </>
        ) : (
          <p style={muted}>
            尚未扫描。表级占用需要逐页统计整库（实测约 125 MiB 用时 250 毫秒，且会占用事件循环），
            所以它不在 30 秒轮询里；需要时点一次即可。
          </p>
        )}
      </Panel>
    </div>
  </>);
}
