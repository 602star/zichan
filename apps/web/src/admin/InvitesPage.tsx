/** Registration policy and single-use invitations. */
import { useState } from 'react';
import type { AdminClient } from './client.js';
import { adminIdempotencyKey } from './idempotency.js';
import { PageHeader, Badge, Button, ColumnPicker, CopyValue, DataTable, Field, Loading, Notice, Pager, Panel, Select, Stat, TextInput, message, muted, row, useActionError, useCursorPager, useHiddenColumns, useResource, when, canWrite } from './ui.js';
import { PageSizeSelect, listParamsQuery, readListParams, sortableHeader, type SortChoice } from './list-controls.js';
import type { Invite, RegistrationGrowth } from './types.js';
import { TrendChart } from './chart.js';
import type { TrendPoint } from './trend.js';

/** Sortable columns of the invitation list; none of them is the invitation code itself. */
const SORTS: SortChoice[] = [
  { key: 'created', label: '创建时间' },
  { key: 'expires', label: '有效期至' },
  { key: 'state', label: '状态', first: 'asc' },
];

/** Optional columns, listed once so the picker and the table cannot disagree. */
const OPTIONAL_COLUMNS = [
  { key: 'created', header: '创建时间', optional: true },
  { key: 'used', header: '使用者', optional: true },
];

const stateOf = (invite: Invite): { label: string; tone: 'ok' | 'bad' | 'muted' } => {
  if (invite.usedBy) return { label: '已使用', tone: 'muted' };
  if (invite.disabled) return { label: '已撤销', tone: 'bad' };
  if (invite.expiresAt && Date.parse(invite.expiresAt) <= Date.now()) return { label: '已过期', tone: 'muted' };
  return { label: '可用', tone: 'ok' };
};

