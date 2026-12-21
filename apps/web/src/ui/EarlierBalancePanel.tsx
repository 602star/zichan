import { useId, useState } from 'react';
import { D, normalizeOccurrence, type Account, type Setting } from '@zichan/core';
import {
  applyEarlierBalance,
  applyResetOpeningBalance,
  previewEarlierBalance,
  previewResetOpeningBalance,
  type EarlierBalanceInput,
  type SqlLedgerStore,
} from '@zichan/db';
import { DialogShell } from './DialogShell.js';
import { LocalDateTimeInput } from './DateTimeInput.js';

type AdjustMode = 'earlier' | 'reset';

export function EarlierBalancePanel({ store, account, setting, onSaved, onClose }: {
  store: SqlLedgerStore; account: Account; setting?: Setting; onSaved: () => void; onClose: () => void;
}) {
  const title = useId();
  const [mode, setMode] = useState<AdjustMode>('earlier');
  const [at, setAt] = useState('');
  const [amount, setAmount] = useState('');
  const [earlierPreview, setEarlierPreview] = useState<Awaited<ReturnType<typeof previewEarlierBalance>> | null>(null);
  const [resetPreview, setResetPreview] = useState<Awaited<ReturnType<typeof previewResetOpeningBalance>> | null>(null);
  const [input, setInput] = useState<EarlierBalanceInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const clearPreview = () => {
    setEarlierPreview(null);
    setResetPreview(null);
    setError('');
  };

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const switchMode = (nextMode: AdjustMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    clearPreview();
  };

  return <DialogShell
    labelledBy={title}
    onDismiss={onClose}
    dismissDisabled={busy}
    panelStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', width: 'min(540px, calc(100vw - 24px))', maxHeight: '90dvh', overflow: 'auto', padding: 24 }}
    header={<> <h2 id={title}>{mode === 'earlier' ? '从更早日期核算' : '直接重设余额起点'}</h2> </>}
    footer={<div className="zc-modal-footer zc-modal-footer--end"><div className="zc-modal-footer-actions">
      <button type="button" className="zc-btn" disabled={busy} onClick={onClose}>关闭</button>
      <button type="button" className="zc-btn" disabled={busy || !at || amount.trim() === ''} onClick={() => void run(async () => {
        const occurrence = normalizeOccurrence({ date: at.slice(0, 10), time: at.slice(11), timezone: setting?.timezone });
        const next = { accountId: account.id, openingBalance: amount, balanceStartAt: occurrence.occurredAtUtc!, balanceStartDate: occurrence.date };
        setInput(next);
        if (mode === 'earlier') {
          setResetPreview(null);
          setEarlierPreview(await previewEarlierBalance(store, next));
        } else {
          setEarlierPreview(null);
          setResetPreview(await previewResetOpeningBalance(store, next));
        }
      })}>{mode === 'earlier' ? '预览核对差额' : '预览重设效果'}</button>
      {mode === 'earlier' && earlierPreview && input && (
        <button type="button" className="zc-btn zc-btn--primary" disabled={busy || !D(earlierPreview.difference).isZero()} onClick={() => void run(async () => {
          await applyEarlierBalance(store, input, earlierPreview.signature);
          onSaved();
        })}>确认前移余额起点</button>
      )}
      {mode === 'reset' && resetPreview && input && (
        <button type="button" className="zc-btn zc-btn--primary" disabled={busy} onClick={() => void run(async () => {
          await applyResetOpeningBalance(store, input, resetPreview.signature);
          onSaved();
        })}>确认重设余额起点</button>
      )}
    </div></div>}
  >
    <p>{account.name} · 现有余额起点 {account.balanceStartDate}，余额 {account.openingBalance}。</p>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }} role="group" aria-label="余额起点调整方式">
      <button type="button" className={`zc-btn zc-btn--sm${mode === 'earlier' ? ' zc-btn--primary' : ''}`} aria-pressed={mode === 'earlier'} disabled={busy} onClick={() => switchMode('earlier')}>核对一致前移</button>
      <button type="button" className={`zc-btn zc-btn--sm${mode === 'reset' ? ' zc-btn--primary' : ''}`} aria-pressed={mode === 'reset'} disabled={busy} onClick={() => switchMode('reset')}>直接重设起点</button>
    </div>
    {mode === 'earlier' ? (
      <p className="zc-meta">先补齐两个起点之间的收支、转账和账户归属，再填写可靠的更早余额。核对一致后才能前移；原余额会保留为核对参照，不会重复累加。</p>
    ) : (
      <p className="zc-meta">仅在原余额起点日期或金额本身填写有误时使用。确认后会直接覆盖原起点，按新起点重新累计账户余额；已有对账记录的账户需先撤销对账。</p>
    )}
    <LocalDateTimeInput
      label={mode === 'earlier' ? '更早的余额截至时间' : '新的余额截至时间'}
      dateLabel={mode === 'earlier' ? '更早的余额日期' : '新的余额日期'}
      timeLabel={mode === 'earlier' ? '更早的余额时间' : '新的余额时间'}
      value={at}
      disabled={busy}
      onChange={(next) => { setAt(next); clearPreview(); }}
    />
    <label className="zc-field">{mode === 'earlier' ? '当时实际余额' : '新起点实际余额'}<input className="zc-input" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); clearPreview(); }} /></label>
    {mode === 'earlier' && earlierPreview && (
      <div role="status">
        <p>按已录入记录推算原起点余额：{earlierPreview.reconstructed}</p>
        <p>与原已知余额的差额：{earlierPreview.difference}</p>
        {!D(earlierPreview.difference).isZero() && (
          <p>请先补齐漏记、核实账户归属或更早余额，再重新预览；若原余额起点本身填写有误，可切换上方「直接重设起点」。</p>
        )}
      </div>
    )}
    {mode === 'reset' && resetPreview && (
      <div role="status">
        <p>当前账面余额：{resetPreview.currentBalance}</p>
        <p>重设后预计余额：{resetPreview.projectedBalance}（变动 {D(resetPreview.balanceDelta).gt(0) ? `+${resetPreview.balanceDelta}` : resetPreview.balanceDelta}）</p>
        <p className="zc-meta">确认后将以 {input?.balanceStartDate} 余额 {resetPreview.next.openingBalance} 作为新起点，并清除旧的核对参照。</p>
      </div>
    )}
    {error && <p role="alert">{error}</p>}
  </DialogShell>;
}
