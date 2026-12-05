/** Game-season view-model — pure selector over a Snapshot (unit-tested). */
import {
  D, daysBetween, formatGameAccountLabel, formatGameAccountSummary, formatGameSeasonLabel, isDateInRange, safeDiv, seasonActivitySummary, sum, gameRecordReportingPostings, gameRecordExchangeRate,
  type DateRange,
  type Decimal, type GameRecord, type GameRecordType, type GameSeason, type GameSeasonStatus,
} from '@zichan/core';
import { amountExpressionSummary } from '../form-number.js';
import type { Snapshot } from '../db/snapshot.js';
import { createReportCurrency } from '../reportCurrency.js';
import { ledgerAsOfDate } from '../as-of.js';

export const ALL_GAME_RECORDS = '__all__';
export const UNASSIGNED_GAME_RECORDS = '__unassigned__';

const STATUS: Record<string, string> = { active: '进行中', ended: '已结束', upcoming: '未开始' };
const STATUS_ORDER: Record<GameSeasonStatus, number> = { active: 0, upcoming: 1, ended: 2 };

export interface GameRecordVM {
  raw: GameRecord;
  date: string;
  type: GameRecordType;
  item: string;
  acc: string;
  amt: number;
  amountExact: string;
  nativeAmount: string;
  seasonName: string;
}
export interface GameEfficiencyVM {
  id: string;
  label: string;
  income: number;
  expense: number;
  net: number;
  records: number;
}
export interface GameSeasonVM {
  gameName: string;
  gameTags: string;
  accountNames: string;
  servers: string[];
  tabs: { id: string; name: string; seasonNo?: string; status: string; rawStatus: GameSeasonStatus }[];
  mergeTargets: { id: string; label: string; status: string }[];
  seasonRecordCount: number;
  activeId: string;
  season?: GameSeason;
  scopeName: string;
  unassignedCount: number;
  range: string;
  net: number;
  income: string;
  expense: string;
  perHour: string;
  perDay: string;
  hours: string;
  currencyBalances: { currencyName: string; balance: string }[];
  reportCurrencyCode: string;
  missingRateAssetCodes: string[];
  byServer: GameEfficiencyVM[];
  byAccount: GameEfficiencyVM[];
  byType: GameEfficiencyVM[];
  records: GameRecordVM[];
  filtered: boolean;
}

export interface GameSeasonFilters {
  dateRange?: DateRange;
  accountId?: string;
  serverName?: string;
  recordType?: GameRecordType | 'all';
}

