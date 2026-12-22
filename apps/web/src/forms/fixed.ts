import {
  D, isValidDay, parseFixedWorkspace, fixedLocationPath, fixedEventLabel,
  type Attachment, type FixedAsset, type FixedAssetCashflowMode, type FixedAssetCategory,
  type FixedAssetConsumable, type FixedAssetEvent, type FixedAssetGoal,
  type FixedAssetUsageLog, type FixedAssetUsageMetric, type Transaction,
} from '@zichan/core';
import { amountExpressionHint, parseAmountInput } from '../form-number.js';
import type { Snapshot } from '../db/snapshot.js';
import type { EntityFormSpec } from '../ui/EntityFormModal.js';
import { categoryLabel, categoryOptions } from '../transactionMeta.js';
import { moduleCurrencyId } from '../currencyPreferences.js';
import {
  S, base, directionAccountOpts, payeeFields,
  categoryPickerPreference, settlementOpts, fixedCategoryOpts,
  FIXED_STATUS, FIXED_EVENTS, FIXED_USAGE_UNITS, FIXED_ENTRY_MODES,
  currentDate, parseAttachmentDrafts,
  type FixedAssetFormValue, type FixedAssetEventFormValue, type FixedAssetConsumableFormValue,
} from './shared.js';

export function fixedAssetCategoryForm(snap: Snapshot): EntityFormSpec<FixedAssetCategory> {
  return {
    title: '物品资产分类',
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'parentId', label: '一级分类', type: 'select', half: true, options: fixedCategoryOpts(snap, true), allowEmpty: true },
      { key: 'color', label: '颜色', type: 'color', half: true, placeholder: '#0f766e' },
      { key: 'sortOrder', label: '排序', type: 'number', half: true, defaultValue: '100' },
      { key: 'isHidden', label: '默认隐藏', type: 'checkbox', half: true },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'icon', label: '图标', type: 'icon', iconCategories: snap.fixedAssetCategories },
      { key: 'note', label: '关键字 / 备注', type: 'text', placeholder: '用于搜索物品分类，多个用空格或逗号分隔，如：iPhone MacBook 显卡' },
    ],
    toValues: (category) => ({
      icon: category.icon ?? '', name: category.name, parentId: category.parentId ?? '', color: category.color ?? '',
      sortOrder: String(category.sortOrder ?? 100), isHidden: category.isHidden ? 'true' : 'false',
      isActive: category.isActive ? 'true' : 'false', note: category.note ?? '',
    }),
    fromValues: (v, existing) => ({
      ...base(existing), icon: v.icon || '', name: v.name, parentId: S(v.parentId), color: S(v.color),
      sortOrder: Number(v.sortOrder || 100), isHidden: v.isHidden === 'true',
      isActive: v.isActive !== 'false', note: S(v.note),
    }) as FixedAssetCategory,
    validate: (v, existing) => {
      if (v.parentId === existing?.id) return { parentId: '分类不能把自己设为父级' } as Record<string, string>;
      const duplicate = snap.fixedAssetCategories.some((row) => row.id !== existing?.id && !row.isDeleted && (row.parentId ?? '') === (v.parentId ?? '') && row.name.trim().toLowerCase() === (v.name ?? '').trim().toLowerCase());
      return duplicate ? { name: '同一父级下已存在同名分类' } as Record<string, string> : undefined;
    },
  };
}

function parseFixedAmountInput(raw: string | undefined) {
  return parseAmountInput(raw, { allowZero: true });
}

function fixedAmountExpressionHint(raw: string | undefined, inflow: boolean): string | undefined {
  return amountExpressionHint(raw, { inflow });
}

const remainingCashflowAmount = (
  snap: Snapshot,
  transaction: { id: string; amount: string },
  excludeSource?: { sourceType: 'event' | 'consumable'; sourceId?: string },
) => {
  const allocated = snap.fixedCashflowLinks
    .filter((link) => !link.isDeleted
      && link.transactionId === transaction.id
      && !(excludeSource?.sourceId && link.sourceType === excludeSource.sourceType && link.sourceId === excludeSource.sourceId))
    .reduce((sum, link) => sum.plus(link.sourceAmount), D(0));
  return D(transaction.amount).minus(allocated);
};

const availableCashflowAmount = (
  snap: Snapshot,
  transaction: { id: string; amount: string },
  excludeSource?: { sourceType: 'event' | 'consumable'; sourceId?: string },
): string => {
  const remaining = remainingCashflowAmount(snap, transaction, excludeSource);
  return remaining.gt(0) ? remaining.toString() : transaction.amount;
};

const buildCashflowTransactionOptions = (
  snap: Snapshot,
  type: 'expense' | 'income',
  selectedId?: string,
  excludeSource?: { sourceType: 'event' | 'consumable'; sourceId?: string },
) => snap.transactions
  .filter((transaction) => {
    if (transaction.isDeleted || transaction.recordState === 'voided' || transaction.type !== type) return false;
    if (selectedId && transaction.id === selectedId) return true;
    return remainingCashflowAmount(snap, transaction, excludeSource).gt(0);
  })
  .sort((left, right) => right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt))
  .map((transaction) => {
    const remaining = remainingCashflowAmount(snap, transaction, excludeSource);
    const code = snap.assets.find((asset) => asset.id === transaction.assetId)?.code ?? '';
    const amountText = remaining.gt(0) && remaining.lt(transaction.amount)
      ? `剩余 ${remaining.toString()} / ${transaction.amount} ${code}`
      : `${transaction.amount} ${code}`;
    return {
      value: transaction.id,
      label: `${transaction.date} · ${transaction.description ?? transaction.merchant ?? categoryLabel(transaction.category, snap.categories)} · ${amountText}`,
    };
  });

const CASHFLOW_MODE_OPTIONS = [
  { value: 'record_only', label: '仅登记金额（不影响余额）' },
  { value: 'linked_transaction', label: '关联已有流水' },
  { value: 'create_transaction', label: '同时创建新流水（保存后转为关联）' },
];

const cashflowModeHint = (mode: string | undefined) => mode === 'linked_transaction'
  ? '绑定已记流水便于对账与合单拆分，不重复扣款，也不修改或作废原流水。'
  : mode === 'create_transaction'
    ? '保存时快捷新建一笔已入账流水并转为普通关联；如需补标签、地点或具体时间，可在流水页编辑。'
    : '只记录物品成本，不创建也不修改流水与账户余额。';

const LINKED_SOURCE_AMOUNT_HINT = '默认取该流水剩余可分配金额；若一笔流水合单买了多件物品，可只填归属本物品的金额（跨币种时填原流水币种金额）。';

