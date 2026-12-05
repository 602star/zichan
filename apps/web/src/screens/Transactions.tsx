import { ExistingPayeePicker } from '../ui/PayeePicker.js';
import { suggestAttachmentFileName, type AttachmentNamingContext } from '../attachment-presentation.js';
import { ChevronDown, ChevronRight, FileText, MoreHorizontal, Pencil, Undo2 } from 'lucide-react';
import { EarlierBalancePanel } from '../ui/EarlierBalancePanel.js';
import { AccountSetupPanel } from '../ui/AccountSetupPanel.js';
import { AccountHistoryPanel } from '../ui/AccountHistoryPanel.js';
import { AccountsWorkspace } from '../ui/AccountsWorkspace.js';
import { useTransactionEditor } from '../use-transaction-editor.js';
import { accountSessionStorage } from '../account-storage.js';
import { completeOnboarding, readOnboarding, updateOnboarding, ONBOARDING_CHANGED_EVENT, type OnboardingState } from '../onboarding.js';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { continuedEntryFields } from '../desktop-workspace.js';
import { DcaPlans } from './DcaPlans.js';
import { useWorkspaceState } from '../ui/useWorkspaceState.js';
import { QueryGeneration } from '../query-generation.js';
import { isRecentTransactionDay, loadTransactionBrowseRange } from '../transaction-browse-range.js';
import {
  D, accountBalanceTiming, isLegacyExternalAccount, dateRangeForPreset, isDateInRange, isTransactionActive, localToday, dayOfInstant, newId, nextUnhandledScheduleOccurrence,
  type Account, type BudgetCategory, type Category, type Payee, type ReconciliationSession,
  type ScheduledTransaction, type Transaction, type TransactionSavedView, type TransactionSplit, type TransactionTemplate, type TransactionType,
} from '@zichan/core';
import {
  archiveMasterData,
  archiveScheduledTransaction,
  deleteBudgetCategory,
  deleteTransactionSavedView,
  materializeScheduledTransaction,
  acknowledgeScheduledTransaction,
  previewScheduledBacklog,
  restoreArchivedMasterData,
  restoreDeletedBudgetCategory,
  restoreDeletedTransactionSavedView,
  restoreScheduledTransactionState,
  restoreTransaction,
  retryScheduledExecution,
  saveTransaction as persistTransaction,
  saveTransactionAggregate,
  voidTransaction,
  type ScheduledBacklogItem,
  type SqlLedgerStore,
  type TransactionBrowseInput,
  type TransactionBrowsePage,
  type RefundRowSummary,
  type TransactionReportAggregateRow,
  type AccountBalanceAggregateRow,
  type AccountLedgerPage,
} from '@zichan/db';
import { useStore } from '../db/store.js';
import { useSnapshot, type Snapshot } from '../db/snapshot.js';
import { CategoryPicker, EntityFormModal } from '../ui/EntityFormModal.js';
import {
  budgetCategoryForm, categoryForm, payeeForm, scheduledTransactionForm,
  transactionForm, transactionSplitForm, transactionTemplateForm, type AttachmentDraft, type TransactionFormValue,
} from '../forms.js';
import { amount as fmtAmount, formatDateTime, money, num, signedMoney } from '../format.js';
import { amountColor, selectBase, tag as tagStyle, td as tdStyle, th as thStyle } from '../ui/styles.js';
import { ChartLegend, CompositionDonut, TrendBars, type ChartSlice } from '../ui/charts.js';
import { CATEGORY_COLORS, OTHER_CATEGORY_COLOR } from '../theme.js';
import { allCategories, CATEGORY_PACKS, categoryPackState, categoryLabel, categoryName, categoryOptions, categoryType as metaCategoryType, rootCategoryId, transactionSummaryTitle, TYPE_LABEL } from '../transactionMeta.js';
import {
  buildBudgetMonth,
  buildBudgetMonthFromAggregates,
  buildScheduleOccurrences,
  buildTransactions,
  buildTransactionsFromReadModel,
  categoryType,
  type AdvancedQueryCondition,
  type AdvancedQueryField,
  type AdvancedQueryOperator,
  type AdvancedTransactionQuery,
  type TransactionFilters,
  transactionIsReconciled,
  transactionDateRange,
  type AccountBalanceVM,
  historicalCategoryValueOptions,
} from '../selectors/transactions.js';
import { optionalTransactionFields } from '../transactionFormPrefs.js';
import { ledgerAsOfDate } from '../as-of.js';
import { moduleCurrencyId } from '../currencyPreferences.js';
import { CalendarDatePicker } from '../ui/CalendarDatePicker.js';
import { DateTimeInput } from '../ui/DateTimeInput.js';
import { DATE_PRESETS, DateRangeBar, dateRangeValue, type DateRangeValue, type TimelineViewMode } from '../ui/DateRangeBar.js';
import { downloadText } from '../download-text.js';
import { billsToCsv, transactionsToCsv } from '../csv-export.js';
import './transactions.css';
import { buttonCls, isLeafTransactionCategory, primaryCls, scheduleLabel, tagLabel } from './transactions/shared.js';
import { SavedViews } from './transactions/SavedViews.js';
import { AdvancedQueryBuilder, Filters } from './transactions/AdvancedQueryBuilder.js';
import { SummaryGrid, TransactionList } from './transactions/TransactionList.js';
import { RefundHistoryDialog } from './transactions/RefundHistoryDialog.js';
import { applyBatchPatch, BatchEditModal, batchSummary, type BatchPatch } from './transactions/BatchEditModal.js';
import { ExpenseCompositionCard, Table, Trend } from './transactions/TransactionCharts.js';

import {
  abortPreparedAttachments,
  commitPreparedAttachment,
  finalizePreparedAttachments,
  prepareAttachmentDraft,
  reconcileAttachmentStorage,
  type PreparedAttachment,
} from '../db/attachment-storage.js';
import { TimelineExplorer } from '../ui/TimelineExplorer.js';
import { useUndo } from '../ui/UndoToast.js';
import { resolveTransactionTags } from '../transaction-tags.js';
import { rememberTransactionPayee, withRememberedPayee } from '../payee-recording.js';
import { ReconciliationModal } from './ReconciliationModal.js';
import { DialogShell } from '../ui/DialogShell.js';
import { useCompactView } from '../ui/useCompactView.js';

import { ConfirmDialog } from '../ui/ConfirmDialog.js';
import { QuickExpenseModal, type QuickExpenseDraft } from '../ui/QuickExpenseModal.js';
import { ActionSheet } from '../ui/ActionSheet.js';
import { CardFact } from '../ui/Card.js';
import { useRecordGestures } from '../ui/useRecordGestures.js';
import { canNavigateWorkspace, navigateTo, rememberScreenTarget, useScreenTarget } from '../screen-target.js';
import { TaskList, useMobileSection } from '../ui/MobilePage.js';


const defaultTransactionRange = dateRangeValue('this_month');
type DrillRange = Pick<TransactionFilters, 'range' | 'dateFrom' | 'dateTo'>;
/**
 * 构成环的两级下钻状态。`child` 为空表示只下钻到板块（一级）。
 *
 * 一次下钻会改写两样东西：分类条件（`parentCategory` + `category`）和时间区间，所以
 * `before`/`after` 各留一份，退出来时区间能**原样**放回，而不是只清掉一半、把人留在
 * 自己没选过的本月里。
 *
 * 环本身不随筛选变化（画的就是本月全景），所以“当前在看哪一层”只能靠屏上的面包屑与
 * 高亮那一段表达。
 */
type CategoryDrill = {
  parent: string;
  child: string;
  before: DrillRange;
  after: DrillRange;
};
const DEFAULT_FILTERS: TransactionFilters = {
  range: defaultTransactionRange.preset,
  dateFrom: defaultTransactionRange.from,
  dateTo: defaultTransactionRange.to,
  type: 'all',
  category: 'all',
  accountId: 'all',
  payeeId: 'all',
  tagId: 'all',
  status: 'all',
  amountMin: '',
  amountMax: '',
  search: '',
};
function todayDate(): string {
  return localToday();
}

function shiftMonth(month: string, delta: number): string {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year || 1970, (monthNumber || 1) - 1 + delta, 1)).toISOString().slice(0, 7);
}

function trendRange(month: string, months: number): { from: string; to: string } {
  const nextMonth = shiftMonth(month, 1);
  const lastDay = new Date(`${nextMonth}-01T00:00:00.000Z`);
  lastDay.setUTCDate(0);
  return {
    from: `${shiftMonth(month, -(months - 1))}-01`,
    to: lastDay.toISOString().slice(0, 10),
  };
}

function mergeAccountLedgerPage(current: AccountLedgerPage, page: AccountLedgerPage): AccountLedgerPage {
  return { ...page, rows: [...current.rows, ...page.rows] };
}

const selectStyle = selectBase;


type Tab = 'records' | 'accounts' | 'budget' | 'bills' | 'dca';
type AccountTask =
  | { kind: 'edit'; account?: Account }
  | { kind: 'history' }
  | { kind: 'earlier'; account: Account }
  | { kind: 'reconcile'; session?: ReconciliationSession; accountId: string; assetId: string };

function initialTransactionTab(): Tab {
  try {
    const requested = accountSessionStorage.getItem('zichan.transactions.tab');
    accountSessionStorage.removeItem('zichan.transactions.tab');
    return requested === 'accounts' || requested === 'budget' || requested === 'bills' || requested === 'dca' ? requested : 'records';
  } catch {
    return 'records';
  }
}

