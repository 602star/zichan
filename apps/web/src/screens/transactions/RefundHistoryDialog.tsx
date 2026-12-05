import { useId, useState } from 'react';
import { D, type Category, type Transaction } from '@zichan/core';
import type { RefundRowSummary } from '@zichan/db';
import { categoryLabel } from '../../transactionMeta.js';
import { DialogShell } from '../../ui/DialogShell.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { buttonCls, primaryCls } from './shared.js';

export function RefundHistoryDialog(props: {
  original: Transaction;
  refunds: RefundRowSummary[];
  remaining: string;
  assetCode: (assetId: string) => string;
  categories: Category[];
  onEditRefund: (refundId: string) => Promise<void>;
  onVoidRefund: (refundId: string) => Promise<void>;
  onNewRefund: (original: Transaction) => void;
  onClose: () => void;
}) {
  const { original, refunds, remaining, assetCode, categories, onEditRefund, onVoidRefund, onNewRefund, onClose } = props;
  const titleId = useId();
  const [pendingVoid, setPendingVoid] = useState<RefundRowSummary | null>(null);
  const refunded = refunds.reduce((total, refund) => total.plus(refund.appliedAmount), D(0)).toString();
  const originalCode = assetCode(original.assetId);
  const title = original.description ?? original.merchant ?? categoryLabel(original.category, categories);
  const canRefundAgain = D(remaining).gt(0);

  return (
    <DialogShell
      labelledBy={titleId}
      onDismiss={onClose}
      backdropStyle={{ background: 'var(--scrim)' }}
      panelClassName="zc-entity-modal zc-refund-history"
      panelStyle={{ width: 'min(560px, 100%)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 18, boxShadow: 'var(--shadow-lg)', maxHeight: '86vh', overflow: 'auto' }}

      header={<> <div className="zc-tx-refund-head">
        <div className="zc-tx-refund-head-copy">
          <div id={titleId} className="zc-tx-refund-title">退款记录</div>
          <div className="zc-tx-refund-sub">
            {original.date} · {title} · 原支出 {original.amount} {originalCode}
          </div>
        </div>
        <button type="button" data-dialog-initial-focus onClick={onClose} className={buttonCls}>关闭</button>
      </div> </>}
    >


      <div className="zc-tx-refund-stats">
        <span>已退 <strong className="zc-tx-refund-positive">{refunded} {originalCode}</strong></span>
        <span className="zc-tx-refund-muted">剩余可退 {remaining} {originalCode}</span>
      </div>

      <div className="zc-tx-refund-list">
        {refunds.map((refund) => {
          const refundCode = assetCode(refund.assetId);
          const crossCurrency = refund.assetId !== original.assetId;
          return (
            <div key={refund.id} className="zc-refund-row">
              <span style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-tertiary)' }}>{refund.date}</span>
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 'var(--fs-body)', fontWeight: 'var(--fw-medium)' }}>
                  到账 {refund.amount} {refundCode}
                </span>
                <span style={{ display: 'block', fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 2 }}>
                  {`冲减原支出 ${refund.appliedAmount} ${originalCode}${crossCurrency ? '（与到账币种不同）' : ''}`}
                </span>
              </span>
              <span style={{ display: 'flex', gap: 6, justifySelf: 'end' }}>
                <button type="button" onClick={() => void onEditRefund(refund.id)} className="zc-btn zc-btn--sm">编辑</button>
                <button type="button" onClick={() => setPendingVoid(refund)} className="zc-btn zc-btn--sm">作废</button>
              </span>
            </div>
          );
        })}
        {refunds.length === 0 && (
          <div style={{ padding: '16px 0', fontSize: 'var(--fs-body)', color: 'var(--text-tertiary)' }}>这笔支出还没有退款。</div>
        )}
      </div>

      {canRefundAgain && (
        <div style={{ marginTop: 16 }}>
          <button type="button" onClick={() => onNewRefund(original)} className={primaryCls}>再记一笔退款</button>
          <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)', marginTop: 6 }}>
            金额可改小，即部分退款；剩余可退 {remaining} {originalCode}。
          </div>
        </div>
      )}

      {pendingVoid && (
        <ConfirmDialog
          title="作废退款"
          confirmLabel="作废"
          tone="danger"
          onCancel={() => setPendingVoid(null)}
          onConfirm={async () => {
            await onVoidRefund(pendingVoid.id);
            setPendingVoid(null);
          }}
        >
          <p>作废后这笔退款不再冲减原支出，{pendingVoid.amount} {assetCode(pendingVoid.assetId)} 的到账也不再计入余额。记录会写入操作历史并可以恢复。确定继续？</p>
        </ConfirmDialog>
      )}
    </DialogShell>
  );
}