export function fixedAssetForm(snap: Snapshot, attachments: Attachment[] = [], purchaseEvent?: FixedAssetEvent): EntityFormSpec<FixedAssetFormValue> {
  const workspace = parseFixedWorkspace(snap.setting?.fixedAssetWorkspaceJson);
  const asOf = currentDate();
  const preferredCurrency = moduleCurrencyId(snap.setting, 'fixed');
  const expenseCategories = categoryOptions(snap.categories, 'expense', { leafOnly: true, includeHidden: true });
  const suggestedExpenseCategory = (fixedCategoryId: string): string => {
    const fixedCategory = snap.fixedAssetCategories.find((row) => row.id === fixedCategoryId);
    const preferred = fixedCategory?.id === 'fixed-electronics-component' || fixedCategory?.id === 'fixed-electronics-peripheral' ? 'computer_accessories'
      : fixedCategory?.id === 'fixed-electronics-camera' || fixedCategory?.id === 'fixed-electronics-drone' ? 'camera_equipment'
      : fixedCategory?.id === 'fixed-work-book' ? 'books'
      : fixedCategory?.id === 'fixed-home-pet' ? 'pet_supplies'
      : fixedCategory?.id === 'fixed-home-baby' ? 'mother_baby'
      : fixedCategory?.id === 'fixed-home-outdoor' ? 'outdoor_equipment'
      : fixedCategory?.id === 'fixed-home-cookware' ? 'kitchenware'
      : fixedCategory?.id === 'fixed-home-bedding' ? 'bedding'
      : fixedCategory?.parentId === 'fixed-electronics' || fixedCategory?.parentId === 'fixed-work'
      ? 'digital_goods'
      : fixedCategory?.parentId === 'fixed-appliance' || fixedCategory?.parentId === 'fixed-home'
        ? 'furniture_appliance'
        : fixedCategory?.parentId === 'fixed-vehicle' && (fixedCategory.id === 'fixed-vehicle-accessory' || fixedCategory.id === 'fixed-vehicle-charger')
          ? 'car_accessories'
          : fixedCategory?.parentId === 'fixed-personal' && fixedCategory.id === 'fixed-personal-sport'
            ? 'sports_equipment'
            : fixedCategory?.parentId === 'fixed-personal' && (fixedCategory.id === 'fixed-personal-bag' || fixedCategory.id === 'fixed-personal-luggage')
              ? 'luggage_bags'
              : fixedCategory?.id === 'fixed-personal-clothing' || fixedCategory?.id === 'fixed-personal-shoes' ? 'clothing'
              : fixedCategory?.id === 'fixed-personal-beauty' ? 'beauty'
              : fixedCategory?.id === 'fixed-personal-eyewear' ? 'glasses_contacts'
              : fixedCategory?.id === 'fixed-personal-jewelry' || fixedCategory?.id === 'fixed-personal-watch' ? 'jewelry'
              : fixedCategory?.id === 'fixed-personal-toy' ? 'designer_toys'
              : fixedCategory?.id === 'fixed-work-stationery' ? 'stationery'
              : fixedCategory?.parentId === 'fixed-health' ? 'rehab_equipment'
              : fixedCategory?.parentId === 'fixed-property' ? 'housing'
              : 'other_shopping';
    return expenseCategories.find((row) => row.value === preferred)?.value
      ?? expenseCategories.find((row) => row.value === 'other_shopping')?.value
      ?? '';
  };
  const firstFixedCategoryId = fixedCategoryOpts(snap)[0]?.value ?? '';
  const expenseOptions = (values: Record<string, string>) => buildCashflowTransactionOptions(
    snap,
    'expense',
    values.cashflowTransactionId,
    { sourceType: 'event', sourceId: purchaseEvent?.id },
  );
  const usesAccounts = true;
  const files = (role: Attachment['role']) => attachments.filter((attachment) => attachment.role === role).map((attachment) => ({
    id: attachment.id, fileName: attachment.fileName, mimeType: attachment.mimeType, note: attachment.note,
    sizeBytes: attachment.sizeBytes, sha256: attachment.sha256,
    thumbnailSha256: attachment.thumbnailSha256, thumbnailSizeBytes: attachment.thumbnailSizeBytes,
    thumbnailMimeType: attachment.thumbnailMimeType,
  }));
  const currencyOptions = settlementOpts(snap, preferredCurrency);
  return {
    title: '物品资产',
    modalWidth: 860,
    moreInitiallyOpen: false,
    onFieldChange: (values, key, manual) => {
      let next = values;
      if (key === 'categoryId' && !manual.has('storageLocationId')) next = { ...next, storageLocationId: workspace.categoryLocations[values.categoryId ?? ''] ?? '' };
      if (key === 'purchaseDatePrecision' && values.purchaseDatePrecision === 'year' && !purchaseEvent?.cashflowMode) next = { ...next, cashflowMode: 'record_only' };
      if ((key === 'categoryId' || (key === 'cashflowMode' && values.cashflowMode === 'create_transaction' && !values.cashflowCategory))
        && !manual.has('cashflowCategory')) {
        next = { ...next, cashflowCategory: suggestedExpenseCategory(values.categoryId ?? '') };
      }
      if (key === 'purchaseMerchant') {
        next = { ...next, cashflowMerchant: next.purchaseMerchant ?? '', cashflowPayeeId: '' };
      }
      if (key === 'cashflowMode' && next.cashflowMode === 'create_transaction') {
        next = { ...next, cashflowMerchant: next.purchaseMerchant ?? '', cashflowPayeeId: '' };
      }
      if (key === 'cashflowTransactionId' && next.cashflowMode === 'linked_transaction') {
        const selected = snap.transactions.find((row) => row.id === next.cashflowTransactionId);
        if (selected) {
          const available = availableCashflowAmount(snap, selected, { sourceType: 'event', sourceId: purchaseEvent?.id });
          if (!manual.has('baseCurrencyAssetId') && currencyOptions.some((option) => option.value === selected.assetId)) {
            next = { ...next, baseCurrencyAssetId: selected.assetId };
          }
          if (!manual.has('purchaseDate') && next.purchaseDatePrecision !== 'year') {
            next = { ...next, purchaseDate: selected.date };
          }
          if (!manual.has('purchaseMerchant') && selected.merchant) {
            next = { ...next, purchaseMerchant: selected.merchant };
          }
          if (!manual.has('name') && !(next.name ?? '').trim() && (selected.description || selected.merchant)) {
            next = { ...next, name: selected.description || selected.merchant || '' };
          }
          const sameCurrency = !next.baseCurrencyAssetId || selected.assetId === next.baseCurrencyAssetId;
          if (!manual.has('purchaseAmount') && sameCurrency) {
            next = { ...next, purchaseAmount: available };
          }
        }
      }
      if (['purchaseAmount', 'cashflowMode', 'cashflowTransactionId', 'baseCurrencyAssetId'].includes(key)
        && next.cashflowMode === 'linked_transaction' && !manual.has('cashflowSourceAmount')) {
        const selected = snap.transactions.find((row) => row.id === next.cashflowTransactionId);
        const available = selected ? availableCashflowAmount(snap, selected, { sourceType: 'event', sourceId: purchaseEvent?.id }) : '';
        const parsedPurchase = parseFixedAmountInput(next.purchaseAmount);
        const purchaseNet = parsedPurchase.ok && D(parsedPurchase.netAmount).gt(0) ? parsedPurchase.netAmount : '';
        next = {
          ...next,
          cashflowSourceAmount: !selected || selected.assetId === next.baseCurrencyAssetId
            ? (purchaseNet || available)
            : '',
        };
      }
      return next;
    },
    fields: [
      { key: 'role', label: '物品形态', type: 'select', defaultValue: 'item', hidden: !!purchaseEvent, options: [
        { value: 'item', label: '整件物品' },
        { value: 'component', label: '可追踪配件（如内存、硬盘，可随时安装/拆下）' },
      ], hint: (v) => v.role === 'component' ? '未安装时显示在主列表并单独计费；安装到整机后费用自动并入该整机。' : undefined },
      { key: 'bundledFromAssetId', label: '原配件所属物品', type: 'text', hidden: true },
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'categoryId', label: '分类', type: 'category', half: true, options: fixedCategoryOpts(snap), required: true },
      { key: 'purchaseDatePrecision', label: '购买日期精度', type: 'select', half: true, defaultValue: 'day', options: [{ value: 'day', label: '准确到日' }, { value: 'year', label: '只记年份' }] },
      { key: 'purchaseDate', label: '购买日期', type: 'date', half: true, defaultValue: asOf, required: true, visibleWhen: (v) => v.purchaseDatePrecision !== 'year' },
      { key: 'purchaseYear', label: '购置年份', type: 'text', half: true, defaultValue: asOf.slice(0, 4), required: true, visibleWhen: (v) => v.purchaseDatePrecision === 'year', hint: '日期未补齐前不计算持有日均；资金来源仅可选择“仅登记”。' },
      { key: 'purchaseAmount', label: '购买金额', type: 'number', half: true, defaultValue: '0', required: true,
        placeholder: '0.00，支持如 200-10-4',
        hint: (v) => fixedAmountExpressionHint(v.purchaseAmount, false) },
      { key: 'baseCurrencyAssetId', label: '记账币种', type: 'select', half: true, options: currencyOptions, assetPicker: true, assetPresetOptions: true, required: true },
      { key: 'storageLocationId', label: '存放位置', type: 'select', half: true, allowEmpty: true, options: workspace.locations.filter((row) => !row.archived).map((row) => ({ value: row.id, label: fixedLocationPath(workspace.locations, row.id) })), hint: '在物品页“管理位置”中添加卧室、厨房或更细的位置。' },
      { key: 'status', label: '使用状态', type: 'select', half: true,
        options: (values) => FIXED_STATUS.filter((option) => option.value === 'active' || option.value === 'stored' || option.value === values.status),
        visibleWhen: (values) => values.status === 'active' || values.status === 'stored' },
      { key: 'purchaseMerchant', label: '购买商户', type: 'payee', payees: snap.payees, categories: snap.categories,
        payeeBinding: { nameKey: 'purchaseMerchant', categoryKey: 'cashflowCategory', type: 'expense', textOnly: true },
        visibleWhen: (values) => !values.bundledFromAssetId,
        hint: '填写一次即可；同时创建流水时也用作流水商户。关联已有流水不会修改原流水。' },
      { key: 'cashflowMode', label: '资金处理', type: 'select', defaultValue: 'record_only', options: CASHFLOW_MODE_OPTIONS, hint: (v) => cashflowModeHint(v.cashflowMode), required: true },
      { key: 'cashflowTransactionId', label: '已有支出流水', type: 'select', options: expenseOptions, allowEmpty: true, visibleWhen: (values) => values.cashflowMode === 'linked_transaction', required: true },
      { key: 'cashflowSourceAmount', label: '从该支出分配的金额', type: 'number', visibleWhen: (values) => values.cashflowMode === 'linked_transaction', required: true,
        placeholder: '填写归属本物品的流水金额',
        hint: LINKED_SOURCE_AMOUNT_HINT },
      { key: 'cashflowCategory', label: '支出二级分类', type: 'category', options: expenseCategories, defaultValue: suggestedExpenseCategory(firstFixedCategoryId), allowEmpty: true, ...categoryPickerPreference(snap), visibleWhen: (values) => values.cashflowMode === 'create_transaction', required: true },
      { key: 'cashflowAccountId', label: '付款账户', type: 'select', options: directionAccountOpts(snap, 'expense'), allowEmpty: !usesAccounts, visibleWhen: (values) => values.cashflowMode === 'create_transaction', required: usesAccounts },
      { key: 'cashflowPayeeId', label: '流水交易对象', type: 'text', hidden: true },
      { key: 'cashflowMerchant', label: '流水商户', type: 'text', hidden: true },
      { key: 'cashflowDescription', label: '支出描述', type: 'text', section: 'more', visibleWhen: (values) => values.cashflowMode === 'create_transaction', placeholder: '默认使用“购买 + 物品名称”' },
      { key: 'activatedDate', label: '启用日期', type: 'date', half: true, section: 'more' },
      { key: 'tag', label: '标签', type: 'text', half: true, section: 'more', placeholder: '主力机 / 客厅' },
      { key: 'brand', label: '品牌', type: 'text', half: true, section: 'more' },
      { key: 'model', label: '型号', type: 'text', half: true, section: 'more' },
      { key: 'serialNumber', label: '序列号', type: 'text', half: true, section: 'more' },
      { key: 'barcode', label: '条形码 / 设备码', type: 'text', half: true, section: 'more', deviceAction: 'scan-barcode' },
      { key: 'orderNumber', label: '订单号', type: 'text', half: true, section: 'more' },
      { key: 'warrantyEndDate', label: '保修截止日', type: 'date', half: true, section: 'more' },
      { key: 'returnDeadline', label: '退货截止日', type: 'date', half: true, section: 'more' },
      { key: 'priceProtectionDeadline', label: '价保截止日', type: 'date', half: true, section: 'more' },
      { key: 'maintenanceDueDate', label: '下次保养日期', type: 'date', half: true, section: 'more' },
      { key: 'maintenanceIntervalDays', label: '保养间隔（天）', type: 'number', half: true, section: 'more', hint: '可不填；填写后，完成保养会生成下次日期。' },
      { key: 'reminderDaysBefore', label: '提前提醒（天）', type: 'number', half: true, defaultValue: '7', section: 'more' },
      { key: 'warrantyProvider', label: '保修方', type: 'text', half: true, section: 'more' },
      { key: 'imageFiles', label: '物品图片', type: 'file', section: 'more', accept: 'image/*', multiple: true, capture: 'environment' },
      { key: 'invoiceFiles', label: '发票 / 购买凭证', type: 'file', section: 'more', accept: 'image/*,.pdf', multiple: true, capture: 'environment' },
      { key: 'warrantyFiles', label: '保修凭证 / 说明书', type: 'file', section: 'more', accept: 'image/*,.pdf', multiple: true, capture: 'environment' },
      { key: 'note', label: '备注', type: 'textarea', section: 'more' },
    ],
    toValues: (asset) => {
      const cashflowLink = snap.fixedCashflowLinks.find((row) => !row.isDeleted && row.sourceType === 'event' && row.sourceId === purchaseEvent?.id);
      const cashflowTransaction = cashflowLink ? snap.transactions.find((row) => row.id === cashflowLink.transactionId) : undefined;
      const purchaseMerchant = asset.purchaseMerchant || cashflowTransaction?.merchant || '';
      const createdCashflow = purchaseEvent?.cashflowMode === 'create_transaction';
      return ({
      name: asset.name, role: asset.role ?? 'item', bundledFromAssetId: asset.bundledFromAssetId ?? '', categoryId: asset.categoryId, tag: asset.tag ?? '', status: asset.status,
      purchaseDate: asset.purchaseDate, purchaseDatePrecision: asset.purchaseDatePrecision ?? 'day', purchaseYear: asset.purchaseDate.slice(0, 4), storageLocationId: asset.storageLocationId ?? '',
      returnDeadline: asset.returnDeadline ?? '', priceProtectionDeadline: asset.priceProtectionDeadline ?? '', maintenanceDueDate: asset.maintenanceDueDate ?? '',
      maintenanceIntervalDays: asset.maintenanceIntervalDays?.toString() ?? '', reminderDaysBefore: (asset.reminderDaysBefore ?? 7).toString(),
      purchaseAmount: purchaseEvent?.amountExpression || asset.purchaseAmount || purchaseEvent?.amountBase || '0', activatedDate: asset.activatedDate ?? '', baseCurrencyAssetId: asset.baseCurrencyAssetId,
      cashflowMode: cashflowLink ? 'linked_transaction' : 'record_only',
      cashflowTransactionId: cashflowLink?.transactionId ?? '', cashflowSourceAmount: cashflowLink?.sourceAmount ?? purchaseEvent?.amountBase ?? '',
      cashflowCategory: cashflowTransaction?.category ?? '', cashflowAccountId: cashflowTransaction?.accountId ?? '',
      cashflowPayeeId: createdCashflow && purchaseMerchant.trim() !== (cashflowTransaction?.merchant ?? '').trim()
        ? '' : cashflowTransaction?.payeeId ?? '',
      cashflowMerchant: createdCashflow ? purchaseMerchant : cashflowTransaction?.merchant ?? '',
      cashflowDescription: cashflowTransaction?.description ?? '',
      brand: asset.brand ?? '', model: asset.model ?? '', serialNumber: asset.serialNumber ?? '', barcode: asset.barcode ?? '',
      purchaseMerchant, orderNumber: asset.orderNumber ?? '', warrantyEndDate: asset.warrantyEndDate ?? '',
      warrantyProvider: asset.warrantyProvider ?? '', imageFiles: JSON.stringify(files('image')),
      invoiceFiles: JSON.stringify(files('invoice')), warrantyFiles: JSON.stringify([...files('warranty'), ...files('manual')]), note: asset.note ?? '',
    });
    },
    fromValues: (v, existing, formFiles) => ({
      ...base(existing), name: v.name, role: (v.role || 'item') as FixedAsset['role'], bundledFromAssetId: S(v.bundledFromAssetId), categoryId: v.categoryId, tag: S(v.tag), status: v.status as FixedAsset['status'],
      purchaseDate: v.purchaseDatePrecision === 'year' ? `${v.purchaseYear}-01-01` : v.purchaseDate, purchaseDatePrecision: v.purchaseDatePrecision as FixedAsset['purchaseDatePrecision'],
      storageLocationId: S(v.storageLocationId), locationMovesJson: existing?.locationMovesJson,
      returnDeadline: S(v.returnDeadline), priceProtectionDeadline: S(v.priceProtectionDeadline), maintenanceDueDate: S(v.maintenanceDueDate),
      maintenanceIntervalDays: v.maintenanceIntervalDays ? Number(v.maintenanceIntervalDays) : undefined,
      reminderDaysBefore: v.reminderDaysBefore ? Number(v.reminderDaysBefore) : 7,
      purchaseAmount: (() => { const parsed = parseFixedAmountInput(v.purchaseAmount); return parsed.ok ? parsed.netAmount : D(v.purchaseAmount || 0).toString(); })(),
      purchaseAmountExpression: (() => { const parsed = parseFixedAmountInput(v.purchaseAmount); return parsed.ok ? parsed.expression : undefined; })(),
      activatedDate: S(v.activatedDate), baseCurrencyAssetId: v.baseCurrencyAssetId,
      cashflowMode: (v.cashflowMode || 'record_only') as FixedAssetCashflowMode,
      cashflowTransactionId: S(v.cashflowTransactionId), cashflowSourceAmount: S(v.cashflowSourceAmount),
      cashflowCategory: S(v.cashflowCategory), cashflowAccountId: S(v.cashflowAccountId),
      cashflowPayeeId: S(v.cashflowPayeeId), cashflowMerchant: S(v.cashflowMerchant), cashflowDescription: S(v.cashflowDescription),
      brand: S(v.brand), model: S(v.model), serialNumber: S(v.serialNumber), barcode: S(v.barcode),
      purchaseMerchant: S(v.purchaseMerchant), orderNumber: S(v.orderNumber), warrantyEndDate: S(v.warrantyEndDate),
      warrantyProvider: S(v.warrantyProvider), note: S(v.note),
      attachmentDrafts: [
        ...(formFiles?.imageFiles ?? parseAttachmentDrafts(v.imageFiles)).map((draft) => ({ ...draft, role: 'image' as const })),
        ...(formFiles?.invoiceFiles ?? parseAttachmentDrafts(v.invoiceFiles)).map((draft) => ({ ...draft, role: 'invoice' as const })),
        ...(formFiles?.warrantyFiles ?? parseAttachmentDrafts(v.warrantyFiles)).map((draft) => ({ ...draft, role: 'warranty' as const })),
      ],
    }) as FixedAssetFormValue,
    validate: (v) => {
      if (v.purchaseDatePrecision === 'year') {
        if (!/^\d{4}$/.test(v.purchaseYear ?? '') || !isValidDay(`${v.purchaseYear}-01-01`)) return { purchaseYear: '请填写四位有效年份' };
        if (v.cashflowMode !== 'record_only' || purchaseEvent?.cashflowMode && purchaseEvent.cashflowMode !== 'record_only') return { purchaseDatePrecision: '只记年份时不能关联资金，请先补齐准确购买日期' };
      }
      for (const [key, min, max] of [['maintenanceIntervalDays', 1, 36500], ['reminderDaysBefore', 0, 365]] as const) {
        if (v[key] && (!Number.isInteger(Number(v[key])) || Number(v[key]) < min || Number(v[key]) > max)) return { [key]: `请填写 ${min}–${max} 的整数` };
      }
      if (v.warrantyEndDate && v.purchaseDate && v.warrantyEndDate < v.purchaseDate) return { warrantyEndDate: '保修截止日不能早于购买日期' } as Record<string, string>;
      if (v.activatedDate && v.purchaseDate && v.activatedDate < v.purchaseDate) return { activatedDate: '启用日期不能早于购买日期' } as Record<string, string>;
      const parsedPurchase = parseFixedAmountInput(v.purchaseAmount);
      if (!parsedPurchase.ok) return { purchaseAmount: parsedPurchase.error } as Record<string, string>;
      if (D(parsedPurchase.netAmount).lt(0)) return { purchaseAmount: '购买金额不能为负数' } as Record<string, string>;
      if (v.cashflowMode !== 'record_only' && !D(parsedPurchase.netAmount).gt(0)) return { purchaseAmount: '关联资金时购买金额必须大于 0' } as Record<string, string>;
      if (v.cashflowMode === 'linked_transaction' && !v.cashflowTransactionId) return { cashflowTransactionId: '请选择已有支出流水' } as Record<string, string>;
      if (v.cashflowMode === 'linked_transaction' && !D(v.cashflowSourceAmount || 0).gt(0)) return { cashflowSourceAmount: '分配金额必须大于 0' } as Record<string, string>;
      if (v.cashflowMode === 'create_transaction' && !v.cashflowCategory) return { cashflowCategory: '请选择支出二级分类' } as Record<string, string>;
      if (v.cashflowMode === 'create_transaction' && usesAccounts && !v.cashflowAccountId) return { cashflowAccountId: '请选择付款账户' } as Record<string, string>;
      return undefined;
    },
  };
}

