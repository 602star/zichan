/** Escape spreadsheet formula injection and CSV punctuation; keep pure numbers numeric in Excel. */
export function escapeCsvCell(raw: string | number | null | undefined): string {
  const value = raw === null || raw === undefined ? '' : String(raw);
  const trimmed = value.trim();
  const isPureNumber = /^-?\d+(\.\d+)?$/.test(trimmed);
  const safe = !isPureNumber && /^[\s]*[=+@-]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildCsv(headers: readonly string[], rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  return `\uFEFF${[headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')}`;
}

export interface TransactionCsvRow {
  date: string;
  time?: string;
  typeLabel: string;
  categoryLabel: string;
  amount: string;
  assetCode: string;
  accountName?: string;
  payeeName?: string;
  description?: string;
  statusLabel?: string;
  tags?: string;
  location?: string;
  note?: string;
}

export function transactionsToCsv(rows: readonly TransactionCsvRow[]): string {
  return buildCsv(
    ['日期', '时间', '类型', '分类', '金额', '币种', '账户', '交易对象', '摘要', '状态', '标签', '地点', '备注'],
    rows.map((row) => [
      row.date,
      row.time ?? '',
      row.typeLabel,
      row.categoryLabel,
      row.amount,
      row.assetCode,
      row.accountName ?? '',
      row.payeeName ?? '',
      row.description ?? '',
      row.statusLabel ?? '',
      row.tags ?? '',
      row.location ?? '',
      row.note ?? '',
    ]),
  );
}

export interface BillCsvRow {
  name: string;
  typeLabel: string;
  categoryLabel: string;
  amount: string;
  nextDate: string;
  statusLabel: string;
}

export function billsToCsv(rows: readonly BillCsvRow[]): string {
  return buildCsv(
    ['名称', '类型', '分类', '金额', '下次日期', '状态'],
    rows.map((row) => [row.name, row.typeLabel, row.categoryLabel, row.amount, row.nextDate, row.statusLabel]),
  );
}

export interface GameRecordCsvRow {
  date: string;
  seasonName: string;
  accountName: string;
  typeLabel: string;
  item: string;
  nativeAmount: string;
  reportAmount: string;
  reportCurrencyCode: string;
  note?: string;
}

export function gameRecordsToCsv(rows: readonly GameRecordCsvRow[]): string {
  return buildCsv(
    ['日期', '赛季', '游戏账号', '类型', '项目', '原币收支', '折算收支', '本位币', '备注'],
    rows.map((row) => [
      row.date,
      row.seasonName,
      row.accountName,
      row.typeLabel,
      row.item,
      row.nativeAmount,
      row.reportAmount,
      row.reportCurrencyCode,
      row.note ?? '',
    ]),
  );
}

export interface ConversionCsvRow {
  date: string;
  time?: string;
  typeLabel: string;
  path: string;
  title: string;
  result: string;
  deltaLabel: string;
  delta: string;
  stepCount: number;
  note?: string;
}

export function conversionsToCsv(rows: readonly ConversionCsvRow[]): string {
  return buildCsv(
    ['日期', '时间', '类型', '路径', '标题', '结果', '指标', '变动/盈亏', '步骤数', '备注'],
    rows.map((row) => [
      row.date,
      row.time ?? '',
      row.typeLabel,
      row.path,
      row.title,
      row.result,
      row.deltaLabel,
      row.delta,
      row.stepCount,
      row.note ?? '',
    ]),
  );
}
