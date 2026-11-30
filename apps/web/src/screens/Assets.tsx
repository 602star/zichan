import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { D, isLegacyExternalAccount, type Account } from '@zichan/core';
import type { AccountBalanceAggregateRow } from '@zichan/db';
import { useStore } from '../db/store.js';
import { useSnapshot } from '../db/snapshot.js';
import { buildConvert } from '../selectors/convert.js';
import { baseAsset } from '../db/derive.js';
import { num, signedMoney } from '../format.js';
import { navigateTo, useScreenTarget } from '../screen-target.js';
import { CardAlert, CardEmpty, CardFact, CardMetric } from '../ui/Card.js';
import { useCompactView } from '../ui/useCompactView.js';
import { MobilePageHeader, TaskList, useMobileSection } from '../ui/MobilePage.js';
import { useTabSet } from '../ui/useTabSet.js';
import { hasMobileDialog } from '../ui/mobile-dialog-history.js';
import { AccountSetupPanel } from '../ui/AccountSetupPanel.js';

const Fixed = lazy(() => import('./Fixed.js').then((module) => ({ default: module.Fixed })));
const Transactions = lazy(() => import('./Transactions.js').then((module) => ({ default: module.Transactions })));
const TABS = ['overview', 'accounts', 'holdings', 'items'] as const;
type AssetTab = typeof TABS[number];