export function fixedEventForm(
  snap: Snapshot,
  fixedAssetId: string,
  asOf = currentDate(),
  investedCost = '0',
): EntityFormSpec<FixedAssetEventFormValue> {
  const usesAccounts = true;
  const isFinancial = (values: Record<string, string>) => ['repair', 'maintenance', 'upgrade', 'part_sale', 'sale'].includes(values.type ?? '');
  const isInflow = (values: Record<string, string>) => values.type === 'sale' || values.type === 'part_sale';
  const fixedAsset = snap.fixedAssets.find((row) => row.id === fixedAssetId);
  const fixedCategory = snap.fixedAssetCategories.find((row) => row.id === fixedAsset?.categoryId);
  const hasInstalledComponents = snap.fixedEvents.some((row) => !row.isDeleted
    && row.type === 'install' && row.hostAssetId === fixedAssetId);
  const suggestedCategory = (type: string): string => {
    const preferred = type === 'sale' || type === 'part_sale' ? 'sale_income'
      : ['repair', 'maintenance'].includes(type) ? fixedCategory?.parentId === 'fixed-vehicle' ? 'car_repair'
        : fixedCategory?.parentId === 'fixed-home' || fixedCategory?.parentId === 'fixed-appliance' ? 'home_repair' : ''
        : fixedCategory?.id === 'fixed-electronics-computer' ? 'computer_accessories'
          : fixedCategory?.id === 'fixed-electronics-phone' ? 'phone_accessories'
            : fixedCategory?.parentId === 'fixed-electronics' || fixedCategory?.parentId === 'fixed-work' ? 'digital_goods'
              : fixedCategory?.parentId === 'fixed-appliance' || fixedCategory?.parentId === 'fixed-home' ? 'furniture_appliance'
                : 'other_shopping';
    const options = categoryOptions(snap.categories, type === 'sale' || type === 'part_sale' ? 'income' : 'expense', { leafOnly: true, includeHidden: true });
    return options.some((row) => row.value === preferred) ? preferred : '';
  };
  const transactionOptions = (values: Record<string, string>) => buildCashflowTransactionOptions(
    snap,
    isInflow(values) ? 'income' : 'expense',
    values.cashflowTransactionId,
  );
  return {
    title: '物品生命周期事件',
    modalWidth: 760,
    summary: (v) => ['activate', 'store'].includes(v.type ?? '') ? '只改变使用状态，不新增费用；闲置期间仍计入持有日均。' : ['scrap', 'gift', 'retire'].includes(v.type ?? '') ? '本次仅处理当前物品或配件，历史投入保留；归档只隐藏档案，不代替处置。若有回收收入，请登记售出。' : v.type === 'part_sale' ? '适用于没有单独建档的配件。已建档电池等请在其配件档案中记录售出。' : '实际费用可仅登记、关联已有流水或同时创建流水。',
    onFieldChange: (values, key, manual) => {
      let next = values;
      if (key === 'cashflowMode' && next.cashflowMode === 'create_transaction' && !next.cashflowCategory && !manual.has('cashflowCategory')) {
        next = { ...next, cashflowCategory: suggestedCategory(next.type ?? '') };
      }
      if (key === 'type') {
        const options = categoryOptions(snap.categories, isInflow(next) ? 'income' : 'expense', { leafOnly: true, includeHidden: true });
        if (!(manual.has('cashflowCategory') && options.some((row) => row.value === next.cashflowCategory))) {
          next = { ...next, cashflowCategory: isFinancial(next) ? suggestedCategory(next.type ?? '') : '' };
        }
      }
      if (key === 'cashflowTransactionId' && isFinancial(next) && next.cashflowMode === 'linked_transaction') {
        const selected = snap.transactions.find((row) => row.id === next.cashflowTransactionId);
        if (selected) {
          const available = availableCashflowAmount(snap, selected);
          if (!manual.has('date')) next = { ...next, date: selected.date };
          if (!manual.has('amountBase') && (!fixedAsset?.baseCurrencyAssetId || selected.assetId === fixedAsset.baseCurrencyAssetId)) {
            next = { ...next, amountBase: available };
          }
        }
      }
      if (['amountBase', 'cashflowMode', 'cashflowTransactionId'].includes(key)
        && isFinancial(next) && next.cashflowMode === 'linked_transaction' && !manual.has('cashflowSourceAmount')) {
        const selected = snap.transactions.find((row) => row.id === next.cashflowTransactionId);
        const available = selected ? availableCashflowAmount(snap, selected) : '';
        const parsedAmount = parseFixedAmountInput(next.amountBase);
        const amountNet = parsedAmount.ok && D(parsedAmount.netAmount).gt(0) ? parsedAmount.netAmount : '';
        next = {
          ...next,
          cashflowSourceAmount: !selected || selected.assetId === fixedAsset?.baseCurrencyAssetId
            ? (amountNet || available)
            : '',
        };
      }
      return next;
    },
    fields: [
      { key: 'type', label: '事件类型', type: 'select', half: true, options: FIXED_EVENTS
        .filter((option) => !['purchase', 'install', 'detach', 'operating_cost'].includes(option.value)
          && (fixedAsset?.role !== 'component' || option.value !== 'part_sale'))
        .map((option) => ({ ...option, label: fixedEventLabel(option.value as FixedAssetEvent['type'], fixedAsset?.role === 'component') })), required: true },
      { key: 'date', label: '日期', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'amountBase', label: '本次金额', type: 'number', half: true, defaultValue: '0', required: true,
        placeholder: '0.00，支持如 200-10-4',
        hint: (v) => isFinancial(v) ? fixedAmountExpressionHint(v.amountBase, isInflow(v)) : undefined,
        visibleWhen: (v) => isFinancial(v) || v.type === 'residual_update' },
      { key: 'valueMode', label: '参考现值录入口径', type: 'select', half: true, visibleWhen: (v) => v.type === 'residual_update', options: [{ value: 'residual', label: '当前参考现值' }, { value: 'depreciation', label: '累计损耗金额' }] },
      { key: 'cashflowMode', label: '资金处理', type: 'select', defaultValue: 'record_only', options: CASHFLOW_MODE_OPTIONS, hint: (v) => cashflowModeHint(v.cashflowMode), visibleWhen: isFinancial, required: true },
      { key: 'cashflowTransactionId', label: '已有资金流水', type: 'select', options: transactionOptions, allowEmpty: true, visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'linked_transaction', required: true },
      { key: 'cashflowSourceAmount', label: '从该流水分配的金额', type: 'number', visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'linked_transaction', required: true,
        placeholder: '填写归属本事件的流水金额',
        hint: LINKED_SOURCE_AMOUNT_HINT },
      { key: 'cashflowCategory', label: '流水二级分类', type: 'category', options: (values) => categoryOptions(snap.categories, isInflow(values) ? 'income' : 'expense', { leafOnly: true, includeHidden: true }), allowEmpty: true, ...categoryPickerPreference(snap), visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'create_transaction', required: true },
      { key: 'cashflowAccountId', label: '付款 / 收款账户', type: 'select', half: true, resetWhen: ['type'], options: (v) => directionAccountOpts(snap, isInflow(v) ? 'income' : 'expense'), allowEmpty: !usesAccounts, visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'create_transaction', required: usesAccounts },
      ...payeeFields(snap, 'cashflowPayeeId', 'cashflowMerchant', { payeeBinding: { nameKey: 'cashflowMerchant', categoryKey: 'cashflowCategory', type: (v) => v.type === 'sale' || v.type === 'part_sale' ? 'income' : 'expense' }, visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'create_transaction' }),
      { key: 'cashflowDescription', label: '流水描述', type: 'text', visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'create_transaction' },
      { key: 'cashflowReportingTreatment', label: '出售报表口径', type: 'select', half: true, defaultValue: 'ordinary', options: [
        { value: 'ordinary', label: '计入收入' },
        { value: 'balance_only', label: '仅增加余额，不计收入' },
      ], visibleWhen: (values) => isInflow(values) && values.cashflowMode === 'create_transaction' },
      { key: 'includeComponents', label: '已安装配件随整机出售', type: 'checkbox', defaultValue: 'false',
        visibleWhen: (values) => values.type === 'sale' && fixedAsset?.role !== 'component' && (hasInstalledComponents || values.includeComponents === 'true') },
      { key: 'note', label: '备注', type: 'text', hint: '未单独建档的配件售出时，填写配件名称。可追踪配件请进入该配件档案记录处置。' },
    ],
    toValues: (event) => {
      const link = snap.fixedCashflowLinks.find((row) => !row.isDeleted && row.sourceType === 'event' && row.sourceId === event.id);
      const transaction = link ? snap.transactions.find((row) => row.id === link.transactionId) : undefined;
      return {
        type: event.type,
        date: event.date,
        amountBase: event.amountExpression || event.enteredAmount || event.amountBase,
        valueMode: event.valueMode ?? 'residual',
        cashflowMode: link ? 'linked_transaction' : 'record_only',
        cashflowTransactionId: link?.transactionId ?? '',
        cashflowSourceAmount: link?.sourceAmount ?? event.amountBase,
        cashflowCategory: transaction?.category ?? '',
        cashflowAccountId: transaction?.accountId ?? '',
        cashflowPayeeId: transaction?.payeeId ?? '',
        cashflowMerchant: transaction?.merchant ?? '',
        cashflowDescription: transaction?.description ?? '',
        cashflowReportingTreatment: transaction?.reportingTreatment ?? 'ordinary',
        includeComponents: snap.fixedEvents.some((row) => row.parentSaleEventId === event.id && !row.isDeleted) ? 'true' : 'false',
        note: event.note ?? '',
      };
    },
    fromValues: (v, existing) => {
      const type = v.type as FixedAssetEvent['type'];
      const parsedEntered = isFinancial(v) || type === 'residual_update' ? parseFixedAmountInput(v.amountBase) : { ok: true as const, netAmount: existing?.type === type ? existing.amountBase : '0' };
      const entered = D(parsedEntered.ok ? parsedEntered.netAmount : 0);
      const valueMode = v.valueMode as FixedAssetEvent['valueMode'];
      const amountBase = type === 'residual_update' && valueMode === 'depreciation'
        ? D(investedCost).minus(entered)
        : entered;
      const financial = ['repair', 'maintenance', 'upgrade', 'part_sale', 'sale'].includes(type);
      return {
        ...base(existing),
        fixedAssetId: existing?.fixedAssetId ?? fixedAssetId,
        type,
        date: v.date,
        amountBase: amountBase.toString(),
        amountExpression: type !== 'residual_update' && parsedEntered.ok ? parsedEntered.expression : undefined,
        valueMode: type === 'residual_update' ? valueMode : undefined,
        enteredAmount: type === 'residual_update' ? entered.toString() : undefined,
        cashflowMode: financial ? (v.cashflowMode || 'record_only') as FixedAssetCashflowMode : undefined,
        cashflowTransactionId: S(v.cashflowTransactionId),
        cashflowSourceAmount: S(v.cashflowSourceAmount),
        cashflowCategory: S(v.cashflowCategory),
        cashflowAccountId: S(v.cashflowAccountId),
        cashflowPayeeId: S(v.cashflowPayeeId),
        cashflowMerchant: S(v.cashflowMerchant),
        cashflowDescription: S(v.cashflowDescription),
        cashflowReportingTreatment: (v.cashflowReportingTreatment || 'ordinary') as Transaction['reportingTreatment'],
        includeComponents: v.includeComponents === 'true',
        note: S(v.note),
      } as FixedAssetEventFormValue;
    },
    validate: (v) => {
      const errors: Record<string, string> = {};
      const parsedAmount = isFinancial(v) || v.type === 'residual_update' ? parseFixedAmountInput(v.amountBase) : { ok: true as const, netAmount: '0' };
      if (!parsedAmount.ok) {
        errors.amountBase = parsedAmount.error;
        return errors;
      }
      const amount = D(parsedAmount.netAmount);
      if (amount.lt(0)) errors.amountBase = '金额不能小于 0';
      if (v.type === 'residual_update' && v.valueMode === 'depreciation' && amount.gt(investedCost)) errors.amountBase = '累计损耗不能超过当前累计投入';
      if (isFinancial(v) && v.cashflowMode !== 'record_only' && !amount.gt(0)) errors.amountBase = '关联资金时金额必须大于 0';
      if (isFinancial(v) && v.cashflowMode === 'linked_transaction' && !v.cashflowTransactionId) errors.cashflowTransactionId = '请选择已有流水';
      if (isFinancial(v) && v.cashflowMode === 'linked_transaction' && !D(v.cashflowSourceAmount || 0).gt(0)) errors.cashflowSourceAmount = '分配金额必须大于 0';
      if (isFinancial(v) && v.cashflowMode === 'create_transaction' && !v.cashflowCategory) errors.cashflowCategory = '请选择流水二级分类';
      if (isFinancial(v) && v.cashflowMode === 'create_transaction' && usesAccounts && !v.cashflowAccountId) errors.cashflowAccountId = '请选择账户';
      if (v.type === 'part_sale' && !(v.note ?? '').trim()) errors.note = '请填写卖出的配件名称';
      return Object.keys(errors).length > 0 ? errors : undefined;
    },
  };
}

