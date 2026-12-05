import { CardAlert, CardFact, CardMetric } from '../ui/Card.js';
import { MobileDisclosure, MobilePageHeader, useMobileSection } from '../ui/MobilePage.js';
import { withCashflowPayee } from '../payee-recording.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCompactView } from '../ui/useCompactView.js';
import {
  localToday,
  D,
  formatGameAccountLabel,
  formatGameSeasonLabel,
  newId,
  type Game as GameEntity,
  type GameRecordType,
  type GameRecord,
  type GameSeason,
} from '@zichan/core';
import {
  deleteGameRecord,
  mergeMasterData,
  restoreDeletedGameRecord,
  saveGameRecordAggregate,
  type GameCashflowDraft,
  type SqlLedgerStore,
} from '@zichan/db';
import { useSnapshot } from '../db/snapshot.js';
import { useStore } from '../db/store.js';
import { EntityFormModal } from '../ui/EntityFormModal.js';
import { gameAccountForm, gameRecordForm, gameSeasonForm, type GameRecordFormValue } from '../forms.js';
import { ALL_GAME_RECORDS, UNASSIGNED_GAME_RECORDS, buildGameSeason } from '../selectors/game.js';
import { money, signedMoney, num } from '../format.js';
import { amountColor, tag as tagStyle } from '../ui/styles.js';
import { DateRangeBar, dateRangeValue, type DateRangeValue, type TimelineViewMode } from '../ui/DateRangeBar.js';
import { TimelineExplorer } from '../ui/TimelineExplorer.js';
import { useUndo } from '../ui/UndoToast.js';
import { CardHeader } from '../ui/CardHeader.js';
import { ConfirmDialog } from '../ui/ConfirmDialog.js';

const REC_LABEL: Record<GameRecordType, string> = {
  buy_currency: '游戏币买入', sell_currency: '游戏币卖出', produce: '游戏币产出', consume: '游戏币消耗',
  buy_equipment: '装备买入', sell_equipment: '装备卖出', buy_material: '材料买入', sell_material: '材料卖出',
  topup: '充值', season_pass: '月卡 / 战令', withdraw: '提现', fee: '手续费',
  account_cost: '账号成本', sell_account: '账号卖出', boosting_cost: '代练成本', boosting_income: '代练 / 带车收入',
  other_expense: '其他支出', other_income: '其他收入',
};

const REC_TYPE_GROUPS: { label: string; types: GameRecordType[] }[] = [
  { label: '通货流转', types: ['buy_currency', 'sell_currency', 'produce', 'consume'] },
  { label: '装备与材料', types: ['buy_equipment', 'sell_equipment', 'buy_material', 'sell_material'] },
  { label: '账号与服务', types: ['account_cost', 'sell_account', 'boosting_cost', 'boosting_income'] },
  { label: '充值与杂项', types: ['topup', 'season_pass', 'withdraw', 'fee', 'other_expense', 'other_income'] },
];

const EXPENSE_BADGE_TYPES = new Set<GameRecordType>([
  'buy_currency', 'buy_equipment', 'buy_material', 'topup', 'season_pass', 'account_cost', 'boosting_cost', 'other_expense',
]);

function recBadge(type: GameRecordType) {
  const base = { padding: '3px 9px', borderRadius: 'var(--r-sm)', fontSize: 'var(--fs-meta)', fontWeight: 'var(--fw-medium)', flexShrink: 0, whiteSpace: 'nowrap' } as const;
  if (EXPENSE_BADGE_TYPES.has(type)) return { ...base, background: 'var(--accent-soft)', color: 'var(--accent)' };
  if (type === 'fee') return { ...base, background: 'color-mix(in srgb, var(--negative) 13%, var(--surface))', color: 'var(--negative)' };
  if (type === 'produce' || type === 'consume') return { ...base, background: 'var(--surface-2)', color: 'var(--text-tertiary)' };
  return { ...base, background: 'color-mix(in srgb, var(--positive) 13%, var(--surface))', color: 'var(--positive)' };
}

function cashflowDraft(value: GameRecordFormValue, role: 'settlement' | 'fee', usesAccounts: boolean): GameCashflowDraft {
  const mode = role === 'settlement'
    ? value.settlementCashflowMode ?? 'record_only'
    : value.feeCashflowMode ?? 'record_only';
  const linkedTransactionId = role === 'settlement'
    ? value.settlementTransactionId
    : value.feeTransactionId;
  const categoryId = role === 'settlement' ? value.settlementCategoryId : value.feeCategoryId;
  const accountId = role === 'settlement' ? value.settlementAccountId : value.feeAccountId;
  const merchant = role === 'settlement' ? value.settlementMerchant : value.feeMerchant;
  const payeeId = role === 'settlement' ? value.settlementPayeeId : value.feePayeeId;
  return {
    mode,
    linkedTransactionId,
    createTransaction: mode === 'create_transaction' && categoryId
      ? { categoryId, accountId: usesAccounts ? accountId : undefined, merchant, payeeId, description: value.note }
      : undefined,
  };
}