export function Transactions({ entryOnly = false, accountsOnly = false, initialAccountId, onEntryClose }: { entryOnly?: boolean; accountsOnly?: boolean; initialAccountId?: string; onEntryClose?: () => void } = {}) {
  const compactView = useCompactView();
  const screenTarget = useScreenTarget('transactions');
  const { store, bump, rev, preview } = useStore();
  const undo = useUndo(store, bump);
  const billUndo = useUndo();
  const snap = useSnapshot('transactions');
  const [workspaceAccountId, setWorkspaceAccountId] = useWorkspaceState('transactions.account', '');
  const [mobileAccountId, setMobileAccountId] = useState(initialAccountId ?? '');
  const accountId = compactView ? mobileAccountId : workspaceAccountId;
  const setAccountId = useCallback((next: string) => {
    if (compactView) setMobileAccountId(next);
    else setWorkspaceAccountId(next);
  }, [compactView, setWorkspaceAccountId]);
  const [accountRange, setAccountRange] = useWorkspaceState<DateRangeValue>('transactions.account-range', dateRangeValue('all'));
  const [assetId, setAssetId] = useWorkspaceState('transactions.asset', 'all');
  const [filters, setFilters] = useWorkspaceState<TransactionFilters>('transactions.filters', DEFAULT_FILTERS);
  const [initialTab] = useState<Tab>(() => accountsOnly ? 'accounts' : initialTransactionTab());
  const [tab, setTabState] = useState<Tab>(initialTab);
  const [mobileTab, selectMobileTab] = useMobileSection('transactions', initialTab, { replace: true });
  const setTab = useCallback((next: Tab) => {
    setTabState(next);
    if (!entryOnly && !accountsOnly) selectMobileTab(next);
  }, [entryOnly, accountsOnly, selectMobileTab]);
  useEffect(() => {
    if (accountsOnly && initialAccountId) setAccountId(initialAccountId);
  }, [accountsOnly, initialAccountId, setAccountId]);
  useEffect(() => { if (!entryOnly && !accountsOnly && compactView && ['records', 'budget', 'bills', 'dca'].includes(mobileTab)) setTabState(mobileTab as Tab); }, [mobileTab, compactView, entryOnly, accountsOnly]);
  useEffect(() => {
    if (entryOnly || accountsOnly) return;
    if (screenTarget?.tab && ['records', 'accounts', 'budget', 'bills', 'dca'].includes(screenTarget.tab)) setTab(screenTarget.tab as Tab);
    if (screenTarget?.tab === 'accounts' && screenTarget.id) setAccountId(screenTarget.id);
    let active = true;
    if (screenTarget?.tab === 'records' && screenTarget.id) {
      void store.transactions.get(screenTarget.id).then((row) => {
        if (active && row) setFilters({ ...DEFAULT_FILTERS, range: 'custom', dateFrom: row.date, dateTo: row.date });
      }).catch((cause) => { if (active) setTransactionReadError(cause instanceof Error ? cause.message : String(cause)); });
    }
    return () => { active = false; };
  }, [screenTarget, store, entryOnly, accountsOnly, setTab, setAccountId, setFilters]);
  const [editingTx, setEditingTx] = useState<Transaction | 'new' | null>(null);
  const [entryGeneration, setEntryGeneration] = useState(0);
  const [entryFields, setEntryFields] = useState<Record<string, string>>({});
  const [retainEntryFields, setRetainEntryFields] = useState(true);
  const [showFirstEntryGuide, setShowFirstEntryGuide] = useState(false);
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null);
  const [creatingOwnTemplate, setCreatingOwnTemplate] = useState<TransactionTemplate | null>(null);
  const [refundDraft, setRefundDraft] = useState<Transaction | null>(null);
  /** The expense whose refunds the user asked to inspect. */
  const [refundHistoryFor, setRefundHistoryFor] = useState<Transaction | null>(null);
  const [templateDraft, setTemplateDraft] = useState<Transaction | null>(null);
  const [quickExpenseOpen, setQuickExpenseOpen] = useState(false);
  const [quickTemplate, setQuickTemplate] = useState<TransactionTemplate | null>(null);
  const [editingSplit, setEditingSplit] = useState<TransactionSplit | 'new' | null>(null);
  const [editingBudget, setEditingBudget] = useState<BudgetCategory | 'new' | null>(null);
  const [budgetDetailKey, setBudgetDetailKey] = useState('');
  const [billDetailKey, setBillDetailKey] = useState('');
  const [billActionBusy, setBillActionBusy] = useState(false);
  const [billActionError, setBillActionError] = useState('');
  const [editingSchedule, setEditingSchedule] = useState<ScheduledTransaction | 'new' | null>(null);
  const [billPreset, setBillPreset] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!entryOnly && screenTarget?.tab === 'bills' && screenTarget.id === 'new') {
      setBillPreset({}); setEditingSchedule('new');
      rememberScreenTarget({ screen: 'transactions', tab: 'bills' });
    }
  }, [entryOnly, screenTarget]);
  const [editingCategory, setEditingCategory] = useState<Category | 'new' | null>(null);
  const [editingPayee, setEditingPayee] = useState<Payee | 'new' | null>(null);
  const [accountTask, setAccountTask] = useState<AccountTask | null>(null);
  function openAccountTask(task: AccountTask) { setAccountTask((current) => current ?? task); }
  const [batchOpen, setBatchOpen] = useState(false);
  const [showVoided, setShowVoided] = useState(false);
  const [recordView, setRecordView] = useWorkspaceState<TimelineViewMode>('transactions.view', 'list');
  /*
   * Trend window. It is a view of the same unfiltered read the month KPIs come
   * from, so it lives here rather than in `filters`: widening it must not look
   * like narrowing the list.
   */
  const [trendMonths, setTrendMonths] = useState<3 | 6 | 12>(6);
  const [trendFocus, setTrendFocus] = useState('');
  const [recordFocusDate, setRecordFocusDate] = useState(localToday);
  const [budgetView, setBudgetView] = useState<'year' | 'month'>('month');
  const [budgetMonth, setBudgetMonth] = useState(() => localToday().slice(0, 7));
  const [billView, setBillView] = useState<TimelineViewMode>('list');
  const [billFocusDate, setBillFocusDate] = useState(localToday);
  const [billRange, setBillRange] = useState<DateRangeValue>(() => dateRangeValue('all'));
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mobileSelectMode, setMobileSelectMode] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [categoryDrill, setCategoryDrill] = useState<CategoryDrill | null>(null);
  const [savedViewName, setSavedViewName] = useState('本月常用查询');
  const [savedViewError, setSavedViewError] = useState('');
  const [scheduledBacklog, setScheduledBacklog] = useState<ScheduledBacklogItem[]>([]);
  const [retryingExecutionId, setRetryingExecutionId] = useState('');
  const [transactionRead, setTransactionRead] = useState<{
    browseKey: string;
    revealMatches: boolean;
    page: TransactionBrowsePage;
    summaryAggregates: TransactionReportAggregateRow[];
    filteredAggregates: TransactionReportAggregateRow[];
    recommendationTransactions: Transaction[];
  } | null>(null);
  const chartAnchorRef = useRef<HTMLDivElement | null>(null);
  const chartScrollAnchor = useRef<{ top: number } | null>(null);
  const [transactionPageBusy, setTransactionPageBusy] = useState(false);
  const [transactionReadError, setTransactionReadError] = useState('');
  const [voidedPage, setVoidedPage] = useState<TransactionBrowsePage | null>(null);
  const [budgetAggregates, setBudgetAggregates] = useState<TransactionReportAggregateRow[] | null>(null);
  const [accountBalanceAggregates, setAccountBalanceAggregates] = useState<AccountBalanceAggregateRow[]>([]);
  const [accountBalancesBusy, setAccountBalancesBusy] = useState(true);
  const [accountBalanceError, setAccountBalanceError] = useState('');
  const [accountLedgerPage, setAccountLedgerPage] = useState<AccountLedgerPage | null>(null);
  const [accountLedgerKey, setAccountLedgerKey] = useState('');
  const [accountLedgerBusy, setAccountLedgerBusy] = useState(false);
  const [accountLedgerError, setAccountLedgerError] = useState('');
  const usesAccounts = true;
  useEffect(() => {
    if (!snap?.setting?.id) return;
    const apply = (state: OnboardingState | null) => {
      setOnboarding(state); setShowFirstEntryGuide(Boolean(state && !state.dismissed));
    };
    apply(readOnboarding(snap.setting.id));
    const changed = (event: Event) => {
      const state = (event as CustomEvent<OnboardingState>).detail;
      if (state.settingId === snap.setting?.id) apply(state);
    };
    window.addEventListener(ONBOARDING_CHANGED_EVENT, changed);
    return () => window.removeEventListener(ONBOARDING_CHANGED_EVENT, changed);
  }, [snap?.setting?.id, screenTarget?.intent]);
  const [addedAccount, setAddedAccount] = useState<import('@zichan/core').Account | null>(null);

  useEffect(() => {
    const raw = accountSessionStorage.getItem('zichan.transactions.filterPreset');
    if (!raw) return;
    accountSessionStorage.removeItem('zichan.transactions.filterPreset');
    try {
      const preset = JSON.parse(raw) as Partial<TransactionFilters>;
      setFilters((cur) => {
        if (preset.range && preset.dateFrom === undefined && preset.dateTo === undefined) {
          const dates = dateRangeForPreset(preset.range, localToday());
          return { ...cur, ...preset, dateFrom: dates.from, dateTo: dates.to };
        }
        return { ...cur, ...preset };
      });
      /*
       * 报表页“在流水页整理”带过来的分类条件也要有归属：没有 `categoryDrill` 就没有
       * 面包屑，用户会看到一个没有出口的分类筛选——那正是这次要修的那个 bug。
       * 区间按预设放，所以这里把 before/after 都设成同一个值，退出时不会被改。
       */
      const parent = preset.parentCategory && preset.parentCategory !== 'all' ? preset.parentCategory : '';
      const child = preset.category && preset.category !== 'all' ? preset.category : '';
      if (parent || child) {
        const rangeFields = {
          range: preset.range ?? DEFAULT_FILTERS.range,
          dateFrom: preset.dateFrom,
          dateTo: preset.dateTo,
        };
        /* 一级缺了就留空，渲染时按二级的归属补上（旧格式的预设只有 `category`）。 */
        setCategoryDrill({ parent, child, before: rangeFields, after: rangeFields });
      }
    } catch {
      // Ignore stale navigation payloads.
    }
  }, [setFilters]);
  useEffect(() => {
    if (!snap) return;
    let active = true;
    void previewScheduledBacklog(store)
      .then((rows) => { if (active) setScheduledBacklog(rows); })
      .catch(() => { if (active) setScheduledBacklog([]); });
    return () => { active = false; };
  }, [snap, store]);
  useEffect(() => {
    const openQuickTransaction = () => {
      if (!canNavigateWorkspace()) return;
      // The live event also consumes the pending request when this page is already mounted.
      try { accountSessionStorage.removeItem('zichan.quickTransaction'); } catch { /* Storage may be unavailable. */ }
      setEntryFields({});
      setEntryGeneration((current) => current + 1);
      setTab('records');
      setEditingTx(null);
      setRefundDraft(null);
      setTemplateDraft(null);
      setEditingTx('new');
    };
    if (entryOnly) openQuickTransaction();
    try {
      if (accountSessionStorage.getItem('zichan.quickTransaction') === '1') {
        accountSessionStorage.removeItem('zichan.quickTransaction');
        openQuickTransaction();
      }
      const firstRun = accountSessionStorage.getItem('zichan.postFirstRun');
      if (firstRun === 'account-setup' || firstRun === 'quick-expense') {
        accountSessionStorage.removeItem('zichan.postFirstRun');
        setTab(firstRun === 'account-setup' ? 'accounts' : 'records');
      }
    } catch {
      // Ignore storage failures; the live event below still works.
    }
    window.addEventListener('zichan:quick-transaction', openQuickTransaction);
    return () => window.removeEventListener('zichan:quick-transaction', openQuickTransaction);
  }, [entryOnly, setTab]);
  const visibleTabs: [Tab, string][] = usesAccounts
    ? [
      ['records', '流水'],
      ...(!compactView ? [['accounts', '账户'] as [Tab, string]] : []),
      ['budget', '预算'],
      ['bills', '账单与还款'],
      ...(!compactView || tab === 'dca' ? [['dca', '定投'] as [Tab, string]] : []),
    ]
    : [['records', '支出']];
  const activeTab: Tab = accountsOnly ? 'accounts' : !usesAccounts ? 'records' : (compactView && tab === 'accounts' ? 'records' : tab);
  useEffect(() => {
    if (!entryOnly && !accountsOnly) window.dispatchEvent(new CustomEvent('zichan:transaction-tab', { detail: activeTab }));
  }, [activeTab, entryOnly, accountsOnly]);
  const viewFilters = useMemo<TransactionFilters>(() => {
    if (usesAccounts) return filters;
    return {
      ...filters,
      type: 'expense',
      accountId: 'all',
    };
  }, [filters, usesAccounts]);
  const queryAsOf = snap ? ledgerAsOfDate(snap) : todayDate();
  const accountQuery = useRef(new QueryGeneration());
  const queryDateRange = transactionDateRange(queryAsOf, viewFilters);
  const browseInput = useMemo<TransactionBrowseInput>(() => ({
    from: queryDateRange.from,
    to: queryDateRange.to,
    type: viewFilters.type === 'all' ? undefined : viewFilters.type,
    excludeTypes: usesAccounts ? undefined : ['transfer', 'adjustment'],
    category: viewFilters.category === 'all' ? undefined : viewFilters.category,
    parentCategory: !viewFilters.parentCategory || viewFilters.parentCategory === 'all' ? undefined : viewFilters.parentCategory,
    accountId: viewFilters.accountId === 'all' ? undefined : viewFilters.accountId,
    payeeId: !viewFilters.payeeId || viewFilters.payeeId === 'all' ? undefined : viewFilters.payeeId,
    tagId: !viewFilters.tagId || viewFilters.tagId === 'all' ? undefined : viewFilters.tagId,
    status: !viewFilters.status || viewFilters.status === 'all' ? undefined : viewFilters.status,
    // Keep the user's decimal text intact. The repository validates finite
    // Decimal values and reports invalid input through transactionReadError.
    amountMin: viewFilters.amountMin?.trim() || undefined,
    amountMax: viewFilters.amountMax?.trim() || undefined,
    search: viewFilters.search,
    advanced: viewFilters.advanced ? {
      groups: viewFilters.advanced.groups.map((group) => ({
        conditions: group.conditions.map(({ field, op, value, value2 }) => ({ field, op, value, value2 })),
      })),
    } : undefined,
    recordState: 'active',
  }), [queryDateRange.from, queryDateRange.to, usesAccounts, viewFilters]);
  const browseKey = useMemo(() => JSON.stringify(browseInput), [browseInput]);
  const hasBrowseFilter = Boolean(
    browseInput.type
    || browseInput.category
    || browseInput.parentCategory
    || browseInput.accountId
    || browseInput.payeeId
    || browseInput.tagId
    || browseInput.status
    || browseInput.amountMin
    || browseInput.amountMax
    || browseInput.search?.trim()
    || browseInput.advanced?.groups.length,
  );
  useEffect(() => {
    if (!snap) return;
    const controller = new AbortController();
    let cancelled = false;
    const month = queryAsOf.slice(0, 7);
    const summaryRange = trendRange(month, trendMonths);
    const today = localToday();
    const week = dateRangeForPreset('this_week', today);
    summaryRange.from = [summaryRange.from, week.from ?? today].sort()[0]!;
    summaryRange.to = [summaryRange.to, week.to ?? today].sort().at(-1)!;
    setTransactionPageBusy(true);
    setTransactionReadError('');
    void Promise.all([
      loadTransactionBrowseRange((input) => store.transactionBrowsePage(input), browseInput, controller.signal),
      store.transactionBrowseAggregate(browseInput),
      store.transactionReportAggregate(summaryRange),
      store.transactions.list({ where: { type: 'expense' }, orderBy: 'date', desc: true, limit: 1000 }),
    ]).then(([page, filteredAggregates, summaryAggregates, recommendationTransactions]) => {
      if (!cancelled) {
        setTransactionRead({
          browseKey,
          revealMatches: hasBrowseFilter,
          page,
          filteredAggregates,
          summaryAggregates,
          recommendationTransactions,
        });
        const visibleIds = new Set(page.transactions.map((transaction) => transaction.id));
        setSelectedIds((current) => current.filter((id) => visibleIds.has(id)));
      }
    }).catch((error) => {
      if (!cancelled) {
        setTransactionRead(null);
        setTransactionReadError(error instanceof Error ? error.message : String(error));
      }
    }).finally(() => {
      if (!cancelled) setTransactionPageBusy(false);
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [browseInput, browseKey, hasBrowseFilter, queryAsOf, rev, snap, store, trendMonths]);
  useLayoutEffect(() => {
    const anchor = chartScrollAnchor.current;
    const el = chartAnchorRef.current;
    if (!anchor || !el) return;
    const delta = el.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) > 0.5 && typeof window.scrollBy === 'function') {
      try {
        window.scrollBy({ top: delta, left: 0, behavior: 'instant' });
      } catch {
        window.scrollBy(0, delta);
      }
    }
    if (!transactionPageBusy && transactionRead?.browseKey === browseKey) {
      chartScrollAnchor.current = null;
    }
  }, [browseKey, categoryDrill, recordView, transactionPageBusy, transactionRead]);
  useEffect(() => {
    if (!showVoided) {
      setVoidedPage(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    void loadTransactionBrowseRange((input) => store.transactionBrowsePage(input), {
      from: queryDateRange.from,
      to: queryDateRange.to,
      recordState: 'voided',
      excludeTypes: usesAccounts ? undefined : ['transfer', 'adjustment'],
    }, controller.signal).then((page) => {
      if (!cancelled) setVoidedPage(page);
    }).catch((error) => {
      if (!cancelled) setTransactionReadError(error instanceof Error ? error.message : String(error));
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [queryDateRange.from, queryDateRange.to, rev, showVoided, store, usesAccounts]);
  useEffect(() => {
    if (activeTab !== 'budget' || !snap) return;
    let cancelled = false;
    const firstBudgetMonth = snap.budgetCategories
      .filter((row) => !row.isDeleted)
      .map((row) => row.month)
      .sort()[0];
    void store.transactionReportAggregate({
      from: firstBudgetMonth ? `${firstBudgetMonth}-01` : undefined,
      to: `${budgetMonth.slice(0, 4)}-12-31`,
    }).then((rows) => {
      if (!cancelled) setBudgetAggregates(rows);
    }).catch((error) => {
      if (!cancelled) setTransactionReadError(error instanceof Error ? error.message : String(error));
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, budgetMonth, rev, snap, store]);
  useEffect(() => {
    if (!usesAccounts) {
      setAccountBalanceAggregates([]);
      return;
    }
    let cancelled = false;
    setAccountBalancesBusy(true);
    setAccountBalanceError('');
    void store.accountBalanceAggregates()
      .then((rows) => {
        if (!cancelled) setAccountBalanceAggregates(rows);
      })
      .catch((error) => {
        if (!cancelled) setAccountBalanceError(error instanceof Error ? error.message : String(error));
      }).finally(() => {
        if (!cancelled) setAccountBalancesBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rev, store, usesAccounts]);
  const accountBalanceRows = useMemo<AccountBalanceVM[]>(() => {
    if (!snap) return [];
    return accountBalanceAggregates
      .map((row) => ({
        accountId: row.accountId,
        accountName: snap.accounts.find((account) => account.id === row.accountId)?.name ?? row.accountId,
        assetId: row.assetId,
        assetCode: snap.assets.find((asset) => asset.id === row.assetId)?.code ?? row.assetId,
        amount: row.amounts.reduce((total, amount) => total.plus(amount), D(0)).toString(),
      }))
      .sort((left, right) => left.accountName.localeCompare(right.accountName) || left.assetCode.localeCompare(right.assetCode));
  }, [accountBalanceAggregates, snap]);
  const fundAccountsForRead = snap?.accounts.filter((account) => !account.isDeleted && !isLegacyExternalAccount(account)) ?? [];
  const selectedAccountForRead = fundAccountsForRead.find((account) => account.id === accountId)?.id
    ?? (compactView ? '' : (fundAccountsForRead.find((account) => account.id === accountBalanceRows[0]?.accountId)?.id ?? fundAccountsForRead[0]?.id ?? ''));
  const selectedAssetForRead = assetId === 'all' ? undefined : assetId;
  const expectedAccountLedgerKey = `${selectedAccountForRead}\0${selectedAssetForRead ?? ''}\0${accountRange.from ?? ''}\0${accountRange.to ?? ''}`;
  useEffect(() => {
    const gate = accountQuery.current;
    gate.reset();
    if (activeTab !== 'accounts' || !selectedAccountForRead) return;
    const token = gate.start()!;
    let cancelled = false;
    setAccountLedgerBusy(true);
    setAccountLedgerError('');
    void store.accountLedgerPage({
      accountId: selectedAccountForRead,
      assetId: selectedAssetForRead,
      from: accountRange.from,
      to: accountRange.to,
      limit: 100,
    }).then((page) => {
      if (!cancelled) { setAccountLedgerPage(page); setAccountLedgerKey(expectedAccountLedgerKey); }
    }).catch((error) => {
      if (!cancelled) setAccountLedgerError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      gate.finish(token);
      if (!cancelled) setAccountLedgerBusy(false);
    });
    return () => {
      cancelled = true;
      gate.reset();
    };
  }, [
    activeTab,
    expectedAccountLedgerKey,
    accountRange.from,
    accountRange.to,
    rev,
    selectedAccountForRead,
    selectedAssetForRead,
    store,
  ]);
  const pageSnap = useMemo<Snapshot | null>(() => {
    if (!snap || !transactionRead) return null;
    return {
      ...snap,
      transactions: transactionRead.page.transactions,
      transactionSplits: transactionRead.page.transactionSplits,
      refundAllocations: transactionRead.page.refundAllocations,
      attachments: transactionRead.page.attachments,
      reconciliationItems: transactionRead.page.reconciliationItems,
      reconciliationSessions: snap.reconciliationSessions,
      scheduledTransactions: usesAccounts
        ? snap.scheduledTransactions
        : snap.scheduledTransactions.filter((schedule) => schedule.type !== 'transfer'),
    };
  }, [snap, transactionRead, usesAccounts]);
  const transactionEditor = useTransactionEditor(store, pageSnap, editingTx === 'new' ? refundDraft : editingTx, rev);
  const vm = useMemo(() => (
    snap && pageSnap && transactionRead
      ? buildTransactionsFromReadModel(snap, viewFilters, {
        page: pageSnap,
        summaryAggregates: transactionRead.summaryAggregates,
        trendMonths,
        filteredAggregates: transactionRead.filteredAggregates,
        filteredCount: transactionRead.page.totalCount,
        accountBalances: accountBalanceRows,
      })
      : null
  ), [accountBalanceRows, pageSnap, snap, transactionRead, trendMonths, viewFilters]);
  if (!snap || !transactionRead || !vm || !pageSnap) return entryOnly
    ? <ActionSheet title="记一笔" onClose={() => onEntryClose?.()} actions={[]}><p role={transactionReadError ? 'alert' : 'status'}>{transactionReadError ? `流水读取失败：${transactionReadError}。请关闭后重试。` : '正在读取记账资料…'}</p></ActionSheet>
    : transactionReadError
    ? <div role="alert" className="zc-alert is-danger">流水读取失败：{transactionReadError}。请刷新页面重试。</div>
    : <div role="status" className="zc-ledger-loading">正在加载当前范围全部流水…</div>;
  const readyTransactionRead = transactionRead;
  const readySnap = pageSnap;
  const readyVm = vm;
  /*
   * 渲染用的下钻视图：一级优先取状态里的值，缺了就按二级的归属补上——报表页
   * “在流水页整理”带过来的旧格式预设只有 `category`。补在渲染层而不是状态里，
   * 是因为分类目录要等快照到位才拿得到。
   */
  const drillView: CategoryDrill | null = categoryDrill
    ? { ...categoryDrill, parent: categoryDrill.parent || (categoryDrill.child ? rootCategoryId(categoryDrill.child, readySnap.categories) : '') }
    : null;

  const asOf = ledgerAsOfDate(readySnap);
  const activeDateRange = transactionDateRange(asOf, viewFilters);
  const activeDateValue: DateRangeValue = { preset: viewFilters.range, from: activeDateRange.from, to: activeDateRange.to };
  const activeFilterCount = [
    viewFilters.type !== 'all',
    viewFilters.category !== 'all' || Boolean(viewFilters.parentCategory && viewFilters.parentCategory !== 'all'),
    viewFilters.accountId !== 'all',
    Boolean(viewFilters.payeeId && viewFilters.payeeId !== 'all'),
    Boolean(viewFilters.tagId && viewFilters.tagId !== 'all'),
    Boolean(viewFilters.status && viewFilters.status !== 'all'),
    Boolean(viewFilters.amountMin),
    Boolean(viewFilters.amountMax),
    Boolean(viewFilters.search.trim()),
    Boolean(viewFilters.advanced?.groups.length),
  ].filter(Boolean).length;
  const selectedAccountId = selectedAccountForRead;
  const selectedAssetId = assetId === 'all' ? undefined : assetId;
  const accountLedgerCurrent = accountLedgerKey === expectedAccountLedgerKey;
  const ledger = (accountLedgerCurrent ? accountLedgerPage?.rows ?? [] : []).map((row) => {
    const asset = readySnap.assets.find((item) => item.id === row.assetId);
    const quantity = D(row.postingAmount);
    const displayAmount = `${quantity.isZero() ? '' : quantity.isNegative() ? '−' : '+'}${fmtAmount(quantity.abs(), asset?.decimals ?? 8)}`;
    if (row.conversion) {
      const { chain, step } = row.conversion;
      const fromCode = readySnap.assets.find((asset) => asset.id === step.fromAssetId)?.code ?? step.fromAssetId;
      const toCode = readySnap.assets.find((asset) => asset.id === step.toAssetId)?.code ?? step.toAssetId;
      const typeLabel: Record<string, string> = {
        buy: '买入', sell: '卖出', swap: '资产互换', exchange: '换汇',
        dca: '定投', deposit: '入金', withdraw: '提现',
      };
      return {
        id: row.entryId,
        title: chain.title || `${fromCode} → ${toCode}`,
        categoryLabel: typeLabel[chain.type] ?? '资产转换',
        date: row.date,
        statusLabel: '已记录',
        amount: row.postingAmount,
        displayAmount,
        balance: row.balance,
        assetCode: asset?.code ?? row.assetId,
      };
    }
    const transaction = row.transaction;
    if (!transaction) return null;
    const specialCategoryLabel = transaction.type === 'transfer'
      ? '转账'
      : transaction.type === 'adjustment' ? '对账调整' : undefined;
    return {
      id: row.entryId,
      title: transactionSummaryTitle(
        transaction,
        readySnap.payees,
        specialCategoryLabel ?? categoryName(transaction.category, readySnap.categories),
      ),
      categoryLabel: specialCategoryLabel ?? categoryLabel(transaction.category, readySnap.categories),
      date: transaction.date,
      statusLabel: row.reconciliationStatus === 'reconciled'
        ? '已对账'
        : row.reconciliationStatus === 'partially_reconciled'
          ? '部分对账'
          : row.reconciliationStatus === 'pending' ? '待核实' : '已记录',
      amount: row.postingAmount,
      displayAmount,
      balance: row.balance,
      assetCode: asset?.code ?? row.assetId,
    };
  }).filter((row): row is NonNullable<typeof row> => row !== null);
  const budgetRows = budgetAggregates
    ? buildBudgetMonthFromAggregates(readySnap, budgetMonth, budgetAggregates)
    : buildBudgetMonth(readySnap, budgetMonth);
  const budgetYearRows = Array.from({ length: 12 }, (_, index) => {
    const month = `${budgetMonth.slice(0, 4)}-${String(index + 1).padStart(2, '0')}`;
    const rows = budgetAggregates
      ? buildBudgetMonthFromAggregates(readySnap, month, budgetAggregates)
      : buildBudgetMonth(readySnap, month);
    return { month, rows, planned: rows.reduce((total, row) => total.plus(row.available), D(0)), actual: rows.reduce((total, row) => total.plus(row.actual), D(0)) };
  });
  const billOccurrences = buildScheduleOccurrences(readySnap, billRange);
  const scheduleById = new Map(readySnap.scheduledTransactions.map((schedule) => [schedule.id, schedule]));
  const executionHistory = [...readySnap.scheduledExecutions]
    .filter((execution) => !execution.isDeleted)
    .sort((left, right) =>
      (right.attemptedAt ?? right.updatedAt).localeCompare(left.attemptedAt ?? left.updatedAt))
    .slice(0, 50);
  const accountAssets = [...new Set([...readyVm.accountBalances.filter((b) => b.accountId === selectedAccountId).map((b) => b.assetId),
    ...readySnap.accounts.filter((account) => account.id === selectedAccountId && account.openingAssetId).map((account) => account.openingAssetId!)])];
  const activeTemplates = readySnap.transactionTemplates
    .filter((t) => !t.isDeleted && t.isActive && (usesAccounts || t.type === 'expense'))
    .sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100) || a.name.localeCompare(b.name));
  const firstTemplate = activeTemplates[0];
  const tagName = (id: string) => {
    const t = readySnap.transactionTags.find((x) => x.id === id);
    return t ? (t.groupName ? `${t.groupName}/${t.name}` : t.name) : id;
  };
  const locationName = (tx: Transaction) =>
    tx.locationId ? readySnap.transactionLocations.find((l) => l.id === tx.locationId)?.name ?? tx.locationName ?? tx.locationId : tx.locationName;
  const txAttachments = (txId: string) => readySnap.attachments.filter((a) => !a.isDeleted && a.entityType === 'transaction' && a.entityId === txId);
  const isLeafCategory = (category: string) => isLeafTransactionCategory(category, readySnap);
  const savedViews = readySnap.transactionSavedViews
    .filter((v) => !v.isDeleted && v.isActive)
    .sort((a, b) => Number(b.isPinned ?? false) - Number(a.isPinned ?? false) || (a.sortOrder ?? 100) - (b.sortOrder ?? 100) || a.name.localeCompare(b.name));

  function openNewTransaction() {
    if (!canNavigateWorkspace()) return;
    setEntryGeneration((current) => current + 1);
    setEntryFields({});
    setQuickExpenseOpen(false);
    setQuickTemplate(null);
    setRefundDraft(null);
    setTemplateDraft(null);
    setEditingTx('new');
  }

  async function loadMoreAccountLedger() {
    if (!accountLedgerCurrent || !accountLedgerPage?.hasMore || !accountLedgerPage.nextCursor || accountLedgerBusy || !selectedAccountId) return;
    const gate = accountQuery.current;
    const token = gate.start();
    if (!token) return;
    setAccountLedgerBusy(true);
    setAccountLedgerError('');
    try {
      const page = await store.accountLedgerPage({
        accountId: selectedAccountId,
        assetId: selectedAssetId,
        from: accountRange.from,
        to: accountRange.to,
        cursor: accountLedgerPage.nextCursor,
        startingBalances: accountLedgerPage.nextStartingBalances,
        limit: 100,
      });
      setAccountLedgerPage((current) => gate.current(token) && current ? mergeAccountLedgerPage(current, page) : current);
    } catch (error) {
      if (gate.current(token)) setAccountLedgerError(error instanceof Error ? error.message : String(error));
    } finally {
      if (gate.current(token)) setAccountLedgerBusy(false);
      gate.finish(token);
    }
  }

  function openTransaction(transaction: Transaction) {
    if (!canNavigateWorkspace()) return;
    if (transaction.type === 'adjustment' && transaction.reconciliationSessionId) {
      const session = readySnap.reconciliationSessions.find((row) => row.id === transaction.reconciliationSessionId);
      if (session) {
        openAccountTask({ kind: 'reconcile', session, accountId: session.accountId, assetId: session.assetId });
        return;
      }
    }
    setEditingTx(transaction);
  }

  /** The refund rows of one expense, newest first. Available even on a 支出-scoped page. */
  function refundsOf(original: Transaction): RefundRowSummary[] {
    return readyTransactionRead.page.refundsByOriginal[original.id] ?? [];
  }

  function assetCodeOf(assetId: string): string {
    return readySnap.assets.find((asset) => asset.id === assetId)?.code ?? assetId;
  }

  /**
   * Refund rows are filtered out of a 支出-scoped page, so the refund being edited
   * is fetched on demand rather than read out of the snapshot.
   */
  async function openRefundEditor(refundId: string) {
    const refund = await store.transactions.get(refundId);
    setRefundHistoryFor(null);
    if (refund) setEditingTx(refund);
  }

  /**
   * What is still refundable. `excludeRefundId` answers the same question from the
   * point of view of one refund being edited, which must not count itself.
   */
  function remainingRefundAmount(original: Transaction, excludeRefundId?: string): string {
    if (original.type !== 'expense' || !isTransactionActive(original)) return '0';
    const refunded = refundsOf(original)
      .filter((refund) => refund.id !== excludeRefundId)
      .reduce((total, refund) => total.plus(refund.appliedAmount), D(0));
    const remaining = D(original.amount).minus(refunded);
    return (remaining.gt(0) ? remaining : D(0)).toString();
  }

  function startRefund(original: Transaction) {
    if (!canNavigateWorkspace()) return;
    const remaining = remainingRefundAmount(original);
    if (D(remaining).lte(0)) return;
    const now = new Date();
    const zone = readySnap.setting?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const description = original.description ?? original.merchant ?? categoryLabel(original.category, readySnap.categories);
    setRefundDraft({
      id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false,
      date: dayOfInstant(now, zone),
      time: new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(now),
      timezone: zone,
      type: 'refund',
      category: original.category,
      amount: remaining,
      assetId: original.assetId,
      accountId: original.accountId,
      payeeId: original.payeeId,
      merchant: original.merchant,
      description: `退款 · ${description}`,
      tagIds: original.tagIds,
      locationId: original.locationId,
      locationName: original.locationName,
      status: 'cleared',
      refundForId: original.id,
      refundAppliedAmount: remaining,
      refundAppliedAssetId: original.assetId,
      recordState: 'active',
    });
    setEditingTx('new');
  }

  async function saveCurrentView(nameInput: string) {
    const name = nameInput.trim();
    if (!name) return;
    const saved: TransactionSavedView = {
      id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false,
      name,
      queryJson: JSON.stringify(viewFilters),
      sortOrder: savedViews.length + 1,
      isPinned: true,
      isActive: true,
    };
    await store.runInAuditBatch(
      `保存筛选“${saved.name}”`,
      (transactionStore) => transactionStore.transactionSavedViews.put(saved),
    );
    setSavedViewName('本月常用查询');
    setSavedViewError('');
    bump();
  }

  function clearOtherFilters() {
    setFilters((current) => ({ ...DEFAULT_FILTERS, range: current.range, dateFrom: current.dateFrom, dateTo: current.dateTo }));
    setCategoryDrill(null);
    setSelectedIds([]);
    setSavedViewError('');
  }

  function applySavedView(view: TransactionSavedView) {
    try {
      const parsed = JSON.parse(view.queryJson) as Partial<TransactionFilters>;
      setFilters({ ...DEFAULT_FILTERS, ...parsed });
      /* 保存的查询自带它自己的分类条件，所以环的下钻状态不再成立——留着的话
       * 面包屑会指着一个已经不在生效的筛选。 */
      setCategoryDrill(null);
      setSelectedIds([]);
    } catch {
      setSavedViewError('保存的筛选条件无法解析，请删除后重新保存。');
    }
  }

  /*
   * 筛选行里手动改分类。两件事都要做，缺一个就会留下一个「点了等于没点」的筛选：
   *
   * - **清空时连一级一起清。** 之前只把 `category` 置回 all，`parentCategory` 留着，
   *   于是控件写着「全部分类」而列表仍按那个板块筛——界面上既没生效提示，也没有出口。
   *   选了二级时仍然记下它的一级：那时一级只是归属，写上是为了防止与别处的一级筛选
   *   打架（下钻到 A 后再从控件里挑 B 的二级，两个条件同时生效会得到空列表）。
   * - **环的下钻不再成立。** 下钻是它写进筛选的，用户自己改了分类后就该让位（与
   *   `applySavedView` 同一条规矩），否则面包屑会指着一个已经不在生效的筛选。但新值
   *   仍落在下钻那一层里时（下钻到板块后又选了它的二级）下钻继续有效，面包屑和它记着
   *   的区间都不该丢。
   */
  function changeCategoryFilter(next: string) {
    const isParent = next !== '' && allCategories(readySnap.categories, { includeCatalog: true, includeInactive: true })
      .some((category) => category.parentId === next);
    setCategoryDrill((drill) => {
      if (!drill) return null;
      const parent = drill.parent || (drill.child ? rootCategoryId(drill.child, readySnap.categories) : '');
      const nextParent = next ? (isParent ? next : rootCategoryId(next, readySnap.categories)) : '';
      const stillInside = next !== '' && parent === nextParent && (isParent ? !drill.child : (!drill.child || drill.child === next));
      return stillInside ? drill : null;
    });
    setFilters((current) => (!next
      ? { ...current, category: 'all', parentCategory: 'all' }
      : isParent
        ? { ...current, category: 'all', parentCategory: next }
        : { ...current, category: next, parentCategory: rootCategoryId(next, readySnap.categories) }));
  }

  async function removeSavedView(view: TransactionSavedView) {
    const compensation = await deleteTransactionSavedView(store, view.id, view.version);
    bump();
    undo.offer(`保存筛选“${view.name}”已删除`, async () => {
      await restoreDeletedTransactionSavedView(store, compensation);
      bump();
    });
  }

  async function renameSavedView(view: TransactionSavedView, name: string) {
    const next = name.trim();
    if (!next) return;
    await store.runInAuditBatch(
      `重命名保存筛选“${view.name}”`,
      (transactionStore) => transactionStore.transactionSavedViews.put({ ...view, name: next }),
    );
    bump();
  }

  async function toggleSavedViewPin(view: TransactionSavedView) {
    await store.runInAuditBatch(
      `${view.isPinned ? '取消固定' : '固定'}保存筛选“${view.name}”`,
      (transactionStore) => transactionStore.transactionSavedViews.put({ ...view, isPinned: !view.isPinned }),
    );
    bump();
  }

  async function rememberLocation(store: SqlLedgerStore, entity: Transaction): Promise<Pick<Transaction, 'locationId' | 'locationName' | 'latitude' | 'longitude' | 'locationAccuracyMeters'>> {
    const name = entity.locationName?.trim();
    const coordinates = { latitude: entity.latitude, longitude: entity.longitude, locationAccuracyMeters: entity.locationAccuracyMeters };
    if (entity.locationId || !name) return { locationId: entity.locationId, locationName: name || entity.locationName, ...coordinates };
    if (name === '当前位置' && entity.latitude && entity.longitude) return { locationName: name, ...coordinates };
    const found = readySnap.transactionLocations.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (found) return { locationId: found.id, locationName: found.name, ...coordinates };
    const l = await store.transactionLocations.put({
      id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false,
      name, latitude: entity.latitude, longitude: entity.longitude, isActive: true,
    });
    return { locationId: l.id, locationName: l.name, ...coordinates };
  }

  async function prepareAttachments(
    store: SqlLedgerStore,
    txId: string,
    drafts: AttachmentDraft[] = [],
    namingContext?: AttachmentNamingContext,
  ) {
    const existing = await store.attachments.list({ where: { entityType: 'transaction', entityId: txId } });
    const existingIds = new Set(existing.map((row) => row.id));
    const usedNames = new Set(existing.map((row) => row.fileName.toLowerCase()));
    const prepared: PreparedAttachment[] = [];
    try {
      for (const draft of drafts.filter((row) => row.fileName && (row.contentBlob || row.sha256))) {
        const id = draft.id ?? newId();
        const isExisting = existingIds.has(id);
        const item = await prepareAttachmentDraft(store, id, draft, isExisting ? 'replace' : 'create', { requirePrivacyReview: !!draft.privacyReview });
        if (!isExisting && namingContext) {
          item.metadata.fileName = suggestAttachmentFileName(
            item.metadata.fileName,
            { ...namingContext, mimeType: item.metadata.mimeType },
            usedNames,
          );
        }
        prepared.push(item);
      }
    } catch (error) {
      await abortPreparedAttachments(store, prepared);
      throw error;
    }
    return {
      prepared,
      removeIds: existing.filter((row) => !new Set(prepared.map((item) => item.attachmentId)).has(row.id)).map((row) => row.id),
    };
  }

  async function saveTx(
    entity: Transaction | TransactionFormValue,
    activeStore: SqlLedgerStore = store,
    refresh = true,
  ): Promise<Transaction> {
    if (D(entity.amount).lte(0)) throw new Error('金额必须大于 0');
    const clean = { ...(entity as TransactionFormValue) };
    const drafts = clean.attachmentDrafts ?? [];
    const refundAllocationDrafts = clean.refundAllocationDrafts;
    delete clean.attachmentDrafts;
    delete clean.refundAllocationDrafts;
    let next: Transaction = { ...clean, status: clean.status ?? 'cleared' };
    if (next.type === 'transfer') {
      if (!next.accountId || !next.transferAccountId) throw new Error('转账需要填写转出和转入账户');
      next = {
        ...next,
        category: next.category || 'other_expense',
        transferAssetId: next.transferAssetId || next.assetId,
        transferAmount: next.transferAmount || next.amount,
      };
    } else if (next.type !== 'adjustment') {
      if (!isLeafCategory(next.category)) throw new Error('请选择二级分类，不能直接选择一级分类');
      const catType = metaCategoryType(next.category, readySnap.categories) ?? categoryType(next.category, readySnap);
      const expectedCategoryType = next.type === 'refund' ? 'expense' : next.type as 'income' | 'expense';
      if (catType !== expectedCategoryType) throw new Error('分类与收入/支出类型不匹配');
      next = { ...next, transferAssetId: undefined, transferAccountId: undefined, transferAmount: undefined };
    }
    if (next.locationId) {
      const location = readySnap.transactionLocations.find((row) => row.id === next.locationId);
      if (location) {
        next = {
          ...next,
          locationName: location.name,
          latitude: location.latitude,
          longitude: location.longitude,
          locationAccuracyMeters: undefined,
        };
      }
    }
    const before = await activeStore.transactions.get(next.id);
    const beforeAttachments = before
      ? await activeStore.attachments.list({ includeDeleted: true, where: { entityType: 'transaction', entityId: next.id } })
      : [];
    const attachmentPlan = await prepareAttachments(activeStore, next.id, drafts, {
      date: next.date,
      summary: next.merchant?.trim() || next.description?.trim() || categoryLabel(next.category, readySnap.categories),
      fallbackLabel: '凭证',
    });
    let committed = false;
    let saved: Transaction;
    try {
      saved = await activeStore.runInAuditBatch('保存流水及附件', async (transactionStore) => {
        const tagIds = await resolveTransactionTags(transactionStore, next.tagIds);
        const payeeId = await rememberTransactionPayee(transactionStore, next);
        const loc = await rememberLocation(transactionStore, next);
        const transaction = (await saveTransactionAggregate(transactionStore, {
          transaction: { ...next, tagIds, payeeId, ...loc },
          expectedVersion: next.version,
          refundAllocations: next.type === 'refund' && next.refundAllocationMode === 'specified'
            ? refundAllocationDrafts
            : undefined,
        })).transaction;
        for (const prepared of attachmentPlan.prepared) {
          await commitPreparedAttachment(transactionStore, prepared, 'transaction', transaction.id);
        }
        for (const id of attachmentPlan.removeIds) {
          const attachment = beforeAttachments.find((row) => row.id === id);
          if (attachment) await transactionStore.attachments.remove(id, attachment.version);
        }
        return transaction;
      });
      committed = true;
      await finalizePreparedAttachments(activeStore, attachmentPlan.prepared);
      await reconcileAttachmentStorage(activeStore);
    } catch (error) {
      if (!committed) await abortPreparedAttachments(activeStore, attachmentPlan.prepared);
      throw error;
    }
    if (refresh) {
      bump();
      if (!before) {
        setOnboarding((current) => current ? updateOnboarding(current, { firstTransactionRecorded: true, dismissed: current.dismissed || (!compactView && !current.firstTransactionRecorded) }) : current);
        undo.offer(`已保存${saved.type === 'refund' ? '退款' : '流水'}`, async () => {
          await voidTransaction(store, saved.id, '撤销刚才的新增');
          bump();
        });
      } else {
        undo.offer('已保存流水修改', async () => {
          const current = await store.transactions.get(saved.id);
          if (!current || current.version !== saved.version) throw new Error('该流水后来又被修改，不能直接撤销');
          await store.transaction(async (transactionStore) => {
            await persistTransaction(transactionStore, { ...before, version: current.version });
            const currentAttachments = await transactionStore.attachments.list({ includeDeleted: true, where: { entityType: 'transaction', entityId: saved.id } });
            const oldIds = new Set(beforeAttachments.map((row) => row.id));
            for (const attachment of beforeAttachments) await transactionStore.attachments.put({ ...attachment, isDeleted: false });
            for (const attachment of currentAttachments.filter((row) => !row.isDeleted && !oldIds.has(row.id))) await transactionStore.attachments.remove(attachment.id, attachment.version);
          });
          await reconcileAttachmentStorage(store);
          bump();
        });
      }
    }
    return saved;
  }

  function createFromTemplate(tpl: TransactionTemplate) {
    const tx: Transaction = {
      id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false,
      date: todayDate(),
      time: new Date().toTimeString().slice(0, 5),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '系统默认',
      type: tpl.type,
      category: tpl.category,
      amount: tpl.amount || '0',
      assetId: tpl.assetId || moduleCurrencyId(readySnap.setting, 'transaction', readySnap.assets[0]?.id || ''),
      accountId: usesAccounts ? tpl.accountId : undefined,
      payeeId: tpl.payeeId,
      merchant: tpl.merchant,
      description: tpl.description ?? tpl.name,
      tagIds: tpl.tagIds,
      locationId: tpl.locationId,
      note: tpl.note,
      status: 'cleared',
    };
    setQuickExpenseOpen(false);
    setQuickTemplate(null);
    setRefundDraft(null);
    setTemplateDraft(tx);
    setEditingTx('new');
  }

  function openCategoryPacks() {
    try {
      accountSessionStorage.setItem('zichan.manage.target', JSON.stringify({ tab: 'transactionCategories', categoryMode: 'quick' }));
    } catch { /* Navigation remains available without session storage. */ }
    window.dispatchEvent(new CustomEvent('zichan:navigate', { detail: { screen: 'manage' } }));
  }

  function openTemplateCenter() {
    try {
      accountSessionStorage.setItem('zichan.manage.target', JSON.stringify({ tab: 'other', otherTab: 'templates' }));
    } catch { /* Navigation remains available without session storage. */ }
    window.dispatchEvent(new CustomEvent('zichan:navigate', { detail: { screen: 'manage' } }));
  }

  function openOwnTemplate() {
    const recent = readyTransactionRead.recommendationTransactions.find((transaction) => isTransactionActive(transaction) && transaction.type !== 'refund' && transaction.type !== 'adjustment' && transaction.type !== 'transfer')
      ?? readySnap.transactions.find((transaction) => isTransactionActive(transaction) && transaction.type !== 'refund' && transaction.type !== 'adjustment' && transaction.type !== 'transfer');
    if (!recent) return;
    setCreatingOwnTemplate({
      id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false,
      name: recent.description?.trim() || categoryLabel(recent.category, readySnap.categories),
      type: recent.type, category: recent.category, assetId: recent.assetId,
      accountId: recent.accountId, payeeId: recent.payeeId, merchant: recent.merchant,
      description: recent.description, tagIds: recent.tagIds, locationId: recent.locationId,
      sortOrder: 100, isActive: true,
    });
  }

  function dismissOnboarding() {
    setOnboarding((current) => current ? updateOnboarding(current, { dismissed: true }) : current);
    setShowFirstEntryGuide(false);
  }

  function finishOnboarding() {
    setOnboarding((current) => current ? completeOnboarding(current) : current);
    setShowFirstEntryGuide(false);
  }

  function showGuideStep(step: number) {
    setOnboarding((current) => current ? updateOnboarding(current, { mobileStep: step }) : current);
  }

  async function saveQuickExpense(draft: QuickExpenseDraft) {
    await saveTx({
      id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false,
      date: draft.date,
      time: draft.time,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '系统默认',
      type: 'expense',
      category: draft.category,
      amount: D(draft.amount).abs().toString(),
      amountExpression: draft.amountExpression,
      grossAmount: draft.grossAmount,
      subsidyAmount: draft.subsidyAmount,
      assetId: draft.assetId,
      description: draft.description,
      status: 'cleared',
      recordState: 'active',
    });
  }

  async function voidTx(entity: { id: string }) {
    const saved = await voidTransaction(store, entity.id);
    bump();
    undo.offer('流水已作废', async () => {
      const current = await store.transactions.get(saved.id);
      if (!current || current.version !== saved.version) throw new Error('该流水后来又被修改，不能直接恢复');
      await restoreTransaction(store, saved.id);
      bump();
    });
  }

  async function restoreTx(entity: Transaction) {
    const saved = await restoreTransaction(store, entity.id);
    bump();
    undo.offer('流水已恢复', async () => {
      const current = await store.transactions.get(saved.id);
      if (!current || current.version !== saved.version) throw new Error('该流水后来又被修改，不能直接撤销恢复');
      await voidTransaction(store, saved.id, '撤销刚才的恢复');
      bump();
    });
  }

  async function saveSplit(entity: TransactionSplit) {
    const parent = readySnap.transactions.find((t) => t.id === entity.transactionId);
    if (!parent) throw new Error('请选择原流水');
    if (parent.type === 'refund') throw new Error('退款请在退款表单中按原单项目分配，不能使用普通拆分');
    if (!isLeafCategory(entity.category)) throw new Error('请选择二级分类，不能直接选择一级分类');
    const others = readySnap.transactionSplits.filter((s) => !s.isDeleted && !s.isRemainder && s.transactionId === entity.transactionId && s.id !== entity.id);
    await saveTransactionAggregate(store, {
      transaction: parent,
      expectedVersion: parent.version,
      splits: [...others, { ...entity, isRemainder: false }],
    });
    bump();
  }

  async function deleteSplit(entity: TransactionSplit) {
    const parent = readySnap.transactions.find((row) => row.id === entity.transactionId);
    if (!parent) throw new Error('原流水不存在');
    const remaining = readySnap.transactionSplits.filter((row) => !row.isDeleted && !row.isRemainder && row.transactionId === parent.id && row.id !== entity.id);
    await saveTransactionAggregate(store, { transaction: parent, expectedVersion: parent.version, splits: remaining });
    bump();
  }

  async function materializeSchedule(s: ScheduledTransaction) {
    if (s.status !== 'active') return;
    if (!usesAccounts && s.type === 'transfer') throw new Error('轻量模式不生成转账流水，请在设置中切换到账户模式');
    await materializeScheduledTransaction(store, s.id);
    bump();
  }

  function openNewBill(preset: Record<string, string> = {}) {
    if (!canNavigateWorkspace()) return;
    setBillPreset(preset);
    setEditingSchedule('new');
  }

  async function handleBill(s: ScheduledTransaction, mode: 'mark' | 'record') {
    if (billActionBusy) return;
    setBillActionBusy(true); setBillActionError('');
    try {
      if (mode === 'record') await materializeSchedule(s);
      else {
        const occurrence = nextUnhandledScheduleOccurrence(s, readySnap.scheduledExecutions);
        if (!occurrence) throw new Error('账单计划已完成');
        const execution = await acknowledgeScheduledTransaction(store, s.id, occurrence.index);
        bump();
        billUndo.offer('本期已处理，未生成收支流水', async () => {
          const current = await store.scheduledExecutions.get(execution.id);
          if (!current || current.isDeleted || current.status !== 'skipped' || current.version !== execution.version) throw new Error('本期记录已变化，请刷新后查看');
          await store.runInAuditBatch('撤销账单处理标记', (transactionStore) => transactionStore.scheduledExecutions.put({ ...current, isDeleted: true }));
          bump();
        });
      }
      setBillDetailKey('');
    } catch (cause) { setBillActionError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBillActionBusy(false); }
  }

  async function retryScheduleExecution(executionId: string) {
    setRetryingExecutionId(executionId);
    try {
      await retryScheduledExecution(store, executionId);
      bump();
    } finally {
      setRetryingExecutionId('');
    }
  }

  async function saveBatchEdits(patch: BatchPatch) {
    const ids = new Set(selectedIds);
    const rows = readySnap.transactions.filter((t) => ids.has(t.id));
    if (rows.some((row) => row.type === 'adjustment' || transactionIsReconciled(readySnap, row.id))) {
      throw new Error('余额调整和已对账流水不能批量修改，请先在对账详情中解除对账');
    }
    const updates = rows.map((tx) => applyBatchPatch(tx, patch, readySnap, usesAccounts));
    const batch = await store.createAuditBatch({
      id: newId(),
      type: 'bulk_update',
      label: `批量修改 ${updates.length} 条流水`,
      entityCount: updates.length,
      summary: batchSummary(patch, readySnap),
    });
    await store.withAuditContext({ batchId: batch.id, source: 'local' }, async (store) => {
      await store.transaction(async (store) => {
        for (const next of updates) await persistTransaction(store, next);
      });
    });
    await store.finishAuditBatch(batch.id, { entityCount: updates.length, summary: batch.summary });
    setBatchOpen(false);
    setSelectedIds([]);
    bump();
  }

  /*
   * 从构成环下钻。环是「一级板块 → 二级细分」两级，左环画全部板块，右环画选中那一个
   * 板块的细分；所以一次下钻同时决定 `parentCategory`（一级）与 `category`（二级，可空）。
   *
   * 第一次下钻时区间一起收窄到本月——环画的就是本月这一块，不然「点一下看到的是
   * 全部时间里的所有该分类」会与刚才那个数字对不上。但已经在两级之间走的时候不再动
   * 区间，否则用户自己改过的范围会被悄悄改回本月。
   *
   * 轻量模式不渲染筛选行（`Filters` 只在资产模式下出现），所以下钻必须是**可撤销**、
   * 且当前层级必须写在屏幕上（面包屑）：否则点一下就把账本锁进一个看不见的筛选里。
   */
  function captureChartAnchor() {
    const el = chartAnchorRef.current;
    if (!el) return;
    chartScrollAnchor.current = { top: el.getBoundingClientRect().top };
  }

  function scrollToRecordsSmooth() {
    chartScrollAnchor.current = null;
    window.requestAnimationFrame(() => document.getElementById('transaction-records')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  function drillTo(parent: string, child: string) {
    if (child) chartScrollAnchor.current = null;
    else captureChartAnchor();
    const started = categoryDrill;
    const monthRange = dateRangeValue('this_month');
    setCategoryDrill({
      parent,
      child,
      before: started?.before ?? { range: filters.range, dateFrom: filters.dateFrom, dateTo: filters.dateTo },
      after: started?.after ?? { range: monthRange.preset, dateFrom: monthRange.from, dateTo: monthRange.to },
    });
    setFilters((current) => ({
      ...current,
      parentCategory: parent,
      category: child || 'all',
      ...(started ? {} : { range: monthRange.preset, dateFrom: monthRange.from, dateTo: monthRange.to }),
    }));
    setRecordView('list');
    setTrendFocus('');
    if (child) scrollToRecordsSmooth();
  }

  /*
   * 全清。区间只在它还是下钻当时设的那个值时才能放回原样——下钻之后用户
   * 自己改过区间，那就以用户为准，只清分类。
   */
  function clearCategoryDrill() {
    const drill = categoryDrill;
    const restoreRange = drill !== null
      && filters.range === drill.after.range
      && filters.dateFrom === drill.after.dateFrom
      && filters.dateTo === drill.after.dateTo;
    setFilters((current) => ({
      ...current,
      parentCategory: 'all',
      category: 'all',
      ...(drill && restoreRange ? drill.before : {}),
    }));
    setCategoryDrill(null);
  }

  /** 退一层：从细分退回它所属的板块（区间不动）。 */
  function stepBackToParent() {
    if (!categoryDrill) return;
    setCategoryDrill({ ...categoryDrill, child: '' });
    setFilters((current) => ({ ...current, category: 'all' }));
  }

  /* 点环上高亮的那一段就是「退回上一层」：细分 → 板块 → 全部。 */
  function toggleParentDrill(parent: string) {
    if (categoryDrill?.parent !== parent) drillTo(parent, '');
    else if (categoryDrill.child) { captureChartAnchor(); stepBackToParent(); }
    else { captureChartAnchor(); clearCategoryDrill(); }
  }

  function toggleChildDrill(parent: string, child: string) {
    if (categoryDrill?.parent === parent && categoryDrill.child === child) { captureChartAnchor(); stepBackToParent(); }
    else drillTo(parent, child);
  }

  const guideSteps = onboarding?.path === 'accounts'
    ? (['accounts', 'entry', 'categories', 'templates', 'navigation'] as const)
    : (['entry', 'categories', 'templates', 'navigation'] as const);
  // Keep the existing storage field so progress follows viewport changes and older guides.
  const guideStep = Math.min(Math.max(onboarding?.mobileStep ?? 0, 0), guideSteps.length - 1);
  const guideKind = guideSteps[guideStep];
  const hasEnabledCategoryPack = CATEGORY_PACKS.some((pack) => categoryPackState(pack, readySnap.categories).enabledCount > 0);

  const reopenGuideControl = onboarding && !onboarding.completed && !showFirstEntryGuide && activeTab === 'records' && (
        <button type="button" className="zc-onboarding-reopen" onClick={() => { setOnboarding(updateOnboarding(onboarding, { dismissed: false })); setShowFirstEntryGuide(true); }}>
          查看新手指南
        </button>
      );
  const guideDestinations = <div className="zc-first-entry-actions">
    <button type="button" className={buttonCls} onClick={() => compactView ? navigateTo({ screen: 'assets', tab: 'accounts' }) : setTab('accounts')}>查看账户</button>
    <button type="button" className={buttonCls} onClick={() => setTab('bills')}>查看账单与还款</button>
    <button type="button" className={buttonCls} onClick={() => compactView ? navigateTo({ screen: 'assets', tab: 'items' }) : navigateTo({ screen: 'fixed' })}>查看物品资产</button>
    <button type="button" className={buttonCls} onClick={() => navigateTo({ screen: 'manage' })}>查看资料管理</button>
    <button type="button" className={buttonCls} onClick={() => navigateTo({ screen: 'settings', tab: 'device' })}>查看本机备份</button>
  </div>;
  return (
    <div className={`zc-ledger-page is-${activeTab}`} style={{ display: entryOnly ? 'none' : 'flex', flexDirection: 'column', gap: compactView ? 'var(--sp-5)' : 'var(--sp-3)' }}>
      {vm.missingRateAssetCodes.length > 0 && !accountsOnly && (
        <div className="zc-alert" role="status">
          缺少 {vm.missingRateAssetCodes.join('、')} → {vm.reportCurrencyCode} 的价格标记；相关流水不会静默当作 0，汇总和预算会标记为未完整折算。
        </div>
      )}
      {!accountsOnly && (
      <div className={`zc-transaction-local-tabs${compactView ? ' zc-tabs' : ''}`} style={{ display: !compactView && !['budget', 'dca'].includes(activeTab) ? 'none' : 'flex', gap: compactView ? 4 : 8, flexWrap: compactView ? 'nowrap' : 'wrap' }}>
        {visibleTabs.filter(([id]) => compactView || (['budget', 'dca'].includes(activeTab) ? ['budget', 'dca'].includes(id) : id === activeTab)).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={activeTab === id}
            onClick={() => setTab(id)}
            className={compactView ? `zc-tab${activeTab === id ? ' is-active' : ''}` : (activeTab === id ? primaryCls : buttonCls)}
          >{label}</button>
        ))}
      </div>
      )}

      {compactView && reopenGuideControl}
      {onboarding && showFirstEntryGuide && activeTab === 'records' && (
        <section className={`zc-first-entry-guide${compactView ? ' zc-first-entry-guide-mobile' : ''}`} aria-label="首次记账引导">
          <div className="zc-guide-header">
            <span>新手指南 · {guideStep + 1}/{guideSteps.length}</span>
            <button type="button" onClick={dismissOnboarding}>暂时收起</button>
          </div>
          <div className="zc-guide-progress" aria-hidden="true">
            {guideSteps.map((step, index) => <span key={step} className={index <= guideStep ? 'is-active' : ''} />)}
          </div>
          <div className="zc-guide-content" aria-live="polite">
            {guideKind === 'accounts' && <>
              <h2>设置常用账户</h2>
              <p>想核对银行卡或钱包余额，可以先添加账户；系统预建的默认账户也能直接记账，这一步可以跳过。</p>
              <ol>
                <li>点“添加账户”，填写名称，选择银行卡、现金等账户类型。</li>
                <li>填入实际余额和截至时间，作为之后计算余额的起点。</li>
                <li>保存后在“账户”中设置默认支出、收入账户，再回到“{compactView ? '收支' : '流水'}”继续引导。</li>
              </ol>
              <p>系统预建的两个“其他”账户不提供对账；自行添加的账户可核对余额。</p>
              <div className="zc-first-entry-actions"><button type="button" className={primaryCls} onClick={() => { setTab('accounts'); openAccountTask({ kind: 'edit' }); }}>添加账户</button></div>
            </>}
            {guideKind === 'entry' && <>
              <h2>记第一笔{onboarding.firstTransactionRecorded ? ' · 已完成' : ''}</h2>
              {onboarding.firstTransactionRecorded
                ? <p>第一笔已经保存。点流水行可查看明细，再点“编辑”修改；接下来可以按需补充分类和模板。</p>
                : <p>先记一笔真实支出，例如今天的午餐。记账后就能在流水里查看金额和分类。</p>}
              <ol>
                <li>点“{onboarding.firstTransactionRecorded ? '再记一笔' : '记第一笔'}”，在弹窗中填写实际金额，确认币种。</li>
                <li>选择分类，核对日期和支出账户；备注、商户、附件等可以以后再补。</li>
                <li>点“保存”回到流水{!compactView && '，也可点“保存并继续”接着录入'}。{!compactView && !onboarding.firstTransactionRecorded && '首笔保存后指南会自动收起，可点“查看新手指南”继续。'}</li>
              </ol>
              <div className="zc-first-entry-actions"><button type="button" className={primaryCls} onClick={openNewTransaction}>{onboarding.firstTransactionRecorded ? '再记一笔' : '记第一笔'}</button></div>
            </>}
            {guideKind === 'categories' && <>
              <h2>按场景补充分类{hasEnabledCategoryPack ? ' · 已启用' : onboarding.categorySkipped ? ' · 已跳过' : ''}</h2>
              <p>常用的餐饮、交通等分类已经准备好。养宠、旅行等分类按需添加，不影响原有记录。</p>
              <ol>
                <li>点“查看扩展包”，在资料管理中选择需要的场景并启用。</li>
                <li>点“返回新手指南”继续；下次记账时就能选到新分类。</li>
              </ol>
              <div className="zc-first-entry-actions">
                <button type="button" className={primaryCls} onClick={openCategoryPacks}>查看扩展包</button>
                {!onboarding.categorySkipped && !hasEnabledCategoryPack && <button type="button" className={buttonCls} onClick={() => setOnboarding(updateOnboarding(onboarding, { categorySkipped: true, mobileStep: guideStep + 1 }))}>暂不需要</button>}
              </div>
            </>}
            {guideKind === 'templates' && <>
              <h2>用模板快速记账{onboarding.templateUsed ? ' · 已体验' : ''}</h2>
              <p>模板适合午餐、通勤等重复支出。选择模板只会预填表单，确认保存才会记入账本。</p>
              <ol>
                <li>试用下方自带模板，或点“查看全部模板”选择其他模板。</li>
                <li>补上实际金额，核对分类和日期，再点“保存”。</li>
                <li>记过一笔后，可点“创建自己的模板”保存常用信息，下次从流水下方的模板入口使用。</li>
              </ol>
              <div className="zc-first-entry-actions">
                {firstTemplate && <button type="button" className={primaryCls} onClick={() => { setTab('records'); createFromTemplate(firstTemplate); }}>试用{firstTemplate.name}模板</button>}
                {onboarding.firstTransactionRecorded && <button type="button" className={buttonCls} onClick={openOwnTemplate}>创建自己的模板</button>}
                <button type="button" className={buttonCls} onClick={openTemplateCenter}>查看全部模板</button>
              </div>
            </>}
            {guideKind === 'navigation' && <>
              <h2>找到常用功能</h2>
              <p>{onboarding.firstTransactionRecorded ? '你已经记下第一笔，入门操作已掌握。' : '基础操作已介绍完，随时可以开始记账。'}分类、模板和账户都可以以后再调整。</p>
              <p>{compactView
                ? '底栏是总览、收支、记一笔、资产、更多。“资产”进入资金账户、持仓与物品，“更多”进入账单与还款、资料管理和设置。点流水看明细，长按或左右滑动打开编辑、退款等操作，也可点行尾更多。'
                : '电脑从侧栏进入工作台、流水、账户、账单与还款、计划；资料管理维护分类、交易对象与模板。隐藏的模块可在“设置 → 记账 → 侧边栏与模块”启用。点流水行查看明细，再点“编辑”修改。'}</p>
              <details><summary>账单、物品和备份怎么用？</summary>
                <p>账单与还款可以独立记录；物品默认卡片，从“记录生命周期事件”购入配件、报废或登记云服务费用。请定期到“设置 → 本机”导出加密备份。</p>
                {guideDestinations}
              </details>
              <p>点“完成引导”后，教程及流水页的指南入口都会收起，不再自动显示。需要时可到“设置 → 记账 → 新手指南”重新查看。</p>
            </>}
          </div>
          <div className="zc-guide-nav">
            {guideStep > 0 && <button type="button" onClick={() => showGuideStep(guideStep - 1)}>上一步</button>}
            {guideStep < guideSteps.length - 1
              ? <button type="button" onClick={() => showGuideStep(guideStep + 1)}>{guideKind === 'entry' && !onboarding.firstTransactionRecorded ? '稍后再记，下一步' : '下一步'}</button>
              : <button type="button" className={primaryCls} onClick={finishOnboarding}>完成引导</button>}
          </div>
        </section>
      )}

      {activeTab === 'records' && (
        <>
          <div className="zc-period-expenses" role="group" aria-label={`每日每周支出 · ${vm.reportCurrencyCode}`}>
            {([{ preset: 'today', label: '今日支出', amount: vm.todayExpense }, { preset: 'this_week', label: '本周支出', amount: vm.weekExpense }] as const).map((period) => {
              const pressed = viewFilters.range === period.preset;
              return (
                <button key={period.preset} type="button" aria-pressed={pressed} onClick={() => {
                  const range = dateRangeValue(pressed ? 'this_month' : period.preset);
                  setCategoryDrill(null);
                  setFilters({ ...DEFAULT_FILTERS, range: range.preset, dateFrom: range.from, dateTo: range.to });
                  setRecordView('list');
                }}><span>{period.label}</span><strong>{money(period.amount)}</strong><ChevronRight size={16} aria-hidden="true" /></button>
              );
            })}
          </div>
          {!compactView && <SummaryGrid vm={vm} usesAccounts={usesAccounts} />}
          <section id="transaction-records" className="zc-ledger-records zc-tx-section" aria-busy={transactionPageBusy}>
            <div className="zc-responsive-header zc-tx-head">
              <div>
                <h2 className="zc-tx-title">{usesAccounts ? '日常流水' : '日常支出'}</h2>
                <div className="zc-tx-subtitle">
                  {usesAccounts ? '收入、支出、转账、退款和拆分交易；资产买卖与换汇可在“账户”中核对资金流' : '完整记录支出详情；侧栏或移动端“快记”可只填金额'}
                </div>
              </div>
              <div className="zc-tx-actions">
                {!compactView && reopenGuideControl}
                {!compactView && <button onClick={openNewTransaction} className="zc-header-primary zc-btn zc-btn--primary">{usesAccounts ? '+ 记账' : '+ 记支出'}</button>}
                <details className="zc-ledger-more" onKeyDown={(event) => {
                  if (event.key === 'Escape' && event.currentTarget.open) {
                    event.preventDefault();
                    event.stopPropagation();
                    event.currentTarget.open = false;
                  }
                }} onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    event.currentTarget.open = false;
                  }
                }}>
                  <summary className="zc-btn">更多操作</summary>
                  <div className="zc-ledger-more-panel">
                    {compactView && (
                      <button
                        type="button"
                        onClick={() => {
                          setMobileSelectMode((current) => {
                            if (current) setSelectedIds([]);
                            return !current;
                          });
                        }}
                        className="zc-menu-item"
                      >{mobileSelectMode ? '退出批量选择' : '批量选择'}</button>
                    )}
                    <button onClick={() => setShowVoided((value) => !value)} className="zc-menu-item">作废记录 {voidedPage?.totalCount ?? 0}</button>
                    <button
                      type="button"
                      disabled={!vm.groups.some((group) => group.items.length > 0)}
                      onClick={() => {
                        const rows = vm.groups.flatMap((group) => group.items.map((item) => ({
                          date: item.tx.date,
                          time: item.tx.time ?? '',
                          typeLabel: TYPE_LABEL[item.tx.type],
                          categoryLabel: item.categoryLabel,
                          amount: `${item.tx.type === 'transfer' ? '' : item.tx.type === 'income' || item.tx.type === 'refund' || (item.tx.type === 'adjustment' && item.tx.adjustmentDirection === 'increase') ? '' : '-'}${item.tx.amount}`,
                          assetCode: item.assetCode,
                          accountName: item.accountName ?? '',
                          payeeName: item.payeeName ?? '',
                          description: item.tx.description ?? '',
                          statusLabel: item.statusLabel ?? '',
                          tags: (item.tx.tagIds ?? []).map((id) => tagLabel(id, readySnap)).join('、'),
                          location: item.tx.locationId ? readySnap.transactionLocations.find((l) => l.id === item.tx.locationId)?.name ?? item.tx.locationName ?? '' : item.tx.locationName ?? '',
                          note: item.tx.note ?? '',
                        })));
                        downloadText(`日常流水-${localToday()}.csv`, transactionsToCsv(rows), 'text/csv;charset=utf-8');
                      }}
                      className="zc-menu-item"
                    >导出当前 CSV</button>
                    <button onClick={() => setEditingCategory('new')} className="zc-menu-item">新增分类</button>
                    <button onClick={() => setEditingPayee('new')} className="zc-menu-item">新增交易对象</button>
                    <button onClick={() => setEditingSplit('new')} className="zc-menu-item">新增拆分</button>
                    <button onClick={() => document.getElementById('transaction-charts')?.scrollIntoView({ block: 'start' })} className="zc-menu-item">查看构成与趋势</button>
                  </div>
                </details>
              </div>
            </div>
            <div className="zc-tx-range-row">
              <DateRangeBar
                value={activeDateValue}
                onChange={(next) => setFilters((current) => ({ ...current, range: next.preset, dateFrom: next.from, dateTo: next.to }))}
                view={recordView}
                onViewChange={setRecordView}
                compact
              />
              {activeFilterCount > 0 && <button type="button" className="zc-transaction-clear-desktop zc-btn" onClick={clearOtherFilters}>清除其他筛选</button>}
              {/* 下钻是环写进筛选的，所以在环能到的地方必须能退出去：轻量模式没有
                  筛选行，这条面包屑是那两级筛选唯一的出口，也顺便把「现在在看哪一层」
                  写在屏上——图表本身不随筛选变化，不说清楚就只能靠猜。 */}
              {categoryDrill && (
                <nav className="zc-drill-crumbs" aria-label="分类下钻">
                  <button type="button" className="zc-drill-crumb" aria-label="退回到全部支出" onClick={clearCategoryDrill}>
                    全部支出
                  </button>
                  <span aria-hidden="true">›</span>
                  {categoryDrill.child ? (
                    <button type="button" className="zc-drill-crumb" aria-label={`退回一级：${categoryLabel(drillView?.parent ?? '', readySnap.categories)}`} onClick={stepBackToParent}>
                      {categoryLabel(drillView?.parent ?? '', readySnap.categories)}
                    </button>
                  ) : (
                    <b className="zc-drill-crumb is-current">{categoryLabel(drillView?.parent ?? '', readySnap.categories)}</b>
                  )}
                  {categoryDrill.child && (
                    <>
                      <span aria-hidden="true">›</span>
                      <b className="zc-drill-crumb is-current">{categoryLabel(categoryDrill.child, readySnap.categories)}</b>
                    </>
                  )}
                </nav>
              )}
            </div>
            {usesAccounts && (
              <div className="zc-ledger-searchbar">
                <input
                  aria-label="快速搜索流水"
                  className="zc-input"
                  placeholder="搜索描述、交易对象、备注或标签"
                  value={viewFilters.search}
                  onChange={(event) => setFilters((current) => ({ ...current, search: event.target.value }))}
                />
                <button type="button" className="zc-transaction-filter-toggle zc-btn" aria-expanded={mobileFiltersOpen} aria-controls="transaction-filter-panel" onClick={() => setMobileFiltersOpen((open) => !open)}>
                  {mobileFiltersOpen ? (activeFilterCount > 0 ? `收起筛选（${activeFilterCount}）` : '收起筛选') : (activeFilterCount > 0 ? `筛选（${activeFilterCount}）` : '筛选')} <span aria-hidden="true">{mobileFiltersOpen ? '▴' : '▾'}</span>
                </button>
              </div>
            )}
            {usesAccounts && (
              <div id="transaction-filter-panel" className={`zc-transaction-filter-panel${mobileFiltersOpen ? ' is-open' : ''}`}>
                <Filters snap={snap} filters={viewFilters} setFilters={setFilters} usesAccounts={usesAccounts} onCategoryChange={changeCategoryFilter} />
                <SavedViews
                  views={savedViews}
                  name={savedViewName}
                  error={savedViewError}
                  onNameChange={setSavedViewName}
                  onApply={applySavedView}
                  onSave={() => void saveCurrentView(savedViewName)}
                  onRename={(v, name) => void renameSavedView(v, name)}
                  onTogglePin={(v) => void toggleSavedViewPin(v)}
                  onRemove={(v) => void removeSavedView(v)}
                />
                <AdvancedQueryBuilder snap={snap} filters={viewFilters} setFilters={setFilters} usesAccounts={usesAccounts} />
                <button type="button" className="zc-transaction-clear-mobile zc-btn" onClick={clearOtherFilters}>清除其他筛选</button>
              </div>
            )}
            {showVoided && (
              <div className="zc-tx-voided">
                <div className="zc-tx-voided-head">已作废流水</div>
                {(voidedPage?.transactions ?? [])
                  .sort((a, b) => b.date.localeCompare(a.date) || (b.time ?? '').localeCompare(a.time ?? ''))
                  .map((row) => (
                    <div key={row.id} className="zc-voided-row zc-tx-voided-row">
                      <span className="zc-tx-voided-time">{row.date}{row.time ? ` ${row.time}` : ''}</span>
                      <span className="zc-tx-voided-tag" style={tagStyle}>{TYPE_LABEL[row.type]}</span>
                      <span className="zc-tx-voided-title">{transactionSummaryTitle(row, readySnap.payees, categoryLabel(row.category, readySnap.categories))}</span>
                      <b className="zc-tx-voided-amount">{row.amount} {readySnap.assets.find((asset) => asset.id === row.assetId)?.code ?? row.assetId}</b>
                      <button onClick={() => void restoreTx(row)} className={`${buttonCls} zc-tx-voided-restore`}>恢复</button>
                    </div>
                  ))}
                {(voidedPage?.transactions.length ?? 0) === 0 && <div className="zc-tx-voided-empty">当前时间范围没有已作废流水。</div>}
              </div>
            )}
            {(selectedIds.length > 0 || (compactView && mobileSelectMode)) && (
              <div className="zc-responsive-action-row zc-tx-selection-bar">
                <span className="zc-tx-selection-label">
                  {selectedIds.length > 0 ? `已选择 ${selectedIds.length} 条流水` : '批量选择模式 · 勾选下方流水'}
                </span>
                <span className="zc-tx-selection-actions">
                  {selectedIds.length > 0 && <button onClick={() => setBatchOpen(true)} className={primaryCls}>批量修改</button>}
                  <button onClick={() => { setSelectedIds([]); setMobileSelectMode(false); }} className={buttonCls}>{selectedIds.length > 0 ? '清空选择' : '完成'}</button>
                </span>
              </div>
            )}
            {compactView && (() => {
              const rangeLabel = viewFilters.range === 'custom'
                ? `${viewFilters.dateFrom || '起'} ~ ${viewFilters.dateTo || '今'}`
                : (DATE_PRESETS.find((preset) => preset.value === viewFilters.range)?.label ?? '当前范围');
              const hasIncome = usesAccounts && !D(vm.filteredIncome).isZero();
              return (
                <div className="zc-mobile-range-subtotal" role="status" aria-label="当前筛选范围小计">
                  <span className="zc-mobile-range-subtotal-scope">{rangeLabel} · {vm.count} 笔</span>
                  <span className="zc-mobile-range-subtotal-amounts">
                    <span className="is-expense">支 {money(vm.filteredExpense)}</span>
                    {hasIncome && <span className="is-income">收 {money(vm.filteredIncome)}</span>}
                  </span>
                </div>
              );
            })()}
            {recordView === 'list' ? (
              <TransactionList
                resetKey={readyTransactionRead.browseKey}
                vm={vm}
                revealMatches={readyTransactionRead.revealMatches}
                initialDetailId={screenTarget?.tab === 'records' ? screenTarget.id : undefined}
                onEdit={openTransaction}
                usesAccounts={usesAccounts}
                tagName={tagName}
                locationName={locationName}
                attachmentCount={(tx) => txAttachments(tx.id).length}
                selectedIds={selectedIds}
                setSelectedIds={!compactView || mobileSelectMode ? setSelectedIds : undefined}
                refundRemaining={remainingRefundAmount}
                refundsFor={refundsOf}
                onManageRefunds={setRefundHistoryFor}
                assetCode={assetCodeOf}
                onRefund={startRefund}
              />
            ) : (
              <TimelineExplorer
                items={vm.items}
                view={recordView}
                focusDate={recordFocusDate}
                onFocusDate={setRecordFocusDate}
                onViewChange={setRecordView}
                dateOf={(item) => item.tx.date}
                keyOf={(item) => item.tx.id}
                renderCompact={(item) => <>{item.tx.date.slice(8)} · <b>{item.categoryLabel}</b>{item.tx.description || item.payeeName ? ` · ${item.tx.description ?? item.payeeName}` : ''}</>}
                renderEntry={(item) => (
                  <div className="zc-transaction-timeline-entry" style={{ display: 'grid', gridTemplateColumns: '90px 120px minmax(0, 1fr) 130px', gap: 12, alignItems: 'center' }}>
                    <span style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)' }}>{item.tx.date}{item.tx.time ? ` ${item.tx.time}` : ''}</span>
                    <b style={{ fontSize: 'var(--fs-caption)' }}>{item.categoryLabel}</b>
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.tx.description ?? item.payeeName ?? ''}</span>
                    <b style={{ justifySelf: 'end', ...amountColor(item.signedAmount) }}>{item.tx.type === 'income' || item.tx.type === 'refund' ? '+' : item.tx.type === 'expense' ? '-' : ''}{item.tx.amount} {item.assetCode}</b>
                  </div>
                )}
                renderSummary={(rows) => {
                  const income = rows.reduce((total, row) => total.plus(row.incomeBase), D(0));
                  const expense = rows.reduce((total, row) => total.plus(row.expenseBase), D(0));
                  return <span style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)' }}>收 {money(income)} · 支 {money(expense)}</span>;
                }}
                onOpen={(item) => openTransaction(item.tx)}
                emptyText="该时间范围内没有日常流水。"
              />
            )}
            <div className="zc-transaction-load-status" role="status">
              {transactionPageBusy ? '正在加载当前范围全部流水…' : `已加载当前范围全部 ${readyTransactionRead.page.transactions.length} 笔`}
            </div>
            {activeTemplates.length > 0 && (
              <div className="zc-transaction-template-rail" aria-label="常用记账模板">
                <span className="zc-caption" style={{ alignSelf: 'center', marginRight: 4, flexShrink: 0, whiteSpace: 'nowrap' }}>快速记一笔：</span>
                {activeTemplates.slice(0, 10).map((tpl) => (
                  <button key={tpl.id} onClick={() => createFromTemplate(tpl)} className={buttonCls}>
                    {tpl.name}{tpl.amount ? ` · ${tpl.amount}` : ''}
                  </button>
                ))}
              </div>
            )}
            {transactionReadError && <div role="alert" className="zc-alert is-danger">{transactionReadError}</div>}
          </section>
          {/*
            * 构成在上、趋势在下，各占一行。以前两张图并排：每张只剩半幅，而环的图例
            * 是它唯一的读法，二级分类名被挤成省略号后就等于没画。顺序也顺着阅读：
            * 先看「这个月钱花在哪」，再看「几个月下来怎么走」。
            */}
          {compactView && readyTransactionRead.page.totalCount === 0 && vm.count === 0 ? (
            <details className="zc-mobile-disclosure">
              <summary>收支构成与趋势图表</summary>
              <div id="transaction-charts" ref={chartAnchorRef} className="zc-chart-stack" style={{ scrollMarginTop: 16 }}>
                <ExpenseCompositionCard
                  vm={vm}
                  drill={drillView}
                  parentLabel={categoryLabel(drillView?.parent ?? '', readySnap.categories)}
                  filteredCount={readyTransactionRead.page.totalCount}
                  filteredBusy={transactionPageBusy || readyTransactionRead.browseKey !== browseKey}
                  onViewRecords={scrollToRecordsSmooth}
                  onSelectParent={toggleParentDrill}
                  onSelectChild={toggleChildDrill}
                />
                <Trend
                  vm={vm}
                  months={trendMonths}
                  onMonthsChange={setTrendMonths}
                  focus={trendFocus}
                  onFocusChange={setTrendFocus}
                />
              </div>
            </details>
          ) : (
            <div id="transaction-charts" ref={chartAnchorRef} className="zc-chart-stack" style={{ scrollMarginTop: 16 }}>
              <ExpenseCompositionCard
                vm={vm}
                drill={drillView}
                parentLabel={categoryLabel(drillView?.parent ?? '', readySnap.categories)}
                filteredCount={readyTransactionRead.page.totalCount}
                filteredBusy={transactionPageBusy || readyTransactionRead.browseKey !== browseKey}
                onViewRecords={scrollToRecordsSmooth}
                onSelectParent={toggleParentDrill}
                onSelectChild={toggleChildDrill}
              />
              <Trend
                vm={vm}
                months={trendMonths}
                onMonthsChange={setTrendMonths}
                focus={trendFocus}
                onFocusChange={setTrendFocus}
              />
            </div>
          )}
        </>
      )}

      {accountTask?.kind === 'earlier' && <EarlierBalancePanel store={store} account={accountTask.account} setting={snap.setting} onClose={() => setAccountTask(null)} onSaved={() => { setAccountTask(null); bump(); }} />}
      {accountTask?.kind === 'edit' && <AccountSetupPanel key={accountTask.account?.id ?? 'new-account'} store={store} assets={snap.assets} accounts={snap.accounts} setting={snap.setting} initial={accountTask.account} onSaved={(account) => { if (!accountTask.account) setAddedAccount(account); setAccountTask(null); setAccountId(account.id); bump(); }} onClose={() => setAccountTask(null)} />}
      {accountTask?.kind === 'history' && <AccountHistoryPanel store={store} accounts={snap.accounts} assets={snap.assets} categories={snap.categories} timeZone={snap.setting?.timezone} initialAccountId={selectedAccountId || addedAccount?.id} onChanged={bump} onClose={() => setAccountTask(null)} />}
      {addedAccount && activeTab === 'accounts' && <div className="zc-card is-tight zc-account-added" role="status"><span>已添加 {addedAccount.name}，余额从 {addedAccount.balanceStartDate} 开始核算。以前的记录已保留。</span>
        <div className="zc-mobile-shortcuts"><button className={buttonCls} onClick={() => openAccountTask({ kind: 'history' })}>整理以前的记录</button><button className={buttonCls} disabled={!snap.accounts.some((account) => account.id === addedAccount.id)} onClick={() => { setAddedAccount(null); openNewTransaction(); }}>记一笔</button><button type="button" className="zc-workspace-link" onClick={() => setAddedAccount(null)}>收起添加提示</button></div>
      </div>}
      {usesAccounts && activeTab === 'accounts' && <AccountsWorkspace
        snap={snap} balances={vm.accountBalances} selectedId={selectedAccountId} assetId={assetId} accountAssets={accountAssets} readOnly={!!preview}
        balancesBusy={accountBalancesBusy} balanceError={accountBalanceError} ledgerError={accountLedgerError} onRetryRead={bump}
        range={accountRange} onRangeChange={setAccountRange}
        onSelect={(id) => { setAccountId(id); setAssetId('all'); }} onAssetChange={setAssetId}
        onAdd={() => openAccountTask({ kind: 'edit' })} onEdit={(account) => openAccountTask({ kind: 'edit', account })} onEarlier={(account) => openAccountTask({ kind: 'earlier', account })}
        onReconcile={(session) => openAccountTask({ kind: 'reconcile', session, accountId: session?.accountId ?? selectedAccountId, assetId: session?.assetId ?? selectedAssetId ?? accountAssets[0] ?? readySnap.assets[0]?.id ?? '' })}
        onHistory={() => openAccountTask({ kind: fundAccountsForRead.length ? 'history' : 'edit' })}
        onRecords={(id) => { setFilters((current) => ({ ...current, accountId: id })); setTab('records'); }}
        ledger={ledger} ledgerBusy={!!selectedAccountId && !accountLedgerCurrent} loadingMore={accountLedgerBusy}
        hasMore={accountLedgerCurrent && !!accountLedgerPage?.hasMore} totalCount={accountLedgerPage?.totalCount ?? 0}
        onLoadMore={() => void loadMoreAccountLedger()}
      />}

      {activeTab === 'dca' && <DcaPlans />}
      {activeTab === 'budget' && (() => {
        const budgetTotalsKnown = budgetRows.length > 0 && budgetRows.every((row) => row.conversionKnown);
        const budgetTotalAvailable = budgetTotalsKnown ? budgetRows.reduce((sum, row) => sum.plus(row.available), D(0)) : D(0);
        const budgetTotalActual = budgetTotalsKnown ? budgetRows.reduce((sum, row) => sum.plus(row.actual), D(0)) : D(0);
        const budgetTotalRemaining = budgetTotalAvailable.minus(budgetTotalActual);
        const budgetTotalRatio = budgetTotalAvailable.gt(0) ? budgetTotalActual.div(budgetTotalAvailable).toNumber() : 0;
        const budgetTotalOver = budgetTotalActual.gt(budgetTotalAvailable);
        return (
        <div className="zc-card">
          <div className="zc-responsive-header zc-budget-header zc-tx-head zc-tx-head--budget">
            <div>
              <div className="zc-tx-title">{budgetView === 'year' ? `${budgetMonth.slice(0, 4)} 年度预算` : `${budgetMonth} 分类预算`}</div>
              {!compactView && <div className="zc-tx-subtitle zc-tx-subtitle--lg">预算冻结创建时币种，统一折算为 {vm.reportCurrencyCode}；拆分交易进入对应二级分类。</div>}
            </div>
            <div className="zc-budget-controls zc-tx-controls-end">
              <div className="zc-segmented" role="tablist" aria-label="预算周期视图">
                <button type="button" role="tab" aria-selected={budgetView === 'month'} onClick={() => setBudgetView('month')} className={budgetView === 'month' ? 'is-active' : undefined}>月份</button>
                <button type="button" role="tab" aria-selected={budgetView === 'year'} onClick={() => setBudgetView('year')} className={budgetView === 'year' ? 'is-active' : undefined}>年度</button>
              </div>
              {budgetView === 'year'
                ? <CalendarDatePicker granularity="year" required label="预算年度" value={budgetMonth.slice(0, 4)} onChange={(year) => setBudgetMonth(`${year || localToday().slice(0, 4)}-${budgetMonth.slice(5, 7) || '01'}`)} />
                : <CalendarDatePicker granularity="month" required label="预算月份" value={budgetMonth} onChange={(next) => { if (next) setBudgetMonth(next); }} />}
              <button onClick={() => setEditingBudget('new')} className={primaryCls}>+ 预算</button>
            </div>
          </div>
          {budgetView === 'month' && budgetTotalsKnown && (
            <div className="zc-budget-summary" aria-label="本月总预算汇总">
              <div className="zc-budget-summary-head">
                <span className="zc-budget-summary-label">本月总预算 · {budgetRows.length} 项</span>
                <strong className={budgetTotalOver ? 'zc-tx-budget-over' : 'zc-tx-budget-ok'}>
                  {budgetTotalOver ? `超支 ${money(budgetTotalRemaining.abs())}` : `剩余 ${money(budgetTotalRemaining)}`}
                </strong>
              </div>
              <div className="zc-budget-bar">
                <div className={`zc-tx-budget-fill${budgetTotalOver ? ' is-over' : ''}`} style={{ width: `${Math.min(100, Math.max(budgetTotalActual.gt(0) ? 3 : 0, budgetTotalRatio * 100))}%` }} />
              </div>
              <div className="zc-budget-summary-meta">
                <span>已用 {money(budgetTotalActual)}</span>
                <span>可用 {money(budgetTotalAvailable)}</span>
              </div>
            </div>
          )}
          {budgetView === 'year' ? (
            <div className="zc-budget-grid is-year">
              {budgetYearRows.map((row) => (
                <button key={row.month} onClick={() => { setBudgetMonth(row.month); setBudgetView('month'); }} className="zc-budget-row">
                  <div className="zc-tx-budget-year-head"><b>{Number(row.month.slice(5))} 月</b><span className="zc-tx-budget-year-count">{row.rows.length} 项</span></div>
                  <div className={`zc-tx-budget-year-plan${compactView ? ' is-compact' : ''}`}>预算 {money(row.planned)}</div>
                  <div className={`zc-tx-budget-year-actual${row.actual.gt(row.planned) ? ' is-over' : ''}`}>实际 {money(row.actual)}</div>
                </button>
              ))}
            </div>
          ) : (
            <div className="zc-budget-grid zc-tx-budget-grid-two">
              {budgetRows.map((b) => {
                const hasCarry = !D(b.carryIn).isZero() || !D(b.carryOut).isZero();
                return (
                <button key={b.id ?? b.category} onClick={() => compactView ? setBudgetDetailKey(b.id ?? b.category) : setEditingBudget(snap.budgetCategories.find((x) => x.id === b.id) ?? 'new')} className="zc-budget-row">
                  <div className="zc-tx-budget-row-head">
                    <span>{b.label}</span>
                    <span className={b.over ? 'zc-tx-budget-over' : b.conversionKnown ? 'zc-tx-budget-ok' : 'zc-tx-budget-warn'}>{b.conversionKnown ? money(b.remaining) : '未折算'}</span>
                  </div>
                  <div className="zc-budget-bar">
                    <div className={`zc-tx-budget-fill${b.over ? ' is-over' : ''}`} style={{ width: `${Math.min(100, Math.max(3, b.usedRatio * 100))}%` }} />
                  </div>
                  <div className="zc-tx-budget-row-meta">
                    {compactView
                      ? (b.conversionKnown
                        ? `已用 ${money(b.actual)} / ${money(b.available)}${hasCarry && !D(b.carryIn).isZero() ? ` · 结转 ${money(b.carryIn)}` : ''}`
                        : '缺少流水或预算币种汇率')
                      : `${b.conversionKnown ? `已用 ${money(b.actual)} / 可用 ${money(b.available)} · 上月结转 ${money(b.carryIn)} · 下月 ${money(b.carryOut)}` : '缺少流水或预算币种汇率'} · 原预算 ${b.plannedNative}`}
                  </div>
                </button>
                );
              })}
              {budgetRows.length === 0 && <div className="zc-tx-budget-empty">该月份暂无预算</div>}
            </div>
          )}
        </div>
        );
      })()}

      {activeTab === 'bills' && (
        <div className="zc-card">
          <div className="zc-responsive-header zc-bills-header zc-tx-head zc-tx-head--bills">
            <div>
              <div className="zc-tx-title">账单与还款计划</div>
              {!compactView && <div className="zc-tx-subtitle zc-tx-subtitle--secondary">不关联账户也能记录。默认只列计划；处理时可仅标记完成，或明确登记流水。</div>}
            </div>
            <div className="zc-tx-actions">
              <button
                type="button"
                disabled={!vm.schedules.some((schedule) => isDateInRange(schedule.nextDate, billRange))}
                onClick={() => {
                  const rows = vm.schedules
                    .filter((schedule) => isDateInRange(schedule.nextDate, billRange))
                    .map((s) => {
                      const row = snap.scheduledTransactions.find((x) => x.id === s.id)!;
                      return {
                        name: s.name,
                        typeLabel: s.typeLabel,
                        categoryLabel: s.categoryLabel,
                        amount: `${num(row.amount, snap.assets.find((asset) => asset.id === row.assetId)?.decimals ?? 8)} ${assetCodeOf(row.assetId)}`,
                        nextDate: s.nextDate,
                        statusLabel: scheduleLabel(s.status),
                      };
                    });
                  downloadText(`账单计划-${localToday()}.csv`, billsToCsv(rows), 'text/csv;charset=utf-8');
                }}
                className={buttonCls}
              >导出 CSV</button>
              <button onClick={() => openNewBill()} className={primaryCls}>+ 新增账单</button>
            </div>
          </div>
          <div className="zc-bill-presets" role="group" aria-label="常用账单类型">
            {['房租', '水电燃气', '订阅续费', '信用卡还款', '借款还款', '分期付款'].map((name) => <button type="button" key={name} className="zc-btn zc-btn--sm" onClick={() => openNewBill({ name, frequency: 'monthly', autoCreate: 'false', linkAccount: 'false', ...(name === '分期付款' ? { limitMode: 'count', periodCount: '12' } : {}) })}>{name}</button>)}
          </div>
          {!compactView && <p className="zc-caption">还款已在消费时记过账，或在其他地方处理完成，可选“仅标记已处理”，不会重复计入支出。只有主动登记流水或开启自动补齐时才会写入收支。</p>}
          {billActionError && <p role="alert">{billActionError}</p>}
          <div className="zc-tx-range-wrap"><DateRangeBar value={billRange} onChange={setBillRange} view={billView} onViewChange={setBillView} compact /></div>
          {scheduledBacklog.length > 0 && (
            <div className="zc-bill-backlog-banner zc-tx-backlog">
              <b className="zc-tx-backlog-count">待补齐 {scheduledBacklog.length} 期</b>
              <span className="zc-tx-backlog-failed">
                其中失败 {scheduledBacklog.filter((row) => row.status === 'failed').length} 期
              </span>
              {scheduledBacklog[0] && <span className="zc-tx-backlog-earliest">最早：{scheduledBacklog[0].occurrenceDate} · {scheduledBacklog[0].scheduleName}</span>}
            </div>
          )}
          {billView === 'list' ? (
            <>{compactView && <TaskList label="定期账单" items={vm.schedules.filter((schedule) => isDateInRange(schedule.nextDate, billRange)).map((schedule) => ({ label: schedule.name, note: `${schedule.nextDate} · ${scheduleLabel(schedule.status)}`, value: schedule.amount, onClick: () => { setBillActionError(''); setBillDetailKey(schedule.id); } }))} />}
            {!compactView &&
            <Table headers={['名称', '类型', '分类', '金额', '下次日期', '状态', '']}>
              {vm.schedules.filter((schedule) => isDateInRange(schedule.nextDate, billRange)).map((s) => {
                const row = snap.scheduledTransactions.find((x) => x.id === s.id)!;
                return (
                  <tr key={s.id}>
                    <td style={tdStyle}>{s.name}</td>
                    <td style={tdStyle}>{s.typeLabel}</td>
                    <td style={tdStyle}>{s.categoryLabel}</td>
                    <td style={tdStyle}>{num(row.amount, snap.assets.find((asset) => asset.id === row.assetId)?.decimals ?? 8)} {assetCodeOf(row.assetId)}</td>
                    <td style={tdStyle}>{s.nextDate}</td>
                    <td style={tdStyle} className={`zc-tx-bill-status${s.status === 'overdue' ? ' is-overdue' : s.status === 'due' ? ' is-due' : ''}`}>{scheduleLabel(s.status)}</td>
                    <td style={tdStyle} className="zc-tx-cell-actions">
                      <div className="zc-bill-row-actions">
                        <button onClick={() => void handleBill(row, 'mark')} disabled={billActionBusy || row.status !== 'active' || s.status === 'completed'} className={buttonCls}>仅标记已处理</button>
                        <button onClick={() => void handleBill(row, 'record')} disabled={billActionBusy || row.status !== 'active' || s.status === 'completed'} className={buttonCls}>登记流水</button>
                        <button onClick={() => setEditingSchedule(row)} className={buttonCls}>编辑</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {vm.schedules.filter((schedule) => isDateInRange(schedule.nextDate, billRange)).length === 0 && <tr><td style={tdStyle} className="zc-tx-cell-empty" colSpan={7}>该时间范围内暂无到期交易</td></tr>}
            </Table>
            }</>
          ) : (
            <TimelineExplorer
              items={billOccurrences}
              view={billView}
              focusDate={billFocusDate}
              onFocusDate={setBillFocusDate}
              onViewChange={setBillView}
              dateOf={(item) => item.date}
              keyOf={(item) => item.id}
              renderCompact={(item) => <>{item.date.slice(8)} · <b>{item.name}</b> · {item.amount}</>}
              renderEntry={(item) => <div className="zc-transaction-timeline-entry zc-tx-timeline-entry zc-tx-timeline-entry--bill"><span>{item.date}</span><b>{item.typeLabel}</b><span>{item.name} · {item.categoryLabel}</span><b className="zc-tx-timeline-bill-amount">{item.amount}</b></div>}
              renderSummary={(rows) => <span className="zc-tx-timeline-summary">{rows.length} 笔待办</span>}
              onOpen={(item) => compactView ? setBillDetailKey(item.schedule.id) : setEditingSchedule(item.schedule)}
              emptyText="该时间范围内没有定期交易待办。"
            />
          )}
          {compactView ? (
            <details className="zc-mobile-disclosure zc-tx-exec-disclosure" open={executionHistory.some((execution) => execution.status === 'failed')}>
              <summary>
                执行历史（{executionHistory.length}）
                {executionHistory.some((execution) => execution.status === 'failed') && (
                  <span className="zc-tx-exec-failed-badge">含失败</span>
                )}
              </summary>
              <div className="zc-scroll-x zc-tx-exec-wrap">
                <table className="zc-card-table zc-tx-exec-table">
                  <thead><tr><th style={thStyle}>计划</th><th style={thStyle}>期次</th><th style={thStyle}>结果</th><th style={thStyle}>尝试时间</th><th style={thStyle}>详情</th><th style={thStyle}></th></tr></thead>
                  <tbody>
                    {executionHistory.map((execution) => (
                      <tr key={execution.id}>
                        <td data-label="计划" style={tdStyle}>{scheduleById.get(execution.scheduleId)?.name ?? execution.scheduleId}</td>
                        <td data-label="期次" style={tdStyle}>{execution.occurrenceDate}</td>
                        <td data-label="结果" style={tdStyle} className={`zc-tx-exec-status${execution.status === 'created' ? ' is-created' : execution.status === 'failed' ? ' is-failed' : ''}`}>{execution.status === 'created' ? '已生成' : execution.status === 'failed' ? '失败' : '未入账（标记或跳过）'}</td>
                        <td data-label="尝试时间" style={tdStyle}>{execution.attemptedAt ? formatDateTime(execution.attemptedAt) : '—'}</td>
                        <td data-label="详情" style={tdStyle} className="zc-tx-exec-detail">
                          {execution.lastError ?? (execution.status === 'failed' ? '未知错误' : execution.transactionId ? '已生成关联流水' : '未生成流水，具体处理原因见操作历史')}
                          {execution.status === 'failed' && <div className="zc-tx-exec-retry">已重试 {execution.retryCount ?? 0} 次{execution.nextRetryAt ? ` · 下次 ${formatDateTime(execution.nextRetryAt)}` : ''}</div>}
                        </td>
                        <td data-label="操作" style={tdStyle} className="zc-tx-exec-actions">
                          {execution.status === 'failed' && (
                            <button
                              type="button"
                              disabled={retryingExecutionId === execution.id}
                              onClick={() => void retryScheduleExecution(execution.id)}
                              className={buttonCls}
                            >{retryingExecutionId === execution.id ? '重试中…' : '立即重试'}</button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {executionHistory.length === 0 && <tr><td colSpan={6} style={tdStyle} className="zc-tx-cell-empty">还没有执行记录</td></tr>}
                  </tbody>
                </table>
              </div>
            </details>
          ) : (
          <div className="zc-tx-exec-section">
            <div className="zc-tx-exec-title">执行历史</div>
            <div className="zc-scroll-x">
              <table className="zc-card-table zc-tx-exec-table">
                <thead><tr><th style={thStyle}>计划</th><th style={thStyle}>期次</th><th style={thStyle}>结果</th><th style={thStyle}>尝试时间</th><th style={thStyle}>详情</th><th style={thStyle}></th></tr></thead>
                <tbody>
                  {executionHistory.map((execution) => (
                    <tr key={execution.id}>
                      <td data-label="计划" style={tdStyle}>{scheduleById.get(execution.scheduleId)?.name ?? execution.scheduleId}</td>
                      <td data-label="期次" style={tdStyle}>{execution.occurrenceDate}</td>
                      <td data-label="结果" style={tdStyle} className={`zc-tx-exec-status${execution.status === 'created' ? ' is-created' : execution.status === 'failed' ? ' is-failed' : ''}`}>{execution.status === 'created' ? '已生成' : execution.status === 'failed' ? '失败' : '未入账（标记或跳过）'}</td>
                      <td data-label="尝试时间" style={tdStyle}>{execution.attemptedAt ? formatDateTime(execution.attemptedAt) : '—'}</td>
                      <td data-label="详情" style={tdStyle} className="zc-tx-exec-detail">
                        {execution.lastError ?? (execution.status === 'failed' ? '未知错误' : execution.transactionId ? '已生成关联流水' : '未生成流水，具体处理原因见操作历史')}
                        {execution.status === 'failed' && <div className="zc-tx-exec-retry">已重试 {execution.retryCount ?? 0} 次{execution.nextRetryAt ? ` · 下次 ${formatDateTime(execution.nextRetryAt)}` : ''}</div>}
                      </td>
                      <td data-label="操作" style={tdStyle} className="zc-tx-exec-actions">
                        {execution.status === 'failed' && (
                          <button
                            type="button"
                            disabled={retryingExecutionId === execution.id}
                            onClick={() => void retryScheduleExecution(execution.id)}
                            className={buttonCls}
                          >{retryingExecutionId === execution.id ? '重试中…' : '立即重试'}</button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {executionHistory.length === 0 && <tr><td colSpan={6} style={tdStyle} className="zc-tx-cell-empty">还没有执行记录</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
          )}
        </div>
      )}

      {budgetDetailKey && (() => {
        const row = budgetRows.find((budget) => (budget.id ?? budget.category) === budgetDetailKey);
        if (!row) return null;
        return <ActionSheet title="预算详情" description={`${budgetMonth} · ${row.label}`} onClose={() => setBudgetDetailKey('')} actions={[{ label: '编辑预算', onSelect: () => { setBudgetDetailKey(''); setEditingBudget(snap.budgetCategories.find((budget) => budget.id === row.id) ?? 'new'); } }]}>
          <div className="zc-record-sheet-facts">
            <CardFact label="原预算" value={row.plannedNative} />
            <CardFact label="实际支出" value={`${num(row.actual, vm.reportCurrencyDecimals)} ${vm.reportCurrencyCode}`} />
            <CardFact label="剩余额度" value={row.conversionKnown ? `${num(row.remaining, vm.reportCurrencyDecimals)} ${vm.reportCurrencyCode}` : '未完整折算'} tone={row.over ? 'negative' : 'default'} />
            <CardFact label="上月结转" value={`${num(row.carryIn, vm.reportCurrencyDecimals)} ${vm.reportCurrencyCode}`} />
            <CardFact label="下月结转" value={`${num(row.carryOut, vm.reportCurrencyDecimals)} ${vm.reportCurrencyCode}`} />
          </div>
          {!row.conversionKnown && <p className="zc-caption">缺少流水或预算币种的汇率，请补充价格后查看完整额度。</p>}
        </ActionSheet>;
      })()}
      {billDetailKey && (() => {
        const row = vm.schedules.find((schedule) => schedule.id === billDetailKey);
        const schedule = snap.scheduledTransactions.find((item) => item.id === billDetailKey);
        if (!row || !schedule) return null;
        return <ActionSheet title="账单详情" description={row.name} dismissDisabled={billActionBusy} onClose={() => { if (!billActionBusy) setBillDetailKey(''); }} actions={[
          { label: '仅标记已处理', disabled: billActionBusy || row.status === 'completed' || schedule.status !== 'active', onSelect: () => { void handleBill(schedule, 'mark'); } },
          { label: billActionBusy ? '正在生成流水…' : '生成本期流水', disabled: billActionBusy || row.status === 'completed' || schedule.status !== 'active', onSelect: () => { void handleBill(schedule, 'record'); } },
          { label: '编辑账单计划', disabled: billActionBusy, onSelect: () => { setBillDetailKey(''); setEditingSchedule(schedule); } },
        ]}>
          <div className="zc-record-sheet-facts"><CardFact label="金额" value={row.amount} /><CardFact label="下次日期" value={row.nextDate} /><CardFact label="状态" value={scheduleLabel(row.status)} /><CardFact label="分类" value={row.categoryLabel} /></div>
          <p className="zc-caption">仅标记已处理不会写入收支或改变账户余额；生成本期流水才会入账。同一期只处理一次。</p>
          {billActionError && <p role="alert">{billActionError}</p>}
        </ActionSheet>;
      })()}

      {quickExpenseOpen && !usesAccounts && (
        <QuickExpenseModal
          key={quickTemplate?.id ?? 'quick-expense'}
          assets={readySnap.assets}
          categories={categoryOptions(readySnap.categories, 'expense', { leafOnly: true, includeHidden: true })}
          templates={activeTemplates}
          initialTemplate={quickTemplate ?? undefined}
          defaultAssetId={moduleCurrencyId(readySnap.setting, 'transaction', readySnap.assets[0]?.id || '')}
          categoryShowHiddenDefault={readySnap.setting?.categoryPickerDefaultScope === 'all'}
          onSave={saveQuickExpense}
          onClose={() => { setQuickExpenseOpen(false); setQuickTemplate(null); onEntryClose?.(); }}
        />
      )}

      {creatingOwnTemplate && (
        <EntityFormModal
          spec={transactionTemplateForm(readySnap, { usesAccounts })}
          initial={creatingOwnTemplate}
          isNew
          onSave={async (entity) => { await store.transactionTemplates.put(entity); bump(); }}
          onClose={() => setCreatingOwnTemplate(null)}
        />
      )}

      {editingTx && (transactionEditor.loading || transactionEditor.error) && <DialogShell labelledBy="transaction-editor-loading" onDismiss={() => { setEditingTx(null); setRefundDraft(null); }} panelStyle={{ padding: 24, background: 'var(--surface)', borderRadius: 'var(--r-sm)', width: 'min(560px, calc(100vw - 24px))' }}>
        <h2 id="transaction-editor-loading">读取退款资料</h2>{transactionEditor.error ? <p role="alert">{transactionEditor.error}</p> : <p role="status">正在读取原消费和退款记录…</p>}
        {transactionEditor.error && <button type="button" className="zc-btn" onClick={transactionEditor.retry}>重新读取</button>}<button type="button" className="zc-btn" onClick={() => { setEditingTx(null); setRefundDraft(null); }}>关闭</button>
      </DialogShell>}
      {editingTx && !transactionEditor.loading && !transactionEditor.error && (
        <EntityFormModal
          key={`${entryGeneration}-${editingTx === 'new' ? 'new' : editingTx.id}`}
          workspace={false}
          initialFieldValues={editingTx === 'new' && !refundDraft && !templateDraft ? entryFields : undefined}
          retainEntryFields={retainEntryFields}
          onRetainEntryFieldsChange={setRetainEntryFields}
          onSaveContinue={editingTx === 'new' && !refundDraft ? (values) => {
            setEntryFields(continuedEntryFields(values, retainEntryFields));
            setTemplateDraft(null);
            setEntryGeneration((current) => current + 1);
          } : undefined}
          spec={transactionForm(transactionEditor.snapshot ?? readySnap, {
            usesAccounts,
            refundMode: editingTx === 'new' ? !!refundDraft : editingTx.type === 'refund',
            expenseOnly: !usesAccounts && !(editingTx === 'new' ? refundDraft : editingTx.type === 'refund'),
            refundRemaining: transactionEditor.remaining,
          })}
          initial={editingTx === 'new' ? refundDraft ?? templateDraft ?? undefined : editingTx}
          isNew={editingTx === 'new'}
          optionalFieldKeys={optionalTransactionFields(snap.setting, usesAccounts)}
          onSave={async (entity) => {
            await saveTx(entity);
            if (templateDraft) setOnboarding((current) => current ? updateOnboarding(current, { templateUsed: true }) : current);
            setTemplateDraft(null);
          }}
          onDelete={editingTx !== 'new' ? async () => voidTx(editingTx) : undefined}
          deleteLabel="作废"
          onClose={() => { setEditingTx(null); setRefundDraft(null); setTemplateDraft(null); onEntryClose?.(); }}
        />
      )}
      {refundHistoryFor && (
        <RefundHistoryDialog
          original={refundHistoryFor}
          refunds={refundsOf(refundHistoryFor)}
          remaining={remainingRefundAmount(refundHistoryFor)}
          assetCode={assetCodeOf}
          categories={readySnap.categories}
          onEditRefund={openRefundEditor}
          onVoidRefund={async (refundId) => { await voidTx({ id: refundId }); }}
          onNewRefund={(original) => { setRefundHistoryFor(null); startRefund(original); }}
          onClose={() => setRefundHistoryFor(null)}
        />
      )}
      {editingSplit && (
        <EntityFormModal
          workspace={false}
          spec={transactionSplitForm(snap)}
          initial={editingSplit === 'new' ? undefined : editingSplit}
          onSave={saveSplit}
          onDelete={editingSplit !== 'new' ? async () => deleteSplit(editingSplit) : undefined}
          onClose={() => setEditingSplit(null)}
        />
      )}
      {editingBudget && (
        <EntityFormModal
          spec={budgetCategoryForm(snap, budgetMonth)}
          initial={editingBudget === 'new' ? undefined : editingBudget}
          onSave={async (e) => {
            if (!isLeafCategory(e.category)) throw new Error('请选择二级分类，不能直接选择一级分类');
            await store.runInAuditBatch(
              `${editingBudget === 'new' ? '新增' : '编辑'}分类预算`,
              (transactionStore) => transactionStore.budgetCategories.put(e),
            );
            bump();
          }}
          onDelete={editingBudget !== 'new' ? async () => {
            const compensation = await deleteBudgetCategory(store, editingBudget.id, editingBudget.version);
            bump();
            undo.offer('预算已删除', async () => {
              await restoreDeletedBudgetCategory(store, compensation);
              bump();
            });
          } : undefined}
          onClose={() => setEditingBudget(null)}
        />
      )}
      {editingSchedule && (
        <EntityFormModal
          key={editingSchedule === 'new' ? `bill-new-${billPreset.name ?? ''}` : editingSchedule.id}
          spec={scheduledTransactionForm(snap, { usesAccounts })}
          initial={editingSchedule === 'new' ? undefined : editingSchedule}
          initialFieldValues={editingSchedule === 'new' ? billPreset : undefined}
          onSave={async (e) => {
            if (!usesAccounts && e.type === 'transfer') throw new Error('轻量模式不记录转账账单，请在设置中切换到账户模式');
            if (e.type !== 'transfer' && !isLeafCategory(e.category)) throw new Error('请选择二级分类，不能直接选择一级分类');
            await store.runInAuditBatch(
              `${editingSchedule === 'new' ? '新增' : '编辑'}定期交易`,
              async (transactionStore) => transactionStore.scheduledTransactions.put(await withRememberedPayee(transactionStore, e)),
            );
            bump();
          }}
          onDelete={editingSchedule !== 'new' ? async () => {
            const compensation = await archiveScheduledTransaction(store, editingSchedule.id, editingSchedule.version);
            bump();
            undo.offer(`定期交易“${editingSchedule.name}”已停用`, async () => {
              await restoreScheduledTransactionState(store, compensation);
              bump();
            });
          } : undefined}
          deleteLabel="停用"
          onClose={() => setEditingSchedule(null)}
        />
      )}
      {editingCategory && (
        <EntityFormModal
          workspace={false}
          spec={categoryForm(snap)}
          initial={editingCategory === 'new' ? undefined : editingCategory}
          onSave={async (e) => {
            await store.runInAuditBatch(
              `${editingCategory === 'new' ? '新增' : '编辑'}分类“${e.name}”`,
              (transactionStore) => transactionStore.categories.put(e),
            );
            bump();
          }}
          onDelete={editingCategory !== 'new' ? async () => {
            const compensation = await archiveMasterData(store, 'category', editingCategory.id, editingCategory.version);
            bump();
            undo.offer(`分类“${editingCategory.name}”已归档`, async () => {
              await restoreArchivedMasterData(store, compensation);
              bump();
            });
          } : undefined}
          deleteLabel="归档"
          onClose={() => setEditingCategory(null)}
        />
      )}
      {editingPayee && (
        <EntityFormModal
          workspace={false}
          spec={payeeForm(snap, { usesAccounts })}
          initial={editingPayee === 'new' ? undefined : editingPayee}
          onSave={async (e) => {
            await store.runInAuditBatch(
              `${editingPayee === 'new' ? '新增' : '编辑'}交易对象“${e.name}”`,
              (transactionStore) => transactionStore.payees.put(e),
            );
            bump();
          }}
          onDelete={editingPayee !== 'new' ? async () => {
            const compensation = await archiveMasterData(store, 'payee', editingPayee.id, editingPayee.version);
            bump();
            undo.offer(`交易对象“${editingPayee.name}”已归档`, async () => {
              await restoreArchivedMasterData(store, compensation);
              bump();
            });
          } : undefined}
          deleteLabel="归档"
          onClose={() => setEditingPayee(null)}
        />
      )}
      {usesAccounts && accountTask?.kind === 'reconcile' && (
        <ReconciliationModal
          store={store}
          snap={readySnap}
          session={accountTask.session}
          initialAccountId={accountTask.accountId}
          initialAssetId={accountTask.assetId}
          readVersion={rev}
          readOnly={!!preview}
          onChanged={bump}
          onClose={() => setAccountTask(null)}
        />
      )}
      {batchOpen && (
        <BatchEditModal
          snap={snap}
          usesAccounts={usesAccounts}
          count={selectedIds.length}
          transactions={readySnap.transactions.filter((t) => selectedIds.includes(t.id))}
          onSave={saveBatchEdits}
          onClose={() => setBatchOpen(false)}
        />
      )}
    </div>
  );
}