export type FixedComponentPlacementFormValue = FixedAssetEvent & {
  allocateCost?: string;
  referenceValue?: string;
};

export function fixedComponentPlacementForm(
  snap: Snapshot,
  componentId: string,
  currentHostId?: string,
): EntityFormSpec<FixedComponentPlacementFormValue> {
  const component = snap.fixedAssets.find((row) => row.id === componentId);
  const isPlainItem = component?.role !== 'component';
  const isBundled = !!component?.bundledFromAssetId;
  const hosts = snap.fixedAssets
    .filter((row) => !row.isDeleted && row.role !== 'component' && row.id !== componentId
      && row.baseCurrencyAssetId === component?.baseCurrencyAssetId
      && !['sold', 'scrapped', 'retired', 'gifted'].includes(row.status))
    .map((row) => ({ value: row.id, label: row.name }));
  return {
    title: isPlainItem ? '安装到其他物品' : currentHostId ? '拆下或转装配件' : '安装配件',
    summary: isPlainItem
      ? () => '安装后该物品将转为可追踪配件，投入自动并入目标整机；日后拆下即可恢复单独计费并回到主列表。'
      : undefined,
    fields: [
      { key: 'type', label: '操作', type: 'select', half: true, options: isPlainItem
        ? [{ value: 'install', label: '安装到目标物品' }]
        : [
          { value: 'install', label: currentHostId ? '转装到另一件物品' : '安装到物品' },
          ...(currentHostId ? [{ value: 'detach', label: '拆下，暂不安装' }] : []),
        ], required: true },
      { key: 'date', label: '操作日期', type: 'date', half: true, defaultValue: currentDate(), required: true },
      { key: 'hostAssetId', label: '目标物品', type: 'select', options: hosts, allowEmpty: true,
        visibleWhen: (values) => values.type === 'install', required: true },
      { key: 'allocateCost', label: '从原整机分摊成本（可选）', type: 'number', half: true,
        placeholder: '留空为 0（费用继续归原整机）',
        hint: '填写后将从原整机购入金额中划出对应成本给该配件，此后独立计费；不动银行流水。',
        visibleWhen: (values) => !isPlainItem && isBundled && values.type === 'detach' },
      { key: 'referenceValue', label: '拆下时参考现值（可选）', type: 'number', half: isBundled,
        placeholder: '如二手市场估价',
        hint: isBundled
          ? '仅作市场估值参考，不抵扣真实净投入。'
          : '拆下后该配件会回到主列表并恢复单独计费；参考现值仅作估价参考。',
        visibleWhen: (values) => !isPlainItem && values.type === 'detach' },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (event) => ({
      type: event.type,
      date: event.date,
      hostAssetId: event.hostAssetId ?? '',
      allocateCost: '',
      referenceValue: '',
      note: event.note ?? '',
    }),
    fromValues: (values, existing) => ({
      ...base(existing), fixedAssetId: componentId, type: values.type as FixedAssetEvent['type'],
      date: values.date, hostAssetId: values.type === 'install' ? values.hostAssetId : undefined,
      amountBase: '0', note: S(values.note),
      allocateCost: S(values.allocateCost),
      referenceValue: S(values.referenceValue),
    }) as FixedComponentPlacementFormValue,
    validate: (values) => {
      const errors: Record<string, string> = {};
      if (values.type === 'install' && !values.hostAssetId) errors.hostAssetId = '请选择目标物品';
      if (values.type === 'detach') {
        if (values.allocateCost && (!/^\d+(\.\d+)?$/.test(values.allocateCost.trim()) || D(values.allocateCost).lt(0))) {
          errors.allocateCost = '请填写非负数字';
        }
        if (values.referenceValue && (!/^\d+(\.\d+)?$/.test(values.referenceValue.trim()) || D(values.referenceValue).lt(0))) {
          errors.referenceValue = '请填写非负数字';
        }
      }
      return Object.keys(errors).length ? errors : undefined;
    },
  };
}

export function fixedUpgradeConversionForm(snap: Snapshot, host: FixedAsset, upgrade: FixedAssetEvent): EntityFormSpec<FixedAsset> {
  const hostCategory = snap.fixedAssetCategories.find((row) => row.id === host.categoryId);
  const componentCategoryId = hostCategory?.parentId === 'fixed-electronics'
    ? 'fixed-electronics-component' : 'fixed-other-component';
  const preferred = snap.fixedAssetCategories.find((row) => row.id === componentCategoryId && row.isActive && !row.isDeleted);
  return {
    title: '将升级支出转为可追踪配件',
    summary: () => `原升级支出 ${upgrade.amountBase} 将改归新配件；原资金流水和总投入保持不变。`,
    fields: [
      { key: 'name', label: '配件名称', type: 'text', required: true, placeholder: '例如：32 GB 内存' },
      { key: 'categoryId', label: '配件分类', type: 'category', options: fixedCategoryOpts(snap),
        defaultValue: preferred?.id ?? fixedCategoryOpts(snap)[0]?.value, required: true },
      { key: 'brand', label: '品牌', type: 'text', half: true },
      { key: 'model', label: '型号', type: 'text', half: true },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (component) => ({ name: component.name, categoryId: component.categoryId,
      brand: component.brand ?? '', model: component.model ?? '', note: component.note ?? '' }),
    fromValues: (values, existing) => ({
      ...base(existing), name: values.name, role: 'component', categoryId: values.categoryId,
      status: 'active', purchaseDate: upgrade.date, baseCurrencyAssetId: host.baseCurrencyAssetId,
      brand: S(values.brand), model: S(values.model), note: S(values.note),
    }) as FixedAsset,
  };
}

export function fixedUsageMetricForm(fixedAssetId: string): EntityFormSpec<FixedAssetUsageMetric> {
  return {
    title: '使用量指标',
    fields: [
      { key: 'name', label: '指标名称', type: 'text', half: true, required: true, placeholder: '里程 / 使用时长 / 使用次数' },
      { key: 'unit', label: '单位', type: 'select', half: true, options: FIXED_USAGE_UNITS, required: true },
      { key: 'customUnit', label: '自定义单位', type: 'text', half: true, placeholder: '页 / 杯 / 次循环' },
      { key: 'entryMode', label: '录入方式', type: 'select', half: true, options: FIXED_ENTRY_MODES, required: true },
      { key: 'startValue', label: '初始读数', type: 'number', half: true, defaultValue: '0', required: true },
      { key: 'isPrimary', label: '主指标', type: 'checkbox', half: true },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'sortOrder', label: '排序', type: 'number', half: true, defaultValue: '100' },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (metric) => ({ name: metric.name, unit: metric.unit, customUnit: metric.customUnit ?? '', entryMode: metric.entryMode, startValue: metric.startValue, isPrimary: metric.isPrimary ? 'true' : 'false', isActive: metric.isActive ? 'true' : 'false', sortOrder: String(metric.sortOrder ?? 100), note: metric.note ?? '' }),
    fromValues: (v, existing) => ({ ...base(existing), fixedAssetId: existing?.fixedAssetId ?? fixedAssetId, name: v.name, unit: v.unit as FixedAssetUsageMetric['unit'], customUnit: S(v.customUnit), entryMode: v.entryMode as FixedAssetUsageMetric['entryMode'], startValue: D(v.startValue || 0).toString(), isPrimary: v.isPrimary === 'true', isActive: v.isActive !== 'false', sortOrder: Number(v.sortOrder || 100), note: S(v.note) }) as FixedAssetUsageMetric,
    validate: (v) => v.unit === 'custom' && !(v.customUnit ?? '').trim() ? { customUnit: '自定义单位不能为空' } as Record<string, string> : D(v.startValue || 0).lt(0) ? { startValue: '初始读数不能为负数' } as Record<string, string> : undefined,
  };
}

export function fixedUsageLogForm(metric: FixedAssetUsageMetric, asOf = currentDate()): EntityFormSpec<FixedAssetUsageLog> {
  return {
    title: '使用量记录',
    fields: [
      { key: 'date', label: '日期', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'value', label: metric.entryMode === 'meter' ? '当前累计读数' : '本次增加量', type: 'number', half: true, required: true },
      { key: 'entryMode', label: '录入方式', type: 'select', half: true, options: FIXED_ENTRY_MODES, required: true, defaultValue: metric.entryMode },
      { key: 'note', label: '备注', type: 'text', half: true },
    ],
    toValues: (log) => ({ date: log.date, value: log.value, entryMode: log.entryMode, note: log.note ?? '' }),
    fromValues: (v, existing) => ({ ...base(existing), fixedAssetId: existing?.fixedAssetId ?? metric.fixedAssetId, metricId: existing?.metricId ?? metric.id, date: v.date, value: D(v.value || 0).toString(), entryMode: v.entryMode as FixedAssetUsageLog['entryMode'], note: S(v.note) }) as FixedAssetUsageLog,
    validate: (v) => D(v.value || 0).gt(0) ? undefined : { value: '使用量必须大于 0' },
  };
}

export function fixedConsumableForm(
  snap: Snapshot,
  fixedAssetId: string,
  metrics: FixedAssetUsageMetric[],
  asOf = currentDate(),
  existing?: FixedAssetConsumable,
): EntityFormSpec<FixedAssetConsumableFormValue> {
  const metricOptions = metrics
    .filter((metric) => !metric.isDeleted && metric.fixedAssetId === fixedAssetId && (metric.isActive || metric.id === existing?.usageMetricId))
    .map((metric) => ({ value: metric.id, label: metric.isActive ? metric.name : `${metric.name}（已停用）` }));
  const fixedAsset = snap.fixedAssets.find((row) => row.id === fixedAssetId);
  const fixedCategory = snap.fixedAssetCategories.find((row) => row.id === fixedAsset?.categoryId);
  const currencyCode = snap.assets.find((row) => row.id === fixedAsset?.baseCurrencyAssetId)?.code;
  const expenseCategories = categoryOptions(snap.categories, 'expense', { leafOnly: true, includeHidden: true });
  const preferredCategory = fixedCategory?.id === 'fixed-electronics-computer' ? 'computer_accessories'
    : fixedCategory?.id === 'fixed-electronics-phone' ? 'phone_accessories'
      : fixedCategory?.parentId === 'fixed-vehicle' ? 'car_accessories'
        : fixedCategory?.parentId === 'fixed-work' ? 'office_supplies'
          : fixedCategory?.parentId === 'fixed-appliance' || fixedCategory?.parentId === 'fixed-home' ? 'repair_parts'
            : fixedCategory?.parentId === 'fixed-electronics' ? 'digital_goods' : 'other_shopping';
  const suggestedExpenseCategory = expenseCategories.find((row) => row.value === preferredCategory)?.value
    ?? expenseCategories.find((row) => row.value === 'other_shopping')?.value
    ?? '';
  const usesAccounts = true;
  const expenseOptions = (values: Record<string, string>) => buildCashflowTransactionOptions(
    snap,
    'expense',
    values.cashflowTransactionId,
  );
  return {
    title: '耗材 / 易损件',
    modalWidth: 760,
    moreInitiallyOpen: false,
    onFieldChange: (values, key, manual) => {
      let next = values;
      if (key === 'purchaseMerchant') {
        next = { ...next, cashflowMerchant: next.purchaseMerchant ?? '', cashflowPayeeId: '' };
      }
      if (key === 'cashflowMode' && next.cashflowMode === 'create_transaction') {
        next = { ...next, cashflowMerchant: next.purchaseMerchant ?? '', cashflowPayeeId: '' };
      }
      if (key === 'cashflowMode' && values.cashflowMode === 'create_transaction'
        && !values.cashflowCategory && !manual.has('cashflowCategory')) {
        next = { ...next, cashflowCategory: suggestedExpenseCategory };
      }
      if (key === 'cashflowTransactionId' && next.cashflowMode === 'linked_transaction') {
        const selected = snap.transactions.find((row) => row.id === next.cashflowTransactionId);
        if (selected) {
          const available = availableCashflowAmount(snap, selected);
          if (!manual.has('purchaseDate')) next = { ...next, purchaseDate: selected.date };
          if (!manual.has('purchaseMerchant') && selected.merchant) next = { ...next, purchaseMerchant: selected.merchant };
          if (!manual.has('name') && !(next.name ?? '').trim() && (selected.description || selected.merchant)) {
            next = { ...next, name: selected.description || selected.merchant || '' };
          }
          if (!manual.has('amountBase') && (!fixedAsset?.baseCurrencyAssetId || selected.assetId === fixedAsset.baseCurrencyAssetId)) {
            next = { ...next, amountBase: available };
          }
        }
      }
      if (['amountBase', 'cashflowMode', 'cashflowTransactionId'].includes(key)
        && next.cashflowMode === 'linked_transaction' && !manual.has('cashflowSourceAmount')) {
        const selected = snap.transactions.find((row) => row.id === next.cashflowTransactionId);
        const available = selected ? availableCashflowAmount(snap, selected) : '';
        const parsedAmount = parseAmountInput(next.amountBase, { allowZero: true });
        const amountNet = parsedAmount.ok && D(parsedAmount.netAmount).gt(0) ? parsedAmount.netAmount : '';
        next = {
          ...next,
          cashflowSourceAmount: !selected || selected.assetId === fixedAsset?.baseCurrencyAssetId
            ? (amountNet || available)
            : '',
        };
      }
      if (key === 'status' && next.status === 'active') next = { ...next, replacedDate: '' };
      return next;
    },
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true, placeholder: '空调滤芯 / 墨盒 / 轮胎' },
      { key: 'amountBase', label: '购买金额', type: 'number', half: true, required: true,
        placeholder: '0.00，支持如 200-10-4',
        hint: (v) => amountExpressionHint(v.amountBase, { fallback: currencyCode ? `按所属物品的记账币种 ${currencyCode} 填写。` : '按所属物品的记账币种填写。' }) },
      { key: 'purchaseDate', label: '购买日期', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'installedDate', label: '安装日期', type: 'date', half: true, hint: '先买来备用可留空；安装后再填写日期和寿命指标。' },
      { key: 'purchaseMerchant', label: '购买商户', type: 'payee', payees: snap.payees, categories: snap.categories,
        payeeBinding: { nameKey: 'purchaseMerchant', categoryKey: 'cashflowCategory', type: 'expense', textOnly: true },
        hint: '填写一次即可；同时创建流水时也用作流水商户。关联已有流水不会修改原流水。' },
      { key: 'cashflowMode', label: '资金处理', type: 'select', defaultValue: 'record_only', options: CASHFLOW_MODE_OPTIONS, hint: (v) => cashflowModeHint(v.cashflowMode), required: true },
      { key: 'cashflowTransactionId', label: '已有支出流水', type: 'select', options: expenseOptions, allowEmpty: true, visibleWhen: (values) => values.cashflowMode === 'linked_transaction', required: true },
      { key: 'cashflowSourceAmount', label: '从该支出分配的金额', type: 'number', visibleWhen: (values) => values.cashflowMode === 'linked_transaction', required: true,
        placeholder: '填写归属本耗材的流水金额',
        hint: LINKED_SOURCE_AMOUNT_HINT },
      { key: 'cashflowCategory', label: '支出二级分类', type: 'category', options: expenseCategories, defaultValue: suggestedExpenseCategory, allowEmpty: true, ...categoryPickerPreference(snap), visibleWhen: (values) => values.cashflowMode === 'create_transaction', required: true },
      { key: 'cashflowAccountId', label: '付款账户', type: 'select', options: directionAccountOpts(snap, 'expense'), allowEmpty: !usesAccounts, visibleWhen: (values) => values.cashflowMode === 'create_transaction', required: usesAccounts },
      { key: 'cashflowPayeeId', label: '流水交易对象', type: 'text', hidden: true },
      { key: 'cashflowMerchant', label: '流水商户', type: 'text', hidden: true },
      { key: 'status', label: '当前状态', type: 'select', half: true, options: (values) => [
        { value: 'active', label: values.installedDate ? '使用中' : '待安装／持有中' },
        { value: 'replaced', label: '已更换' }, { value: 'discarded', label: '已丢弃' },
      ] },
      { key: 'replacedDate', label: '更换／丢弃日期', type: 'date', half: true, visibleWhen: (values) => values.status === 'replaced' || values.status === 'discarded', required: true },
      { key: 'category', label: '耗材类别', type: 'text', half: true, section: 'more', hint: '用于物品资料；流水分类在“同时创建流水”时单独选择。' },
      { key: 'usageMetricId', label: '寿命计算指标', type: 'select', half: true, options: metricOptions, allowEmpty: true, section: 'more', visibleWhen: (values) => (!!values.installedDate || !!values.usageMetricId) && metricOptions.length > 0 },
      { key: 'installedAtUsage', label: '安装时读数', type: 'number', half: true, section: 'more', visibleWhen: (values) => !!values.usageMetricId, required: true },
      { key: 'targetLife', label: '目标寿命', type: 'number', half: true, section: 'more', visibleWhen: (values) => !!values.usageMetricId, required: true },
      { key: 'reminderAtRemaining', label: '剩余多少时提醒', type: 'number', half: true, section: 'more', visibleWhen: (values) => !!values.usageMetricId && !!values.targetLife },
      { key: 'cashflowDescription', label: '支出描述', type: 'text', section: 'more', visibleWhen: (values) => values.cashflowMode === 'create_transaction', placeholder: '默认使用“购买耗材 + 名称”' },
      { key: 'note', label: '备注', type: 'textarea', section: 'more' },
    ],
    toValues: (item) => {
      const link = snap.fixedCashflowLinks.find((row) => !row.isDeleted && row.sourceType === 'consumable' && row.sourceId === item.id);
      const transaction = link ? snap.transactions.find((row) => row.id === link.transactionId) : undefined;
      const purchaseMerchant = item.purchaseMerchant || transaction?.merchant || '';
      const createdCashflow = item.cashflowMode === 'create_transaction';
      return {
        name: item.name,
        category: item.category ?? '',
        purchaseMerchant,
        amountBase: item.amountExpression || item.amountBase,
        cashflowMode: link ? 'linked_transaction' : 'record_only',
        cashflowTransactionId: link?.transactionId ?? '',
        cashflowSourceAmount: link?.sourceAmount ?? item.amountBase,
        cashflowCategory: transaction?.category ?? '',
        cashflowAccountId: transaction?.accountId ?? '',
        cashflowPayeeId: createdCashflow && purchaseMerchant.trim() !== (transaction?.merchant ?? '').trim()
          ? '' : transaction?.payeeId ?? '',
        cashflowMerchant: createdCashflow ? purchaseMerchant : transaction?.merchant ?? '',
        cashflowDescription: transaction?.description ?? '',
        purchaseDate: item.purchaseDate,
        installedDate: item.installedDate ?? '',
        usageMetricId: item.usageMetricId ?? '',
        installedAtUsage: item.installedAtUsage ?? '',
        targetLife: item.targetLife ?? '',
        reminderAtRemaining: item.reminderAtRemaining ?? '',
        status: item.status,
        replacedDate: item.replacedDate ?? '',
        note: item.note ?? '',
      };
    },
    fromValues: (v, existing) => ({
      ...base(existing),
      fixedAssetId: existing?.fixedAssetId ?? fixedAssetId,
      name: v.name,
      category: S(v.category),
      purchaseMerchant: S(v.purchaseMerchant),
      amountBase: (() => { const parsed = parseAmountInput(v.amountBase, { allowZero: true }); return parsed.ok ? parsed.netAmount : D(v.amountBase || 0).toString(); })(),
      amountExpression: (() => { const parsed = parseAmountInput(v.amountBase, { allowZero: true }); return parsed.ok ? parsed.expression : undefined; })(),
      cashflowMode: (v.cashflowMode || 'record_only') as FixedAssetCashflowMode,
      cashflowTransactionId: S(v.cashflowTransactionId),
      cashflowSourceAmount: S(v.cashflowSourceAmount),
      cashflowCategory: S(v.cashflowCategory),
      cashflowAccountId: S(v.cashflowAccountId),
      cashflowPayeeId: S(v.cashflowPayeeId),
      cashflowMerchant: S(v.cashflowMerchant),
      cashflowDescription: S(v.cashflowDescription),
      purchaseDate: v.purchaseDate,
      installedDate: S(v.installedDate),
      usageMetricId: S(v.usageMetricId),
      installedAtUsage: v.usageMetricId ? S(v.installedAtUsage) : undefined,
      targetLife: v.usageMetricId ? S(v.targetLife) : undefined,
      reminderAtRemaining: v.usageMetricId && v.targetLife ? S(v.reminderAtRemaining) : undefined,
      status: v.status as FixedAssetConsumable['status'],
      replacedDate: v.status === 'active' ? undefined : S(v.replacedDate),
      note: S(v.note),
    }) as FixedAssetConsumableFormValue,
    validate: (v) => {
      const parsedAmount = parseAmountInput(v.amountBase, { allowZero: true });
      if (!parsedAmount.ok) return { amountBase: parsedAmount.error } as Record<string, string>;
      if (D(parsedAmount.netAmount).lt(0)) return { amountBase: '成本不能为负数' } as Record<string, string>;
      if (v.installedDate && v.purchaseDate && v.installedDate < v.purchaseDate) return { installedDate: '安装日期不能早于购买日期' } as Record<string, string>;
      if (v.status !== 'active' && !v.replacedDate) return { replacedDate: '请填写更换或丢弃日期' } as Record<string, string>;
      if (v.status !== 'active' && v.replacedDate && v.purchaseDate && v.replacedDate < v.purchaseDate) return { replacedDate: '更换或丢弃日期不能早于购买日期' } as Record<string, string>;
      if (v.status !== 'active' && v.replacedDate && v.installedDate && v.replacedDate < v.installedDate) return { replacedDate: '更换或丢弃日期不能早于安装日期' } as Record<string, string>;
      if (v.usageMetricId && !v.installedAtUsage) return { installedAtUsage: '请填写安装时读数' } as Record<string, string>;
      if (v.usageMetricId && (!v.targetLife || D(v.targetLife).lte(0))) return { targetLife: '目标寿命必须大于 0' } as Record<string, string>;
      if (v.usageMetricId && v.reminderAtRemaining && D(v.reminderAtRemaining).lt(0)) return { reminderAtRemaining: '提醒阈值不能为负数' } as Record<string, string>;
      if (v.cashflowMode !== 'record_only' && !D(parsedAmount.netAmount).gt(0)) return { amountBase: '关联资金时成本必须大于 0' } as Record<string, string>;
      if (v.cashflowMode === 'linked_transaction' && !v.cashflowTransactionId) return { cashflowTransactionId: '请选择已有支出流水' } as Record<string, string>;
      if (v.cashflowMode === 'linked_transaction' && !D(v.cashflowSourceAmount || 0).gt(0)) return { cashflowSourceAmount: '分配金额必须大于 0' } as Record<string, string>;
      if (v.cashflowMode === 'create_transaction' && !v.cashflowCategory) return { cashflowCategory: '请选择支出二级分类' } as Record<string, string>;
      if (v.cashflowMode === 'create_transaction' && usesAccounts && !v.cashflowAccountId) return { cashflowAccountId: '请选择付款账户' } as Record<string, string>;
      return undefined;
    },
  };
}