export async function createGameWithDefaultSeason(
  store: SqlLedgerStore,
  rawName: string,
  startDate = localToday(),
): Promise<{ game: GameEntity; season: GameSeason }> {
  const name = rawName.trim();
  if (!name) throw new Error('请输入游戏名称');
  return store.runInAuditBatch(`创建游戏“${name}”和当前赛季`, async (transactionStore) => {
    const game = await transactionStore.games.put({
      id: newId(),
      createdAt: '',
      updatedAt: '',
      version: 1,
      isDeleted: false,
      name,
      enableSeason: true,
      isActive: true,
    });
    const season = await transactionStore.gameSeasons.put({
      id: newId(),
      createdAt: '',
      updatedAt: '',
      version: 1,
      isDeleted: false,
      gameId: game.id,
      name: '当前赛季',
      status: 'active',
      startDate,
    });
    return { game, season };
  });
}

async function createDefaultSeason(
  store: SqlLedgerStore,
  game: GameEntity,
  startDate = localToday(),
): Promise<GameSeason> {
  return store.runInAuditBatch(`为游戏“${game.name}”创建当前赛季`, (transactionStore) =>
    transactionStore.gameSeasons.put({
      id: newId(),
      createdAt: '',
      updatedAt: '',
      version: 1,
      isDeleted: false,
      gameId: game.id,
      name: '当前赛季',
      status: 'active',
      startDate,
    }));
}

function gameRecordEntity(value: GameRecordFormValue): GameRecord {
  const {
    itemTradeMode: _itemTradeMode,
    gameCurrencyChoice: _gameCurrencyChoice,
    priceKnowledge: _priceKnowledge,
    settlementCashflowMode: _settlementMode,
    settlementTransactionId: _settlementTransaction,
    settlementCategoryId: _settlementCategory,
    settlementAccountId: _settlementAccount,
    settlementMerchant: _settlementMerchant,
    settlementPayeeId: _settlementPayeeId,
    feeCashflowMode: _feeMode,
    feeTransactionId: _feeTransaction,
    feeCategoryId: _feeCategory,
    feeAccountId: _feeAccount,
    feeMerchant: _feeMerchant,
    feePayeeId: _feePayeeId,
    ...record
  } = value;
  return record;
}