export function Assets() {
  const compact = useCompactView();
  const { store, rev, bump, preview } = useStore();
  const snap = useSnapshot('convert');
  const target = useScreenTarget('assets');
  const [view, open, back] = useMobileSection('assets');
  const [editingAccount, setEditingAccount] = useState<Account | 'new' | null>(null);
  const [tab, setTabState] = useState<AssetTab>(() => typeof window !== 'undefined' && TABS.includes(history.state?.zcAssetsTab) ? history.state.zcAssetsTab : compact ? 'accounts' : 'overview');
  const setTab = useCallback((next: AssetTab) => { setTabState(next); history.replaceState({ ...history.state, zcAssetsTab: next }, ''); }, []);
  const [balances, setBalances] = useState<AccountBalanceAggregateRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const visibleTabs = compact ? TABS.filter((id) => id !== 'overview') : TABS;
  const tabs = useTabSet(visibleTabs, tab, setTab);
  useEffect(() => { if (compact && tab === 'overview') setTab('accounts'); }, [compact, tab, setTab]);
  const conversion = useMemo(() => snap ? buildConvert(snap) : null, [snap]);
  useEffect(() => {
    const restore = () => { if (!hasMobileDialog() && history.state?.zcScreen === 'assets' && TABS.includes(history.state?.zcAssetsTab)) setTabState(history.state.zcAssetsTab); };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  useEffect(() => {
    if (target?.tab && TABS.includes(target.tab as AssetTab)) setTab(target.tab as AssetTab);
  }, [target, setTab]);
  useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    void store.accountBalanceAggregates().then((rows) => { if (active) setBalances(rows); })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : '余额读取失败，请重新打开资产页。'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [store, rev]);
  if (!snap || !conversion) return <p role="status" className="zc-loading-state">正在读取资产…</p>;
  const base = baseAsset(snap);
  const reportValue = (value: string) => `${num(value, base?.decimals ?? 2)} ${base?.code ?? ''}`.trim();
  const positions = conversion.groups.filter((group) => group.hasPosition && snap.assets.find((asset) => asset.id === group.assetId)?.type !== 'fiat');
  const account = view.startsWith('account:') ? snap.accounts.find((row) => row.id === view.slice(8)) : undefined;
  const holding = view.startsWith('holding:') ? conversion.groups.find((row) => row.assetId === view.slice(8)) : undefined;
  const accountRows = (id: string) => balances.filter((row) => row.accountId === id).map((row) => {
    const asset = snap.assets.find((a) => a.id === row.assetId);
    return { ...row, code: asset?.code ?? row.assetId, amount: row.amounts.reduce((total, amount) => total.plus(amount), D(0)), decimals: asset?.decimals ?? 8 };
  });
  if (editingAccount) {
    return (
      <div className="zc-mobile-task-page">
        <AccountSetupPanel
          key={editingAccount === 'new' ? 'new-asset-account' : editingAccount.id}
          store={store}
          assets={snap.assets}
          accounts={snap.accounts}
          setting={snap.setting}
          initial={editingAccount === 'new' ? undefined : editingAccount}
          onSaved={() => { setEditingAccount(null); bump(); }}
          onClose={() => setEditingAccount(null)}
        />
      </div>
    );
  }
  if (account) return <div className="zc-mobile-task-page">
    <MobilePageHeader title={account.name} onBack={back} backLabel="返回资产" />
    <section className="zc-paper-detail" aria-label="账户详情">
      <CardFact label="账户类型" value={({ bank: '银行', cash: '现金', exchange: '交易所', wallet: '钱包', credit_card: '信用卡', loan: '贷款', game_platform: '游戏平台', other: '其他' } as Record<string, string>)[account.kind] ?? '其他'} />
      {accountRows(account.id).map((row) => <CardFact key={row.assetId} label={row.code} tone={row.amount.lt(0) ? 'negative' : 'default'} value={`${num(row.amount, row.decimals)} ${row.code}`} />)}
      {!accountRows(account.id).length && <CardEmpty>{loading ? '正在读取余额…' : '此账户尚无余额记录。'}</CardEmpty>}
    </section>
    <TaskList label="账户操作" items={[
      { label: '查看账户流水与对账', note: '收支、转账、余额核对', onClick: () => navigateTo({ screen: 'transactions', tab: 'accounts', id: account.id }) },
      ...(!preview ? [{ label: '编辑账户资料', note: '名称、类型、期初余额与状态', onClick: () => setEditingAccount(account) }] : []),
    ]} />
  </div>;
  if (holding) return <div className="zc-mobile-task-page">
    <MobilePageHeader title={holding.assetCode} onBack={back} backLabel="返回持仓" />
    <section className="zc-paper-detail" aria-label="持仓详情">
      <CardFact label="持有数量" value={`${num(holding.holdings, holding.decimals)} ${holding.assetCode}`} />
      <CardFact label="折算现值" value={holding.value === null ? '缺少价格' : reportValue(holding.value)} />
      <CardFact label="持仓成本" value={holding.costTotal === null ? '成本尚未完整确认' : `${num(holding.costTotal, snap.assets.find((a) => a.id === holding.costCurrencyAssetId)?.decimals ?? 2)} ${snap.assets.find((a) => a.id === holding.costCurrencyAssetId)?.code ?? ''}`} />
      <CardFact label="浮动盈亏" value={holding.pnl === null ? '暂不可完整核算' : signedMoney(holding.pnl, base?.symbol, base?.decimals ?? 2)} />
      {(!holding.costBasisKnown || holding.value === null) && <CardAlert>价格或成本尚不完整。请补充价格，或在资产转换中核对期初持仓与成本。</CardAlert>}
    </section>
    <TaskList label="持仓操作" items={[
      { label: '转换与流水', onClick: () => navigateTo({ screen: 'convert', tab: 'activity', id: holding.assetId }) },
      ...(!preview ? [
        { label: '买入', onClick: () => navigateTo({ screen: 'convert', tab: 'buy', id: holding.assetId }) },
        { label: '卖出', onClick: () => navigateTo({ screen: 'convert', tab: 'sell', id: holding.assetId }) },
        { label: '补充价格', onClick: () => navigateTo({ screen: 'convert', tab: 'price', id: holding.assetId }) },
      ] : []),
    ]} />
  </div>;
  return <div className="zc-mobile-task-page">
    <div className="zc-tabs" role="tablist" aria-label="资产分类">{visibleTabs.map((id) => <button type="button" key={id} {...tabs.tabProps(id)} className={tab === id ? 'zc-tab is-active' : 'zc-tab'}>{({ overview: '总览', accounts: '账户', holdings: '持仓', items: '物品' })[id]}</button>)}</div>
    {error && <CardAlert tone="danger">{error}</CardAlert>}
    <div {...tabs.panelProps}>
      {tab === 'overview' && <div className="zc-asset-workspace">
        <div className="zc-card-band">
          <CardMetric label="已估值金融资产（含资金账户）" value={reportValue(conversion.groups.filter((group) => group.hasPosition && group.value !== null).reduce((total, group) => total.plus(group.value!), D(0)).toString())} />
          <CardMetric label="持仓资产" value={`${conversion.groups.filter((group) => group.hasPosition).length} 类`} />
          <CardMetric label="待补价格" value={`${conversion.groups.filter((group) => group.hasPosition && group.value === null).length} 类`} />
        </div>
        {conversion.groups.some((group) => group.hasPosition && group.value === null) && <CardAlert>部分资产缺少价格，未计入已估值金额。原币数量仍完整保留，请在持仓中补充价格。</CardAlert>}
        <section><h2 className="zc-section-title">持仓与资金 · 原币数量和估值</h2><div className="zc-card is-flush"><div className="zc-scroll-x"><table className="zc-workspace-table"><thead><tr><th>资产</th><th>原币数量</th><th>参考现值</th><th>成本依据</th></tr></thead><tbody>{conversion.groups.filter((group) => group.hasPosition).map((group) => <tr key={group.assetId}><td><button type="button" className="zc-workspace-link" onClick={() => open(`holding:${group.assetId}`)}>{group.assetCode}</button></td><td className="is-numeric">{num(group.holdings, group.decimals)} {group.assetCode}</td><td className="is-numeric">{group.value === null ? '缺少价格' : reportValue(group.value)}</td><td>{group.costBasisKnown ? '成本已知' : '成本尚未完整核对'}</td></tr>)}</tbody></table></div></div></section>
        <TaskList label="资产操作" items={[
          { label: '账户与核对', note: '按账户查看原币余额和分录', onClick: () => navigateTo({ screen: 'transactions', tab: 'accounts' }) },
          { label: '连续转换', note: '换汇、买卖、手续费和保留余额', onClick: () => navigateTo({ screen: 'convert' }) },
          { label: '物品与使用成本', note: '参考残值与金融资产估值分别查看', onClick: () => setTab('items') },
        ]} />
      </div>}
      {tab === 'accounts' && (compact ? (
        <Suspense fallback={<p role="status">正在读取账户…</p>}>
          <Transactions accountsOnly initialAccountId={target?.tab === 'accounts' ? target.id : undefined} />
        </Suspense>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {!preview && <button type="button" className="zc-btn zc-btn--primary" onClick={() => setEditingAccount('new')}>+ 添加账户</button>}
            <button type="button" className="zc-btn" onClick={() => navigateTo({ screen: 'transactions', tab: 'accounts' })}>默认收支与对账</button>
          </div>
          <TaskList label="账户列表" items={snap.accounts.filter((row) => !isLegacyExternalAccount(row)).map((row) => ({ label: row.name, note: accountRows(row.id).map((b) => `${num(b.amount, b.decimals)} ${b.code}`).join(' · ') || (loading ? '正在读取余额…' : '暂无余额'), onClick: () => open(`account:${row.id}`) }))} />
          {!snap.accounts.some((row) => !isLegacyExternalAccount(row)) && <CardEmpty>还没有自行管理的账户，可从添加账户开始。</CardEmpty>}
        </>
      ))}
      {tab === 'holdings' && (() => {
        const valuedTotal = positions.filter((group) => group.value !== null).reduce((sum, group) => sum.plus(group.value!), D(0));
        const missingPriceCount = positions.filter((group) => group.value === null).length;
        return (
          <>
            {compact && positions.length > 0 && (
              <div className="zc-holdings-summary">
                <div className="zc-holdings-summary-main">
                  <span className="zc-holdings-summary-label">
                    已估值持仓 · {positions.length} 类{missingPriceCount > 0 ? `（${missingPriceCount} 类待补价）` : ''}
                  </span>
                  <strong>{reportValue(valuedTotal.toString())}</strong>
                </div>
                <button type="button" className="zc-btn zc-btn--sm" onClick={() => navigateTo({ screen: 'convert' })}>买卖 / 换汇</button>
              </div>
            )}
            {compact ? <TaskList label="资产持仓" items={positions.map((group) => ({ label: group.assetCode, note: `${num(group.holdings, group.decimals)} ${group.assetCode}`, value: group.value === null ? '缺少价格' : reportValue(group.value), onClick: () => open(`holding:${group.assetId}`) }))} /> : <div className="zc-card is-flush"><div className="zc-scroll-x"><table className="zc-workspace-table"><thead><tr><th>资产</th><th>持有数量</th><th>参考现值</th><th>持仓成本</th></tr></thead><tbody>{positions.map((group) => <tr key={group.assetId}><td><button type="button" className="zc-workspace-link" onClick={() => open(`holding:${group.assetId}`)}>{group.assetCode}</button></td><td className="is-numeric">{num(group.holdings, group.decimals)} {group.assetCode}</td><td className="is-numeric">{group.value === null ? '缺少价格' : reportValue(group.value)}</td><td className="is-numeric">{group.costTotal === null ? '待核对' : `${num(group.costTotal, 8)} ${snap.assets.find((asset) => asset.id === group.costCurrencyAssetId)?.code ?? ''}`}</td></tr>)}</tbody></table></div></div>}
            {!positions.length && (
              <div className="zc-holdings-empty">
                <CardEmpty>尚无持仓，记录买入或换汇后会自动归入对应资产。</CardEmpty>
                {compact && <button type="button" className="zc-btn zc-btn--primary" onClick={() => navigateTo({ screen: 'convert' })}>前往买卖 / 换汇</button>}
              </div>
            )}
            {!compact && <TaskList label="转换入口" items={[{ label: '资产转换', note: '换汇、买卖及连续转换', onClick: () => navigateTo({ screen: 'convert' }) }]} />}
          </>
        );
      })()}
      {tab === 'items' && <Suspense fallback={<p role="status">正在读取物品…</p>}><Fixed navigationKey="assets" /></Suspense>}
    </div>
  </div>;
}
