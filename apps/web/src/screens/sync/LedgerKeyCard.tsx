export interface LedgerKeyCardProps {
  unlocked: boolean;
  initialized: boolean;
  generation?: number;
  keyringId?: string;
  ledgerId?: string;
  busy: boolean;
  error: string;
  showFetchRemote: boolean;
  canFetchRemote: boolean;
  ledgerPassword: string;
  ledgerPasswordConfirm: string;
  newLedgerPassword: string;
  newLedgerPasswordConfirm: string;
  onLedgerPasswordChange: (value: string) => void;
  onLedgerPasswordConfirmChange: (value: string) => void;
  onNewLedgerPasswordChange: (value: string) => void;
  onNewLedgerPasswordConfirmChange: (value: string) => void;
  onCreateOrUnlock: () => void;
  onFetchRemote: () => void;
  onChangePassword: () => void;
  onRotateDataKey: () => void;
  onLock: () => void;
}

export function LedgerKeyCard(props: LedgerKeyCardProps) {
  return (
    <div className="zc-card">
      <div className="zc-responsive-header zc-sync-head zc-sync-head--mb">
        <div>
          <div className="zc-sync-title">账本密码</div>
          <div className="zc-sync-desc">
            这里要填的就是创建账本时设置的“账本密码”，它用于解锁账本数据密钥。服务器账号密码是另一个，填在“客户端同步与服务器连接”里。密钥正文只保留在当前会话内存中。
          </div>
        </div>
        <span className={`zc-sync-status-badge${props.unlocked ? ' is-positive' : ''}`}>
          {props.unlocked ? `已解锁 · 第 ${props.generation} 代` : props.initialized ? '已初始化 · 已锁定' : '未初始化'}
        </span>
      </div>
      {!props.unlocked ? (
        <div className="zc-sync-form-row">
          <div className="zc-sync-field-grow"><label className="zc-label">账本密码</label><input aria-label="账本密码" className="zc-input" type="password" autoComplete="off" value={props.ledgerPassword} onChange={(event) => props.onLedgerPasswordChange(event.target.value)} /></div>
          {!props.initialized && <div className="zc-sync-field-grow"><label className="zc-label">确认账本密码</label><input aria-label="确认账本密码" className="zc-input" type="password" autoComplete="off" value={props.ledgerPasswordConfirm} onChange={(event) => props.onLedgerPasswordConfirmChange(event.target.value)} /></div>}
          <button type="button" onClick={props.onCreateOrUnlock} disabled={props.busy || props.ledgerPassword.length < 8 || (!props.initialized && props.ledgerPassword !== props.ledgerPasswordConfirm)} className="zc-btn zc-btn--primary">{props.busy ? '处理中…' : props.initialized ? '解锁' : '创建密钥包'}</button>
          {props.showFetchRemote && (
            <button type="button" onClick={props.onFetchRemote} disabled={props.busy || !props.canFetchRemote} className="zc-btn">从当前服务器获取</button>
          )}
        </div>
      ) : (
        <div className="zc-sync-form-row">
          <div className="zc-sync-field-grow--sm"><label className="zc-label">新的账本密码</label><input aria-label="新的账本密码" className="zc-input" type="password" autoComplete="new-password" value={props.newLedgerPassword} onChange={(event) => props.onNewLedgerPasswordChange(event.target.value)} /></div>
          <div className="zc-sync-field-grow--sm"><label className="zc-label">确认新的账本密码</label><input aria-label="确认新的账本密码" className="zc-input" type="password" autoComplete="new-password" value={props.newLedgerPasswordConfirm} onChange={(event) => props.onNewLedgerPasswordConfirmChange(event.target.value)} /></div>
          <button type="button" onClick={props.onChangePassword} disabled={props.busy || props.newLedgerPassword.length < 8 || props.newLedgerPassword !== props.newLedgerPasswordConfirm} className="zc-btn">修改账本密码</button>
          <button type="button" onClick={props.onRotateDataKey} disabled={props.busy || props.newLedgerPassword.length < 8} className="zc-btn">轮换数据密钥</button>
          <button type="button" onClick={props.onLock} disabled={props.busy} className="zc-btn">锁定</button>
        </div>
      )}
      {props.error && <div className="zc-sync-error">{props.error}</div>}
      {props.unlocked && props.keyringId && <div className="zc-sync-meta zc-sync-meta--spaced">密钥包 {props.keyringId} · 账本 {props.ledgerId}</div>}
    </div>
  );
}