export function InvitesPage({ client, role, query, navigate }: { client: AdminClient; role: string; query: URLSearchParams; navigate: (to: string) => void }) {
  const writable = canWrite(role);
  const state = query.get('state') ?? '';
  const pager = useCursorPager({ query, path: '/invites', navigate });
  const cursor = pager.cursor;
  const listParams = readListParams(query, { sort: 'created', dir: 'desc', limit: 25 });
  const { hidden, toggle, reset } = useHiddenColumns('invites', OPTIONAL_COLUMNS);
  const [days, setDays] = useState('7');
  const range = query.get('growth') ?? '90d';
  const [issued, setIssued] = useState<Invite>();
  const [inviteEmailTo, setInviteEmailTo] = useState('');
  const [inviteEmailSending, setInviteEmailSending] = useState(false);
  const [inviteEmailResult, setInviteEmailResult] = useState<{ tone: 'info' | 'bad'; text: string } | null>(null);
  const [pendingMode, setPendingMode] = useState<string | null>(null);
  const [error, setError] = useState('');
  const actionError = useActionError();

  const mode = useResource(() => client.request<{ mode: string; sourceNodeId: string | null }>('/registration'), []);
  const growth = useResource(() => client.request<RegistrationGrowth>(`/registration/growth?range=${range}`), [range]);
  const invites = useResource(() => client.request<{ invites: Invite[]; nextCursor?: string; total?: number; totalPages?: number; sort?: { key: string; direction: string } }>(
    `/invites?${listParamsQuery(listParams)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : pager.page > 1 ? `&page=${pager.page}` : ''}${state ? `&state=${state}` : ''}`,
  ), [cursor, pager.page, state, listParams.sort, listParams.direction, listParams.limit]);

  const update = pager.apply;
  // The sort the server actually used, which is not always the one that was asked for.
  const appliedSort = invites.data?.sort ?? { key: listParams.sort, direction: listParams.direction };
  // One spreadable value per column, so the clickable header and the announced sort state cannot
  // drift apart.
  const sortHeader = (key: string, label: string) => sortableHeader(
    SORTS.find((entry) => entry.key === key) ?? { key, label },
    appliedSort.key,
    appliedSort.direction,
    (next) => update({ sort: next.sort, dir: next.dir }),
  );

  const modeLabel = (value: string) => ({ invite: '仅邀请', open: '开放注册', closed: '关闭注册' })[value] ?? value;
  const setMode = (value: string): void => {
    actionError.clear();
    void client.request('/registration', { mode: value }, { idempotencyKey: adminIdempotencyKey(`registration-${value}`) })
      .then(() => { setPendingMode(null); mode.reload(); })
      .catch((caught) => actionError.setError(message(caught)));
  };

  if (mode.data?.sourceNodeId) return <>
    <PageHeader title="注册与邀请" description="同步组统一注册策略" />
    <Panel title="由主节点管理">
      <Notice>本站使用主节点的“{mode.data.mode}”注册策略。邀请码在主节点创建，
        组内任一网页注册都由主节点核销一次。请到主节点的“注册与邀请”页面管理。</Notice>
    </Panel>
  </>;

  const reloadAll = () => { mode.reload(); invites.reload(); growth.reload(); };

  return (
    <>
      <PageHeader title="注册与邀请" actions={<Button onClick={reloadAll}>刷新</Button>} />
      <div className="zc-admin-two-column">
      <Panel title="注册策略" note="新服务器默认仅邀请注册。关闭注册时，邀请码也不能注册。">
        <Loading loading={mode.loading} error={mode.error} />
        <div style={{ ...row, alignItems: 'flex-end' }}>
          <Field label="当前策略">
            <Select disabled={role !== 'owner' || !writable || !!mode.data?.sourceNodeId} value={pendingMode ?? mode.data?.mode ?? ''} onChange={(event) => {
              const next = event.target.value;
              setPendingMode(next === mode.data?.mode ? null : next);
            }}>
              <option value="invite">仅邀请</option>
              <option value="open">开放注册</option>
              <option value="closed">关闭注册</option>
            </Select>
          </Field>
          <span style={muted}>生效值直接来自服务器；切换后需确认保存才生效。</span>
        </div>
        {pendingMode ? (
          <Notice tone="warn">
            <div style={{ display: 'grid', gap: 8 }}>
              <span>即将把注册策略从「{modeLabel(mode.data?.mode ?? '')}」切换为「{modeLabel(pendingMode)}」。</span>
              <div style={row}>
                <Button variant="primary" onClick={() => setMode(pendingMode)}>确认切换</Button>
                <Button onClick={() => setPendingMode(null)}>取消</Button>
              </div>
            </div>
          </Notice>
        ) : null}
        {mode.data?.mode === 'closed' ? <Notice tone="warn">当前已关闭注册：即使持有邀请码也无法注册。</Notice> : null}
        {mode.data?.sourceNodeId ? <Notice tone="warn">注册策略和邀请码由同步组主节点统一管理。请在主节点创建邀请码；组内任一网页注册都使用同一个码，核销一次。</Notice> : null}
      </Panel>

      <Panel title="生成邀请码">
        <div style={{ ...row, alignItems: 'flex-end' }}>
          <Field label="有效期（1–30 天）"><TextInput value={days} inputMode="numeric" onChange={(event) => setDays(event.target.value)} style={{ width: 96, fontFamily: 'var(--font-numeric)', fontVariantNumeric: 'tabular-nums' }} /></Field>
          <Button variant="primary" disabled={!!mode.data?.sourceNodeId || !writable} onClick={() => {
            setError('');
            void client.request<{ invite: Invite }>('/invites', { days: Number(days) }, { idempotencyKey: adminIdempotencyKey('invite-create') })
              .then((result) => { setIssued(result.invite); invites.reload(); growth.reload(); })
              .catch((caught) => setError(message(caught)));
          }}>生成一次性邀请码</Button>
        </div>
        {issued ? (
          <Notice tone="warn">
            <div style={{ display: 'grid', gap: 8 }}>
              <div>
                <span>新邀请码（离开本页后仍可在列表中看到）：<code>{issued.code}</code></span>{' '}
                <CopyValue value={issued.code} />
              </div>
              {writable ? (
                <div style={{ ...row, alignItems: 'flex-end' }}>
                  <Field label="通过邮件发送给受邀人（可选）">
                    <TextInput value={inviteEmailTo} disabled={inviteEmailSending} placeholder="friend@example.com"
                      onChange={(event) => setInviteEmailTo(event.target.value)} />
                  </Field>
                  <Button disabled={inviteEmailSending || !inviteEmailTo.trim()} onClick={() => {
                    setInviteEmailSending(true);
                    setInviteEmailResult(null);
                    void client.request<{ ok: boolean; to: string }>('/email/send-invite', {
                      inviteCode: issued.code,
                      to: inviteEmailTo.trim(),
                      expiresAt: issued.expiresAt ? when(issued.expiresAt) : '长期有效',
                      serverUrl: window.location.origin,
                    }).then((res) => {
                      setInviteEmailResult({ tone: 'info', text: `邀请邮件已发送至 ${res.to}。` });
                      setInviteEmailTo('');
                    }).catch((caught) => {
                      setInviteEmailResult({ tone: 'bad', text: message(caught) });
                    }).finally(() => setInviteEmailSending(false));
                  }}>{inviteEmailSending ? '发送中…' : '发送邀请邮件'}</Button>
                </div>
              ) : null}
              {inviteEmailResult ? <Notice tone={inviteEmailResult.tone}>{inviteEmailResult.text}</Notice> : null}
            </div>
          </Notice>
        ) : null}
        {error ? <Notice tone="bad">{error}</Notice> : null}
      </Panel>

      </div>
      <Panel title="邀请列表">
        <div style={{ ...row, marginBottom: 10 }}>
          <Field label="状态">
            <Select value={state} onChange={(event) => update({ state: event.target.value })}>
              <option value="">全部</option>
              <option value="available">可用</option>
              <option value="used">已使用</option>
              <option value="revoked">已撤销</option>
              <option value="expired">已过期</option>
            </Select>
          </Field>
          <PageSizeSelect value={listParams.limit} onApply={(size) => update({ limit: String(size) })} />
          <ColumnPicker columns={OPTIONAL_COLUMNS} hidden={hidden} onToggle={toggle} onReset={reset} />
        </div>
        <Loading loading={invites.loading} error={invites.error} stale={invites.stale} loadedAt={invites.loadedAt} />
        <DataTable
          columns={[
            { key: 'code', header: '邀请码', render: (invite) => <span style={row}><code style={{ fontSize: 'var(--fs-sm)' }}>{invite.code}</code>{!invite.usedBy && !invite.disabled ? <CopyValue value={invite.code} /> : null}</span> },
            { key: 'state', header: '状态', ...sortHeader('state', '状态'), render: (invite) => { const value = stateOf(invite); return <Badge tone={value.tone}>{value.label}</Badge>; } },
            { key: 'created', header: '创建时间', secondary: true, optional: true, ...sortHeader('created', '创建时间'), render: (invite) => when(invite.createdAt) },
            { key: 'expires', header: '有效期至', ...sortHeader('expires', '有效期至'), render: (invite) => when(invite.expiresAt) },
            { key: 'used', header: '使用者', secondary: true, optional: true, render: (invite) => invite.usedBy ?? '—' },
            {
              key: 'actions', header: '操作', render: (invite) => (
                <Button
                  variant={invite.disabled ? 'default' : 'danger'}
                  disabled={Boolean(invite.usedBy) || Boolean(mode.data?.sourceNodeId)}
                  onClick={() => {
                    void client.request(`/invites/${encodeURIComponent(invite.code)}/disable`, { disabled: !invite.disabled }, { idempotencyKey: adminIdempotencyKey(`invite-${invite.code}-${invite.disabled ? 'enable' : 'disable'}`) })
                      .then(() => { invites.reload(); growth.reload(); })
                      .catch((caught) => actionError.setError(message(caught)));
                  }}
                >{invite.disabled ? '重新启用' : '撤销'}</Button>
              ),
            },
          ]}
          rows={invites.data?.invites ?? []}
          rowKey={(invite) => invite.code}
          hiddenColumns={hidden}
          empty="还没有邀请码。"
        />
        <Pager
          page={pager.page}
          total={invites.data?.total}
          totalPages={invites.data?.totalPages}
          hasNext={Boolean(invites.data?.nextCursor)}
          hasPrevious={pager.hasPrevious}
          onNext={() => { if (invites.data?.nextCursor) pager.next(invites.data.nextCursor); }}
          onPrevious={pager.previous}
          onGoToPage={pager.goToPage}
        />
      </Panel>
      <Panel
        title="注册与邀请增长"
        note="新账号按注册时间分桶；「来自邀请」是邀请码里记着这个账号的那部分。没有邀请码的账号不区分开放注册与部署创建的账号——数据里没有这个区别。"
        action={(
          <Field label="范围">
            <Select value={range} onChange={(event) => update({ growth: event.target.value })}>
              <option value="30d">近 30 天</option>
              <option value="90d">近 90 天</option>
              <option value="365d">近一年</option>
              <option value="all">全部</option>
            </Select>
          </Field>
        )}
      >
        <Loading loading={growth.loading} error={growth.error} stale={growth.stale} loadedAt={growth.loadedAt} />
        {growth.data ? (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
              <Stat label="新账号" value={String(growth.data.growth.totals.accounts)} hint={`${growth.data.growth.granularity === 'month' ? '按月' : '按日'}分桶，共 ${growth.data.growth.buckets.length} 个`} />
              <Stat label="其中来自邀请" value={String(growth.data.growth.totals.invited)} hint="通过邀请码注册" />
              <Stat label="无邀请码" value={String(growth.data.growth.totals.uninvited)} hint="开放注册或部署创建" />
              <Stat
                label="邀请码使用率"
                value={growth.data.attribution.totals.issued ? `${Math.round(growth.data.attribution.totals.used / growth.data.attribution.totals.issued * 100)}%` : '—'}
                hint={`累计发出 ${growth.data.attribution.totals.issued}，已用 ${growth.data.attribution.totals.used}`}
              />
            </div>
            <TrendChart
              points={growth.data.growth.buckets.map((bucket): TrendPoint => ({ at: bucket.at, value: bucket.accounts }))}
              label={`新账号趋势，${growth.data.range}`}
              formatValue={(value) => `${value} 个账号`}
              granularityNote={growth.data.granularity === 'month' ? '按自然月' : '按自然日'}
            />
            {growth.data.attribution.batches.length ? (
              <DataTable
                columns={[
                  { key: 'at', header: '发放日期', render: (batch) => batch.at },
                  { key: 'issued', header: '发出', render: (batch) => String(batch.issued) },
                  { key: 'used', header: '已用', render: (batch) => String(batch.used) },
                  {
                    key: 'rate',
                    header: '使用率',
                    secondary: true,
                    render: (batch) => (batch.issued ? `${Math.round(batch.used / batch.issued * 100)}%` : '—'),
                  },
                ]}
                rows={growth.data.attribution.batches.slice(0, 30)}
                rowKey={(batch) => batch.at}
                empty="这个范围内没有发出过邀请码。"
              />
            ) : null}
            <p style={muted}>
              邀请码状态汇总（全部历史）：可用 {growth.data.attribution.totals.available}、已用 {growth.data.attribution.totals.used}、
              已撤销 {growth.data.attribution.totals.revoked}、已过期 {growth.data.attribution.totals.expired}。
              上面按日期列出的是所选范围内发出的批次，最多 30 行。
            </p>
          </>
        ) : null}
      </Panel>

      {actionError.error ? <Notice tone="bad">{actionError.error}</Notice> : null}
    </>
  );
}