export function fixedGoalForm(fixedAssetId: string, metrics: FixedAssetUsageMetric[], defaultCost: string, asOf = currentDate()): EntityFormSpec<FixedAssetGoal> {
  const metricOptions = [{ value: '__day__', label: '按天' }, ...metrics.filter((metric) => metric.fixedAssetId === fixedAssetId && metric.isActive).map((metric) => ({ value: metric.id, label: `${metric.name} · ${metric.unit}` }))];
  return {
    title: '使用成本目标',
    fields: [
      { key: 'name', label: '目标名称', type: 'text', half: true, required: true, defaultValue: '使用成本目标' },
      { key: 'metricId', label: '计算口径', type: 'select', half: true, options: metricOptions, required: true },
      { key: 'mode', label: '设置方式', type: 'select', half: true, options: [{ value: 'unit_cost', label: '按目标单位成本' }, { value: 'usage', label: '按目标使用量' }], required: true },
      { key: 'costBasisAmount', label: '目标基数（创建时冻结）', type: 'number', half: true, defaultValue: defaultCost, required: true },
      { key: 'targetUnitCost', label: '目标单位成本', type: 'number', half: true },
      { key: 'targetUsage', label: '目标使用量', type: 'number', half: true },
      { key: 'startDate', label: '开始日期', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'status', label: '状态', type: 'select', half: true, options: [{ value: 'active', label: '进行中' }, { value: 'achieved', label: '已达成' }, { value: 'cancelled', label: '已取消' }] },
      { key: 'note', label: '备注', type: 'textarea' },
    ],
    toValues: (goal) => ({ name: goal.name, metricId: goal.metricId ?? '__day__', mode: goal.mode, costBasisAmount: goal.costBasisAmount, targetUnitCost: goal.targetUnitCost ?? '', targetUsage: goal.targetUsage, startDate: goal.startDate, status: goal.status, note: goal.note ?? '' }),
    fromValues: (v, existing) => {
      const cost = D(v.costBasisAmount || 0);
      const selectedMetric = metrics.find((metric) => metric.id === v.metricId);
      const mode = v.mode as FixedAssetGoal['mode'];
      const unitCost = mode === 'unit_cost' ? D(v.targetUnitCost || 0) : cost.div(D(v.targetUsage || 1));
      const targetUsage = mode === 'unit_cost' ? cost.div(D(v.targetUnitCost || 1)).ceil() : D(v.targetUsage || 0);
      return {
        ...base(existing), fixedAssetId: existing?.fixedAssetId ?? fixedAssetId, name: v.name,
        metricId: v.metricId === '__day__' ? undefined : v.metricId,
        unit: v.metricId === '__day__' ? 'day' : selectedMetric?.unit ?? 'custom', customUnit: selectedMetric?.customUnit,
        mode, costBasisAmount: cost.toString(), targetUnitCost: unitCost.toString(), targetUsage: targetUsage.toString(),
        startDate: v.startDate, status: v.status as FixedAssetGoal['status'], note: S(v.note),
      } as FixedAssetGoal;
    },
    validate: (v) => {
      if (D(v.costBasisAmount || 0).lte(0)) return { costBasisAmount: '目标成本基数必须大于 0' } as Record<string, string>;
      if (v.mode === 'unit_cost' && D(v.targetUnitCost || 0).lte(0)) return { targetUnitCost: '目标单位成本必须大于 0' } as Record<string, string>;
      if (v.mode === 'usage' && D(v.targetUsage || 0).lte(0)) return { targetUsage: '目标使用量必须大于 0' } as Record<string, string>;
      return undefined;
    },
  };
}