export function Game() {
  const compactView = useCompactView();
  const [mobileView, openMobile, backMobile] = useMobileSection('game');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const snap = useSnapshot('game');
  const { store, bump } = useStore();
  const undo = useUndo(store, bump);
  const [gameId, setGameId] = useState<string | null>(null);
  const [seasonId, setSeasonId] = useState<string | null>(null);
  const [editRec, setEditRec] = useState<GameRecord | 'new' | null>(null);
  const [editSeason, setEditSeason] = useState<GameSeason | 'new' | null>(null);
  const [endingSeason, setEndingSeason] = useState<GameSeason | null>(null);
  const [mergingSeason, setMergingSeason] = useState<GameSeason | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [addAccount, setAddAccount] = useState(false);
  const [preferredAccountId, setPreferredAccountId] = useState<string>();
  const [saveNotice, setSaveNotice] = useState('');
  const [savedRecordId, setSavedRecordId] = useState<string | null>(null);
  const [view, setView] = useState<'overview' | TimelineViewMode>('overview');
  const [focusDate, setFocusDate] = useState(localToday);
  const [dateRange, setDateRange] = useState<DateRangeValue>(() => dateRangeValue('all'));
  const [serverFilter, setServerFilter] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [recordTypeFilter, setRecordTypeFilter] = useState<'all' | GameRecordType>('all');
  const [newGameName, setNewGameName] = useState('');
  const [creatingGame, setCreatingGame] = useState(false);
  const [createGameError, setCreateGameError] = useState('');
  const createGameFlight = useRef(false);
  const activeGames = snap?.games.filter((game) => !game.isDeleted && game.isActive !== false && !game.mergedIntoId) ?? [];
  const selectedGameId = activeGames.some((game) => game.id === gameId) ? gameId! : activeGames[0]?.id ?? '';
  const selectedGame = activeGames.find((game) => game.id === selectedGameId);
  const vm = useMemo(() => (snap && selectedGameId
    ? buildGameSeason(snap, selectedGameId, seasonId, { dateRange, serverName: serverFilter || undefined, accountId: accountFilter || undefined, recordType: recordTypeFilter })
    : null), [accountFilter, dateRange, recordTypeFilter, seasonId, selectedGameId, serverFilter, snap]);
  useEffect(() => {
    if (!savedRecordId) return;
    const row = document.getElementById(`game-record-${savedRecordId}`);
    if (row) { row.scrollIntoView({ block: 'nearest' }); setSavedRecordId(null); }
  }, [snap, savedRecordId]);
  if (!snap) return null;

  const startFirstGame = async () => {
    if (createGameFlight.current) return;
    createGameFlight.current = true;
    setCreatingGame(true);
    setCreateGameError('');
    try {
      const created = selectedGame
        ? { game: selectedGame, season: await createDefaultSeason(store, selectedGame) }
        : await createGameWithDefaultSeason(store, newGameName);
      setGameId(created.game.id);
      setSeasonId(created.season.id);
      bump();
    } catch (error) {
      setCreateGameError(error instanceof Error ? error.message : String(error));
    } finally {
      createGameFlight.current = false;
      setCreatingGame(false);
    }
  };

  if (!vm) {
    return (
      <div className="zc-card" style={{ maxWidth: 620, margin: '8vh auto 0' }}>
        <div style={{ fontSize: 'var(--fs-caption)', color: 'var(--accent)', fontWeight: 'var(--fw-medium)' }}>首次使用</div>
        <h2 style={{ margin: '8px 0 0', fontSize: 'var(--fs-display)' }}>{selectedGame ? '创建当前赛季' : '开始记录游戏'}</h2>
        <p style={{ margin: '10px 0 20px', color: 'var(--text-secondary)', fontSize: 'var(--fs-body)', lineHeight: 1.65 }}>
          {selectedGame
            ? `“${selectedGame.name}”还没有赛季。创建后即可直接添加记录，游戏账号仍可留空。`
            : '只需填写游戏名称。系统会同时创建一个从今天开始的“当前赛季”，游戏账号以后需要时再添加。'}
        </p>
        <form onSubmit={(event) => { event.preventDefault(); void startFirstGame(); }}>
          {!selectedGame && (
            <label style={{ display: 'block', fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)' }}>
              游戏名称
              <input
                autoFocus={!compactView}
                value={newGameName}
                onChange={(event) => setNewGameName(event.target.value)}
                placeholder="例如：最终幻想 XIV"
                className="zc-input"
                style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 7 }}
              />
            </label>
          )}
          {createGameError && <div role="alert" style={{ marginTop: 10, color: 'var(--negative)', fontSize: 'var(--fs-caption)' }}>{createGameError}</div>}
          <button
            type="submit"
            disabled={creatingGame || (!selectedGame && !newGameName.trim())}
            className="zc-btn zc-btn--primary"
            style={{ minHeight: 42, marginTop: 18, opacity: creatingGame || (!selectedGame && !newGameName.trim()) ? 0.55 : 1 }}
          >
            {creatingGame ? '正在创建…' : selectedGame ? '创建并进入' : '开始记录'}
          </button>
        </form>
      </div>
    );
  }
  const usesAccounts = (snap.setting?.ledgerMode ?? 'spending') !== 'spending';
  const accountOptions = snap.gameAccounts.filter((account) =>
    !account.isDeleted && !account.archivedAt && !account.mergedIntoId && account.gameId === selectedGameId);
  const filteredAccountOptions = serverFilter
    ? accountOptions.filter((account) => account.serverName?.trim() === serverFilter)
    : accountOptions;

  const detailRecord = mobileView.startsWith('record:') ? vm.records.find((row) => row.raw.id === mobileView.slice(7)) : undefined;
  const detailAssetCode = snap.assets.find((asset) => asset.id === detailRecord?.raw.settlementAssetId)?.code;
  const detailUnvalued = detailRecord?.nativeAmount === '—' || !!(detailAssetCode && vm.missingRateAssetCodes.includes(detailAssetCode));
  const openRecord = (record: GameRecord) => openMobile(`record:${record.id}`);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0 }}>
      {detailRecord ? <>
        <MobilePageHeader title="游戏记录" onBack={backMobile} backLabel="返回赛季" />
        <section className="zc-paper-detail">
          <h2>{detailRecord.item || REC_LABEL[detailRecord.type]}</h2>
          <CardFact label="日期" value={detailRecord.date} />
          <CardFact label="类型" value={REC_LABEL[detailRecord.type]} />
          <CardFact label="赛季" value={detailRecord.seasonName || '未指定'} />
          <CardFact label="游戏账号" value={detailRecord.acc || '未指定'} />
          <CardFact label={detailRecord.raw.gameCurrencyAmount ? '游戏币数量' : '原币收支'} value={detailRecord.raw.gameCurrencyAmount ? `${detailRecord.raw.gameCurrencyAmount} ${detailRecord.raw.gameCurrencyName || '游戏币'}` : detailRecord.nativeAmount} />
          <CardFact label="折算收支" value={detailUnvalued ? '尚未完整估值' : signedMoney(detailRecord.amountExact)} />
          {detailUnvalued && <CardAlert>此记录缺少价格或实际收支。请编辑记录补充当时汇率或结算金额；缺少币种折算率时，可在资料管理的价格标记中补录。</CardAlert>}
          {detailRecord.raw.note && <CardFact label="备注" value={detailRecord.raw.note} />}
        </section>
        <button type="button" className="zc-btn zc-btn--primary" onClick={() => setEditRec(detailRecord.raw)}>编辑游戏记录</button>
      </> : <>
      {vm.missingRateAssetCodes.length > 0 && (
        <div className="zc-alert" role="status">
          缺少 {vm.missingRateAssetCodes.join('、')} → {vm.reportCurrencyCode} 的价格标记；相关游戏记录未计入赛季汇总。请在“数据管理 → 价格标记”补录后重新查看。
        </div>
      )}
      <div className="zc-game-header" style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
        {activeGames.length > 1 ? (
          <select
            className="zc-select"
            aria-label="当前游戏"
            value={selectedGameId}
            onChange={(e) => { setGameId(e.target.value); setSeasonId(null); setServerFilter(''); setAccountFilter(''); setPreferredAccountId(undefined); }}
            style={{ width: 180, fontWeight: 'var(--fw-bold)', fontSize: 'var(--fs-title)' }}
          >
            {activeGames.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        ) : (
          <div style={{ fontSize: 'var(--fs-title)', fontWeight: 'var(--fw-bold)' }}>{vm.gameName}</div>
        )}
        {vm.gameTags && <span style={tagStyle}>{vm.gameTags}</span>}
        <span style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-secondary)' }}>账号 · {vm.accountNames}</span>
        <div style={{ flex: 1 }} />
        <div className="zc-game-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => setAddAccount(true)} className="zc-btn">+ 账号</button>
          <button onClick={() => setEditSeason('new')} className="zc-btn">+ 赛季</button>
          <button onClick={() => setEditRec('new')} className="zc-btn zc-btn--primary">+ 记录</button>
        </div>
      </div>

      <div className="zc-game-season-bar" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          aria-pressed={vm.activeId === ALL_GAME_RECORDS}
          onClick={() => setSeasonId(ALL_GAME_RECORDS)}
          className={`zc-btn${vm.activeId === ALL_GAME_RECORDS ? ' zc-btn--primary' : ''}`}
        >
          全部记录
        </button>
        <button
          type="button"
          aria-pressed={vm.activeId === UNASSIGNED_GAME_RECORDS}
          onClick={() => setSeasonId(UNASSIGNED_GAME_RECORDS)}
          className={`zc-btn${vm.activeId === UNASSIGNED_GAME_RECORDS ? ' zc-btn--primary' : ''}`}
        >
          未分配赛季
          {vm.unassignedCount > 0 && <span style={{ marginLeft: 6, fontSize: 'var(--fs-meta)', opacity: 0.8 }}>{vm.unassignedCount}</span>}
        </button>
        {vm.tabs.length > 0 && (
          <select
            aria-label="选择赛季"
            className="zc-select"
            value={vm.activeId}
            onChange={(event) => setSeasonId(event.target.value)}
            style={{ minWidth: 210, maxWidth: 320, fontWeight: vm.season ? 'var(--fw-bold)' : undefined }}
          >
            {(['active', 'upcoming', 'ended'] as const).map((status) => {
              const items = vm.tabs.filter((tab) => tab.rawStatus === status);
              if (!items.length) return null;
              const groupLabel = status === 'active' ? '进行中' : status === 'upcoming' ? '未开始' : '已结束';
              return (
                <optgroup key={status} label={groupLabel}>
                  {items.map((tab) => (
                    <option key={tab.id} value={tab.id}>{tab.name}</option>
                  ))}
                </optgroup>
              );
            })}
            <optgroup label="汇总">
              <option value={ALL_GAME_RECORDS}>全部记录</option>
              <option value={UNASSIGNED_GAME_RECORDS}>未分配赛季（{vm.unassignedCount}）</option>
            </optgroup>
          </select>
        )}
        {vm.season && (
          <>
            <span style={{
              ...tagStyle,
              background: vm.season.status === 'active' ? 'var(--accent-soft)' : 'var(--surface-2)',
              color: vm.season.status === 'active' ? 'var(--accent)' : 'var(--text-secondary)',
            }}>
              {vm.season.status === 'active' ? '进行中' : vm.season.status === 'upcoming' ? '未开始' : '已结束'}
            </span>
            <div style={{ flex: 1 }} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="zc-btn zc-btn--outline" onClick={() => setEditSeason(vm.season!)}>编辑赛季</button>
              {vm.season.status !== 'ended' && (
                <button type="button" className="zc-btn zc-btn--outline" onClick={() => setEndingSeason(vm.season!)}>结束赛季</button>
              )}
              {vm.mergeTargets.length > 0 && (
                <button
                  type="button"
                  className="zc-btn zc-btn--outline"
                  onClick={() => {
                    setMergeTargetId(vm.mergeTargets[0]?.id ?? '');
                    setMergingSeason(vm.season!);
                  }}
                >
                  合并赛季
                </button>
              )}
            </div>
          </>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {(['overview', 'list', 'year', 'month', 'day'] as const).map((mode) => <button key={mode} type="button" aria-pressed={view === mode} onClick={() => setView(mode)} className={`zc-btn${view === mode ? ' zc-btn--primary' : ''}`}>{mode === 'overview' ? '赛季概览' : mode === 'list' ? '记录流' : mode === 'year' ? '年度' : mode === 'month' ? '月历' : '单日'}</button>)}
        <div style={{ flex: 1 }} />
        {compactView && <button type="button" className="zc-btn zc-btn--outline" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((open) => !open)}>{filtersOpen ? '收起筛选' : serverFilter || accountFilter || recordTypeFilter !== 'all' ? '筛选 · 已启用' : '筛选'}</button>}
        {(!compactView || filtersOpen) && <>
        {vm.servers.length > 0 && (
          <select
            aria-label="游戏区服筛选"
            className="zc-select"
            value={serverFilter}
            onChange={(event) => {
              const nextServer = event.target.value;
              setServerFilter(nextServer);
              if (nextServer && accountFilter) {
                const selectedAcc = accountOptions.find((account) => account.id === accountFilter);
                if (selectedAcc?.serverName?.trim() !== nextServer) setAccountFilter('');
              }
            }}
            style={{ width: 136 }}
          >
            <option value="">全部区服</option>
            {vm.servers.map((server) => <option key={server} value={server}>{server}</option>)}
          </select>
        )}
        {filteredAccountOptions.length > 0 && (
          <select aria-label="游戏账号筛选" className="zc-select" value={accountFilter} onChange={(event) => setAccountFilter(event.target.value)} style={{ width: 168 }}>
            <option value="">全部账号</option>
            {filteredAccountOptions.map((account) => (
              <option key={account.id} value={account.id}>
                {serverFilter ? account.accountName : formatGameAccountLabel(account)}
              </option>
            ))}
          </select>
        )}
        <select aria-label="游戏记录类型筛选" className="zc-select" value={recordTypeFilter} onChange={(event) => setRecordTypeFilter(event.target.value as typeof recordTypeFilter)} style={{ width: 160 }}>
          <option value="all">全部记录类型</option>
          {REC_TYPE_GROUPS.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.types.map((type) => <option key={type} value={type}>{REC_LABEL[type]}</option>)}
            </optgroup>
          ))}
        </select>
        </>}
      </div>
      <DateRangeBar
        value={dateRange}
        onChange={setDateRange}
        extraActions={vm.season?.startDate ? (
          <button
            type="button"
            className={`zc-btn${dateRange.from === vm.season.startDate && (dateRange.to ?? '') === (vm.season.endDate ?? '') ? ' zc-btn--primary' : ''}`}
            aria-pressed={dateRange.from === vm.season.startDate && (dateRange.to ?? '') === (vm.season.endDate ?? '')}
            onClick={() => {
              const active = dateRange.from === vm.season!.startDate && (dateRange.to ?? '') === (vm.season!.endDate ?? '');
              setDateRange(active
                ? dateRangeValue('all')
                : { preset: 'custom', from: vm.season!.startDate, to: vm.season!.endDate || undefined });
            }}
          >
            本赛季时间
          </button>
        ) : undefined}
      />
      {(serverFilter || accountFilter || recordTypeFilter !== 'all') && <button className="zc-btn" style={{ alignSelf: 'flex-start' }} onClick={() => { setServerFilter(''); setAccountFilter(''); setRecordTypeFilter('all'); }}>清除其他筛选</button>}
      {saveNotice && <div role="status" className="zc-meta">{saveNotice}</div>}
      {vm.activeId === UNASSIGNED_GAME_RECORDS && <p className="zc-meta">这些记录尚未分配赛季。点击记录编辑，即可选择所属赛季；不会自动改动历史归属。</p>}

      {view === 'overview' ? <><div className="zc-game-overview-grid" style={{ minWidth: 0 }}>
        <div className="zc-card">
          <div style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-secondary)', fontWeight: 'var(--fw-medium)' }}>{vm.scopeName} · 净收益（{vm.reportCurrencyCode}）</div>
          <div style={{ fontSize: 'var(--fs-hero)', fontWeight: 'var(--fw-bold)', marginTop: 8, letterSpacing: 0, color: vm.net >= 0 ? 'var(--positive)' : 'var(--negative)' }}>
            {signedMoney(vm.net)}
          </div>
          <div style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-tertiary)', marginTop: 4, fontWeight: 'var(--fw-regular)' }}>{vm.range}</div>
          <div className="zc-card-band is-inset zc-game-kpi-grid" style={{ marginTop: 20 }}>
            {[
              ['收入', money(vm.income), 'var(--positive)'],
              ['支出', money(vm.expense), 'var(--negative)'],
              ['每小时收益', vm.filtered || !vm.season ? '—' : money(vm.perHour), 'var(--fg)'],
              ['每日收益', vm.season ? money(vm.perDay) : '—', 'var(--fg)'],
            ].map(([l, v, c]) => (
              <CardMetric key={l} className="is-detail" label={l} value={v} tone={c === 'var(--positive)' ? 'positive' : c === 'var(--negative)' ? 'negative' : 'default'} />
            ))}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
            <span style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-secondary)' }}>游戏时长 · {vm.season ? `${vm.hours} h` : '—'}</span>
            <span style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-secondary)', textAlign: 'right' }}>记录余额（参考） · {vm.currencyBalances.length
              ? vm.currencyBalances.map((row) => `${num(row.balance, 2)} ${row.currencyName}`).join(' · ')
              : '暂无通货记录'}</span>
          </div>
        </div>

        <div className="zc-card">
          <CardHeader title={`${vm.scopeName} · 记录流`} note="不强制库存 · 允许卖出 > 买入" />
          <div className="zc-game-record-stream">
            {!vm.records.length && <p className="zc-meta">当前范围没有记录，可查看“全部记录”或调整筛选。</p>}
            {vm.records.map((r) => {
              const plainCash = Boolean(r.raw.settlementAssetId && r.raw.settlementAmount && !r.raw.settlementAmountExpression && !r.raw.gameCurrencyAmount
                && snap.assets.find((a) => a.id === r.raw.settlementAssetId)?.code === vm.reportCurrencyCode);
              const detail = [
                r.item,
                !plainCash && r.nativeAmount && r.nativeAmount !== '—' ? r.nativeAmount : '',
                !vm.season ? r.seasonName : '',
              ].filter(Boolean).join(' · ');
              return (
                <div id={`game-record-${r.raw.id}`} className="zc-game-record-row" key={r.raw.id} role="button" tabIndex={0} aria-label={`查看游戏记录 ${r.item || REC_LABEL[r.type]}`} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openRecord(r.raw); } }} onClick={() => openRecord(r.raw)} title="查看记录">
                  <span className="zc-game-record-date">{r.date.slice(5)}</span>
                  <span style={recBadge(r.type)}>{REC_LABEL[r.type]}</span>
                  <span className="zc-game-record-amount" style={amountColor(r.amt)}>
                    {D(r.amountExact).isZero() ? money(0) : signedMoney(r.amountExact)}
                  </span>
                  <span className="zc-game-record-detail" title={detail || undefined}>{detail || '—'}</span>
                  <span className="zc-game-record-acc">{r.acc}</span>
                </div>
              );
            })}
          </div>
          {vm.records.length > 5 && (
            <div className="zc-game-record-stream-footer">
              <button type="button" className="zc-btn zc-btn--sm" onClick={() => setView('list')}>查看全部 {vm.records.length} 条记录</button>
            </div>
          )}
        </div>
      </div>

      <MobileDisclosure title={vm.byServer.length > 1 ? '区服、账号效率与类型拆分' : '账号效率与类型拆分'}><div className="zc-game-detail-grid" style={{ gridTemplateColumns: vm.byServer.length > 1 ? 'repeat(auto-fit, minmax(260px, 1fr))' : accountOptions.length > 0 ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)' }}>
        {vm.byServer.length > 1 && <EfficiencyPanel title="区服效率" rows={vm.byServer.map((r) => ({ ...r, label: r.label }))} />}
        {accountOptions.length > 0 && <EfficiencyPanel title="账号效率" rows={vm.byAccount.map((r) => ({ ...r, label: r.label }))} />}
        <EfficiencyPanel title="类型拆分" rows={vm.byType.map((r) => ({ ...r, label: REC_LABEL[r.id as GameRecordType] ?? r.label }))} />
      </div></MobileDisclosure></> : (
        <TimelineExplorer
          items={vm.records}
          view={view}
          focusDate={focusDate}
          onFocusDate={setFocusDate}
          onViewChange={setView}
          dateOf={(record) => record.date}
          keyOf={(record) => record.raw.id}
          renderCompact={(record) => <>{record.date.slice(8)} · <b>{REC_LABEL[record.type]}</b> · {record.item || record.nativeAmount}</>}
          renderEntry={(record) => {
            const plainCash = Boolean(record.raw.settlementAssetId && record.raw.settlementAmount && !record.raw.settlementAmountExpression && !record.raw.gameCurrencyAmount
              && snap.assets.find((a) => a.id === record.raw.settlementAssetId)?.code === vm.reportCurrencyCode);
            const detail = [
              record.item,
              !plainCash && record.nativeAmount && record.nativeAmount !== '—' ? record.nativeAmount : '',
              !vm.season ? record.seasonName : '',
            ].filter(Boolean).join(' · ');
            return (
              <div className="zc-game-timeline-entry">
                <span style={recBadge(record.type)}>{REC_LABEL[record.type]}</span>
                <b className="zc-game-timeline-amount" style={amountColor(record.amt)}>{D(record.amountExact).isZero() ? money(0) : signedMoney(record.amountExact)}</b>
                <span className="zc-game-timeline-acc">{record.acc}</span>
                <span className="zc-game-timeline-detail" title={detail || undefined}>{detail || '—'}</span>
              </div>
            );
          }}
          renderSummary={(rows) => {
            const income = rows.filter((row) => D(row.amountExact).gt(0)).reduce((total, row) => total.plus(row.amountExact), D(0));
            const expense = rows.filter((row) => D(row.amountExact).lt(0)).reduce((total, row) => total.plus(row.amountExact), D(0)).abs();
            return <span style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)' }}>收 {money(income)} · 支 {money(expense)}</span>;
          }}
          onOpen={(record) => openRecord(record.raw)}
          emptyText="该时间范围内没有游戏记录。"
        />
      )}

      </>}
      {editRec !== null && (
        <EntityFormModal
          spec={gameRecordForm(snap, { gameId: selectedGameId, seasonId: vm.season?.id, gameAccountId: accountFilter || (accountOptions.some((a) => a.id === preferredAccountId) ? preferredAccountId : undefined) })}
          initial={editRec === 'new' ? undefined : editRec}
          onSave={async (value) => {
            const saved = await store.runInAuditBatch('保存游戏记录与交易对象', async (transactionStore) => saveGameRecordAggregate(transactionStore, {
              record: gameRecordEntity(value),
              settlement: await withCashflowPayee(transactionStore, cashflowDraft(value, 'settlement', usesAccounts)),
              fee: await withCashflowPayee(transactionStore, cashflowDraft(value, 'fee', usesAccounts)),
              expectedVersion: editRec === 'new' ? undefined : editRec.version,
            }));
            setSavedRecordId(saved.record.id);
            setGameId(saved.record.gameId);
            setSeasonId(saved.record.seasonId || UNASSIGNED_GAME_RECORDS);
            setDateRange(dateRangeValue('all'));
            setServerFilter('');
            setAccountFilter('');
            setRecordTypeFilter('all');
            setFocusDate(saved.record.date);
            setView('overview');
            setSaveNotice('已定位到保存的记录，并重置日期、账号和类型筛选。');
            bump();
            if (editRec === 'new') {
              undo.offer('游戏记录已保存', async () => {
                const current = await store.gameRecords.get(saved.record.id);
                if (!current || current.isDeleted) throw new Error('游戏记录不存在');
                await deleteGameRecord(store, current.id, current.version);
                bump();
              });
            }
          }}
          onDelete={editRec !== 'new' ? async () => {
            const compensation = await deleteGameRecord(store, editRec.id, editRec.version);
            bump();
            undo.offer('游戏记录已删除，关联创建的流水已作废', async () => {
              await restoreDeletedGameRecord(store, compensation);
              bump();
            });
          } : undefined}
          onClose={() => setEditRec(null)}
        />
      )}
      {addAccount && <EntityFormModal spec={gameAccountForm(snap, selectedGameId)}
        onSave={async (value) => {
          await store.runInAuditBatch(`新增游戏账号“${formatGameAccountLabel(value)}”`, (tx) => tx.gameAccounts.put(value));
          setGameId(value.gameId);
          setServerFilter('');
          setAccountFilter('');
          setPreferredAccountId(value.id);
          setSaveNotice(`已添加账号“${formatGameAccountLabel(value)}”，新增记录时会默认选用。`);
          bump();
        }} onClose={() => setAddAccount(false)} />}
      {editSeason !== null && (
        <EntityFormModal
          spec={gameSeasonForm(snap, selectedGameId)}
          initial={editSeason === 'new' ? undefined : editSeason}
          onSave={async (e) => {
            const label = formatGameSeasonLabel(e);
            await store.runInAuditBatch(
              editSeason === 'new' ? `新增游戏赛季“${label}”` : `更新游戏赛季“${label}”`,
              (transactionStore) => transactionStore.gameSeasons.put(e),
            );
            setGameId(e.gameId);
            setSeasonId(e.id);
            if (editSeason === 'new') {
              setDateRange(dateRangeValue('all'));
              setAccountFilter('');
              setRecordTypeFilter('all');
              setView('overview');
            }
            setSaveNotice(editSeason === 'new' ? `已创建赛季“${label}”。` : `已更新赛季“${label}”。`);
            bump();
          }}
          onClose={() => setEditSeason(null)}
        />
      )}
      {endingSeason && (
        <ConfirmDialog
          title={`结束赛季“${formatGameSeasonLabel(endingSeason)}”？`}
          confirmLabel="确认结束"
          onConfirm={async () => {
            const previous = endingSeason;
            const endDate = previous.endDate || localToday();
            const label = formatGameSeasonLabel(previous);
            const saved = await store.runInAuditBatch(`结束游戏赛季“${label}”`, (transactionStore) =>
              transactionStore.gameSeasons.put({ ...previous, status: 'ended', endDate }));
            setEndingSeason(null);
            setSaveNotice(`已结束赛季“${label}”（结束日期 ${endDate}），可在赛季下拉框的“已结束”分组中查看。`);
            bump();
            undo.offer(`已结束赛季“${label}”`, async () => {
              const current = await store.gameSeasons.get(saved.id);
              if (!current) return;
              await store.runInAuditBatch(`撤销结束游戏赛季“${label}”`, (transactionStore) =>
                transactionStore.gameSeasons.put({ ...previous, version: current.version }));
              bump();
            });
          }}
          onCancel={() => setEndingSeason(null)}
        >
          <p style={{ margin: 0, lineHeight: 1.65 }}>
            状态将改为<strong>已结束</strong>，结束日期设为 <strong>{endingSeason.endDate || localToday()}</strong>。结束后仍可查看历史统计，也可随时通过“编辑赛季”重新开启。
          </p>
        </ConfirmDialog>
      )}
      {mergingSeason && (
        <ConfirmDialog
          title={`合并赛季“${formatGameSeasonLabel(mergingSeason)}”`}
          confirmLabel="确认合并"
          confirmDisabled={!mergeTargetId}
          onConfirm={async () => {
            const source = mergingSeason;
            const target = vm.mergeTargets.find((item) => item.id === mergeTargetId);
            if (!target) return;
            const sourceLabel = formatGameSeasonLabel(source);
            await mergeMasterData(store, 'game_season', source.id, target.id, source.version);
            setMergingSeason(null);
            setSeasonId(target.id);
            setSaveNotice(`已将“${sourceLabel}”合并到“${target.label}”，原赛季已归档隐藏。`);
            bump();
          }}
          onCancel={() => setMergingSeason(null)}
        >
          <p style={{ margin: '0 0 12px', lineHeight: 1.65 }}>
            将“<strong>{formatGameSeasonLabel(mergingSeason)}</strong>”下的 <strong>{vm.seasonRecordCount}</strong> 条记录全部迁移到目标赛季；原赛季会标记为已合并并从赛季列表隐藏。
          </p>
          <label style={{ display: 'block', fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)' }}>
            目标赛季
            <select
              aria-label="合并目标赛季"
              className="zc-select"
              value={mergeTargetId}
              onChange={(event) => setMergeTargetId(event.target.value)}
              style={{ display: 'block', width: '100%', marginTop: 6 }}
            >
              {vm.mergeTargets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.label}{target.status ? `（${target.status}）` : ''}
                </option>
              ))}
            </select>
          </label>
        </ConfirmDialog>
      )}
    </div>
  );
}