export function buildGameSeason(snap: Snapshot, gameId: string | null, selectedId: string | null, filters: GameSeasonFilters = {}): GameSeasonVM | null {
  const report = createReportCurrency(snap);
  const games = snap.games.filter((g) => !g.isDeleted);
  const game = games.find((g) => g.id === gameId) ?? games[0];
  if (!game) return null;
  const seasons = snap.seasons
    .filter((s) => !s.isDeleted && !s.mergedIntoId && !s.archivedAt && (!game || s.gameId === game.id))
    .sort((a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status])
      || (b.startDate ?? '').localeCompare(a.startDate ?? '')
      || formatGameSeasonLabel(a).localeCompare(formatGameSeasonLabel(b), 'zh-CN'));
  const aggregate = selectedId === ALL_GAME_RECORDS || selectedId === UNASSIGNED_GAME_RECORDS;
  const season = aggregate ? undefined : seasons.find((s) => s.id === selectedId) ?? seasons[0];
  const activeId = season?.id ?? (selectedId === UNASSIGNED_GAME_RECORDS ? UNASSIGNED_GAME_RECORDS : ALL_GAME_RECORDS);
  const gameRecords = snap.gameRecords.filter((r) => !r.isDeleted && r.gameId === game.id);
  const unassignedCount = gameRecords.filter((r) => !r.seasonId).length;
  const seasonRecordCount = season ? gameRecords.filter((r) => r.seasonId === season.id).length : 0;

  const allGameAccounts = snap.gameAccounts.filter((a) => !a.isDeleted && (!game || a.gameId === game.id));
  const gAccounts = allGameAccounts.filter((a) => !a.archivedAt && !a.mergedIntoId);
  const accountServerById = new Map<string, string>();
  for (const a of allGameAccounts) {
    const server = a.serverName?.trim();
    if (server) accountServerById.set(a.id, server);
  }
  const servers = [...new Set(gAccounts.map((a) => a.serverName?.trim()).filter((s): s is string => Boolean(s)))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const dateRange = filters.dateRange ?? {};
  const records = gameRecords
    .filter((r) => season ? r.seasonId === season.id : activeId === UNASSIGNED_GAME_RECORDS ? !r.seasonId : true)
    .filter((r) => isDateInRange(r.date, dateRange))
    .filter((r) => !filters.serverName || (r.gameAccountId ? accountServerById.get(r.gameAccountId) === filters.serverName : false))
    .filter((r) => !filters.accountId || r.gameAccountId === filters.accountId)
    .filter((r) => !filters.recordType || filters.recordType === 'all' || r.recordType === filters.recordType)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const summary = seasonActivitySummary(records, season, ledgerAsOfDate(snap), { accountServerById });
  const filtered = Boolean(dateRange.from || dateRange.to || filters.serverName || filters.accountId || (filters.recordType && filters.recordType !== 'all'));
  const filteredDays = dateRange.from && dateRange.to ? Math.max(1, daysBetween(dateRange.from, dateRange.to) + 1) : summary.days;

  const accName = (id?: string) => {
    const a = allGameAccounts.find((x) => x.id === id);
    return a ? formatGameAccountLabel(a) : '—';
  };

  const financial = (record: GameRecord): { income: Decimal; expense: Decimal; net: Decimal } => {
    let income = D(0);
    let expense = D(0);
    for (const posting of gameRecordReportingPostings(record)) {
      const converted = report.toReportAt(posting.amount, posting.assetId, record.date) ?? D(0);
      if (converted.gt(0)) income = income.plus(converted);
      if (converted.lt(0)) expense = expense.plus(converted.abs());
    }
    return { income, expense, net: income.minus(expense) };
  };
  const efficiency = (items: { id: string; label: string; records: GameRecord[] }[]): GameEfficiencyVM[] =>
    items.map((item) => {
      const amounts = item.records.map(financial);
      return {
        id: item.id,
        label: item.label,
        income: sum(amounts.map((row) => row.income)).toNumber(),
        expense: sum(amounts.map((row) => row.expense)).toNumber(),
        net: sum(amounts.map((row) => row.net)).toNumber(),
        records: item.records.length,
      };
    }).sort((a, b) => b.net - a.net);
  const visibleAccounts = filters.serverName
    ? gAccounts.filter((a) => a.serverName?.trim() === filters.serverName)
    : gAccounts;
  const accountItems = visibleAccounts.map((a) => ({
    id: a.id,
    label: formatGameAccountLabel(a),
    records: records.filter((r) => r.gameAccountId === a.id),
  }));
  const serverItems = servers.map((server) => ({
    id: server,
    label: server,
    records: records.filter((r) => r.gameAccountId && accountServerById.get(r.gameAccountId) === server),
  }));
  const unassignedServerRecords = servers.length > 0
    ? records.filter((r) => !r.gameAccountId || !accountServerById.has(r.gameAccountId))
    : [];
  if (unassignedServerRecords.length > 0) {
    serverItems.push({ id: '__unassigned_server__', label: '未分区服', records: unassignedServerRecords });
  }
  const byTypeRaw = [...new Set(records.map((r) => r.recordType))].map((type) => ({
    id: type,
    label: type,
    records: records.filter((r) => r.recordType === type),
  }));
  const totals = records.map(financial);
  const income = sum(totals.map((row) => row.income));
  const expense = sum(totals.map((row) => row.expense));
  const net = income.minus(expense);
  const hours = D(summary.hours);

  return {
    gameName: game?.name ?? '游戏',
    gameTags: `${game?.platform ?? ''} · ${game?.serverName ?? ''}`.replace(/^ · | · $/g, ''),
    accountNames: formatGameAccountSummary(gAccounts),
    servers,
    tabs: seasons.map((s) => ({ id: s.id, name: formatGameSeasonLabel(s), seasonNo: s.seasonNo, status: STATUS[s.status] ?? '', rawStatus: s.status })),
    mergeTargets: season
      ? seasons.filter((s) => s.id !== season.id).map((s) => ({ id: s.id, label: formatGameSeasonLabel(s), status: STATUS[s.status] ?? '' }))
      : [],
    seasonRecordCount,
    activeId,
    season,
    scopeName: season ? formatGameSeasonLabel(season) : (activeId === UNASSIGNED_GAME_RECORDS ? '未分配赛季' : '全部记录'),
    unassignedCount,
    range: season ? `${season.startDate ?? ''} ~ ${season.endDate ?? '至今'} · ${summary.days} 天` : `共 ${records.length} 条记录`,
    net: net.toNumber(),
    income: income.toString(),
    expense: expense.toString(),
    perHour: safeDiv(net, hours).toString(),
    perDay: safeDiv(net, filteredDays).toString(),
    hours: summary.hours,
    currencyBalances: summary.referenceBalances,
    reportCurrencyCode: report.code,
    missingRateAssetCodes: report.missingCodes(),
    byServer: efficiency(serverItems),
    byAccount: efficiency(accountItems),
    byType: efficiency(byTypeRaw),
    records: records.map((r) => ({
      raw: r,
      seasonName: r.seasonId ? (() => {
        const found = snap.seasons.find((s) => s.id === r.seasonId);
        return found ? formatGameSeasonLabel(found) : '历史赛季';
      })() : '未分配赛季',
      date: r.date, type: r.recordType, item: r.note ?? '',
      acc: accName(r.gameAccountId),
      amt: financial(r).net.toNumber(),
      amountExact: financial(r).net.toString(),
      nativeAmount: (() => {
        const cash = r.settlementAssetId && r.settlementAmount
          ? report.formatNative(r.settlementAmount, r.settlementAssetId) : undefined;
        const inflow = ['sell_currency', 'sell_equipment', 'sell_material', 'sell_account', 'boosting_income', 'withdraw'].includes(r.recordType);
        const exprNote = amountExpressionSummary(r.settlementAmountExpression, { inflow });
        const cashWithExpr = cash && exprNote ? `${cash} · ${exprNote}` : cash ?? exprNote;
        const snapshot = gameRecordExchangeRate(r);
        if (!snapshot) return cashWithExpr ?? '—';
        const code = snap.assets.find((asset) => asset.id === snapshot.quoteAssetId)?.code ?? '计价币种';
        const unit = code === 'CNY' ? '元' : code;
        const price = `${r.gameCurrencyAmount} ${r.gameCurrencyName || '游戏币'} · 成交 1 ${unit}≈${snapshot.rate} ${r.gameCurrencyName || '游戏币'}${snapshot.netRate ? ` · ${snapshot.netRateLabel} 1 ${unit}≈${snapshot.netRate} ${r.gameCurrencyName || '游戏币'}` : ''} · ${cash ? '收支' : '估值'} ${snapshot.valuation} ${unit}`;
        return cashWithExpr ? `${cashWithExpr} · ${price}` : price;
      })(),
    })),
    filtered,
  };
}
