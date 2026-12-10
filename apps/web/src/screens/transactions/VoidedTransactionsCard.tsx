import type { Asset, Category, Payee, Transaction } from '@zichan/core';
import { categoryLabel, transactionSummaryTitle, TYPE_LABEL } from '../../transactionMeta.js';
import { tag as tagStyle } from '../../ui/styles.js';

export interface VoidedTransactionsCardProps {
  transactions: Transaction[];
  assets: Asset[];
  categories: Category[];
  payees: Payee[];
  buttonCls: string;
  onRestore: (transaction: Transaction) => void;
}

export function VoidedTransactionsCard({
  transactions,
  assets,
  categories,
  payees,
  buttonCls,
  onRestore,
}: VoidedTransactionsCardProps) {
  const sorted = [...transactions].sort(
    (a, b) => b.date.localeCompare(a.date) || (b.time ?? '').localeCompare(a.time ?? ''),
  );
  return (
    <div className="zc-tx-voided">
      <div className="zc-tx-voided-head">已作废流水</div>
      {sorted.map((row) => (
        <div key={row.id} className="zc-voided-row zc-tx-voided-row">
          <span className="zc-tx-voided-time">{row.date}{row.time ? ` ${row.time}` : ''}</span>
          <span className="zc-tx-voided-tag" style={tagStyle}>{TYPE_LABEL[row.type]}</span>
          <span className="zc-tx-voided-title">
            {transactionSummaryTitle(row, payees, categoryLabel(row.category, categories))}
          </span>
          <b className="zc-tx-voided-amount">
            {row.amount} {assets.find((asset) => asset.id === row.assetId)?.code ?? row.assetId}
          </b>
          <button onClick={() => onRestore(row)} className={`${buttonCls} zc-tx-voided-restore`}>恢复</button>
        </div>
      ))}
      {sorted.length === 0 && <div className="zc-tx-voided-empty">当前时间范围没有已作废流水。</div>}
    </div>
  );
}