function EfficiencyPanel(props: {
  title: string;
  rows: { id: string; label: string; income: number; expense: number; net: number; records: number }[];
}) {
  const max = Math.max(...props.rows.map((r) => Math.abs(r.net)), 1);
  return (
    <div className="zc-card">
      <div style={{ fontSize: 'var(--fs-title)', fontWeight: 'var(--fw-bold)', marginBottom: 12 }}>{props.title}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {props.rows.map((r) => (
          <div key={r.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 5 }}>
              <span style={{ fontSize: 'var(--fs-body)', fontWeight: 'var(--fw-bold)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.label}</span>
              <span style={{ fontSize: 'var(--fs-body)', fontWeight: 'var(--fw-bold)', ...amountColor(r.net) }}>{signedMoney(r.net)}</span>
            </div>
            <div style={{ height: 7, background: 'var(--surface-2)', borderRadius: 'var(--r-pill)', overflow: 'hidden' }}>
              <div style={{ height: 7, width: `${Math.abs(r.net) / max * 100}%`, background: r.net >= 0 ? 'var(--positive)' : 'var(--negative)', borderRadius: 'var(--r-pill)' }} />
            </div>
            <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 4 }}>
              收入 {money(r.income)} · 支出 {money(r.expense)} · {r.records} 条
            </div>
          </div>
        ))}
        {props.rows.length === 0 && <div style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-tertiary)' }}>暂无记录</div>}
      </div>
    </div>
  );
}
