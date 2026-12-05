import {
  buildSyncBaseUrl as buildBaseUrl,
  isDeviceLocalSyncUrl,
  syncAddressPresetUrl,
  type SyncAddressPreset,
  type SyncConnection,
} from '../../sync-config.js';

export type WizardMode = SyncAddressPreset;

export const WIZARD_MODES: { mode: WizardMode; label: string; hint: string }[] = [
  { mode: 'current', label: '当前网站', hint: '使用当前 Web 所在地址及部署路径' },
  { mode: 'local', label: '本机服务器', hint: '桌面端或当前电脑运行 8787 服务' },
  { mode: 'lan', label: '局域网电脑', hint: '家里常开电脑、NAS 或固定内网 IP' },
  { mode: 'public', label: '公网域名', hint: 'HTTPS 域名，可带安全路径' },
];

export function wizardPatch(mode: WizardMode, host: string, path: string): Partial<SyncConnection> {
  const baseUrl = syncAddressPresetUrl(mode, { host, path });
  const local = isDeviceLocalSyncUrl(baseUrl);
  const alias = mode === 'current'
    ? '当前网站'
    : mode === 'local'
      ? '本机服务器'
      : mode === 'lan'
        ? '家里电脑'
        : '公网服务器';
  return {
    alias,
    baseUrl,
    activeUrl: baseUrl,
    sharedUrls: local ? [] : [baseUrl],
    deviceUrls: local ? [baseUrl] : [],
    alternateUrls: [],
    enabled: true,
    status: 'unchecked',
    lastError: undefined,
  };
}

export interface SyncWizardPanelProps {
  selected: SyncConnection;
  wizardMode: WizardMode;
  wizardHost: string;
  wizardBasePath: string;
  testingId: string | null;
  busy: boolean;
  selectedRemoteLedgerId?: string;
  joinTarget: { profileId: string; ledgerId: string } | null;
  joinConfirmation: string;
  joinLedgerPassword: string;
  onChooseWizardMode: (mode: WizardMode) => void;
  onWizardHostChange: (value: string) => void;
  onWizardBasePathChange: (value: string) => void;
  onApplyWizard: () => void;
  onApplyWizardAndTest: () => void;
  onStartJoin: (profileId: string, ledgerId: string) => void;
  onCancelJoin: () => void;
  onJoinConfirmationChange: (value: string) => void;
  onJoinLedgerPasswordChange: (value: string) => void;
  onConfirmJoin: (profile: SyncConnection, ledgerId: string) => void;
}

export function SyncWizardPanel(props: SyncWizardPanelProps) {
  const {
    selected,
    wizardMode,
    wizardHost,
    wizardBasePath,
    testingId,
    busy,
    selectedRemoteLedgerId,
    joinTarget,
    joinConfirmation,
    joinLedgerPassword,
  } = props;

  return (
    <div className="zc-sync-panel">
      <div className="zc-responsive-header zc-sync-head zc-sync-head--mb-md">
        <div>
          <div className="zc-sync-subtitle">首次配置向导</div>
          <div className="zc-sync-desc zc-sync-desc--tight">选择服务器位置，先把地址和端口套到当前服务器，再填写账号密码。</div>
        </div>
        <div className="zc-sync-actions-end">
          {WIZARD_MODES.map((item) => (
            <button key={item.mode} onClick={() => props.onChooseWizardMode(item.mode)} className={`zc-sync-wizard-tab${wizardMode === item.mode ? ' is-active' : ''}`} title={item.hint}>{item.label}</button>
          ))}
        </div>
      </div>
      {(wizardMode === 'lan' || wizardMode === 'public') && (
        <div className={`zc-sync-wizard-grid ${wizardMode === 'public' ? 'is-public' : 'is-single'}`}>
          <div>
            <label className="zc-label" htmlFor="zc-sync-wizard-host">{wizardMode === 'public' ? '公网域名' : '局域网 IP / 主机名'}</label>
            <input id="zc-sync-wizard-host" className="zc-input" value={wizardHost} onChange={(e) => props.onWizardHostChange(e.target.value)} placeholder={wizardMode === 'public' ? 'ledger.example.com' : '192.168.1.100'} />
          </div>
          {wizardMode === 'public' && (
            <div>
              <label className="zc-label" htmlFor="zc-sync-wizard-path">安全路径</label>
              <input id="zc-sync-wizard-path" className="zc-input" value={wizardBasePath} onChange={(e) => props.onWizardBasePathChange(e.target.value)} placeholder="/zichan" />
            </div>
          )}
        </div>
      )}
      <div className="zc-sync-inline-row">
        <button onClick={props.onApplyWizard} className="zc-btn">套用到当前服务器</button>
        <button onClick={props.onApplyWizardAndTest} disabled={testingId === selected.id} className="zc-btn">{testingId === selected.id ? '测试中…' : '套用并测试连通性'}</button>
        <span className="zc-sync-wizard-preview">
          {buildBaseUrl({ ...selected, ...wizardPatch(wizardMode, wizardHost, wizardBasePath) })}
        </span>
      </div>
      {selectedRemoteLedgerId && (
        <div className="zc-sync-remote-alert">
          <div className="zc-sync-remote-title">此账号已绑定另一个账本</div>
          <div className="zc-sync-meta">
            远端账本 {selectedRemoteLedgerId}。系统会先只读验证远端密码、提交和账本一致性，再保存本机保护备份并原子替换；任何一步失败都会保留本机账本。
          </div>
          {joinTarget?.profileId !== selected.id ? (
            <button type="button" disabled={busy} onClick={() => props.onStartJoin(selected.id, selectedRemoteLedgerId)} className="zc-btn zc-btn--danger zc-sync-remote-cta">加入远端账本</button>
          ) : (
            <div className="zc-sync-form-row zc-sync-form-row--tight zc-sync-form-row--mt">
              <div className="zc-sync-field-fixed">
                <label className="zc-label">输入“替换本机”确认</label>
                <input aria-label="确认替换本机账本" className="zc-input" value={joinConfirmation} onChange={(event) => props.onJoinConfirmationChange(event.target.value)} autoComplete="off" />
              </div>
              <div className="zc-sync-field-fixed">
                <label className="zc-label">远端账本密码</label>
                <input aria-label="远端账本密码" className="zc-input" type="password" value={joinLedgerPassword} onChange={(event) => props.onJoinLedgerPasswordChange(event.target.value)} autoComplete="off" />
              </div>
              <button type="button" disabled={busy || joinConfirmation !== '替换本机' || joinLedgerPassword.length < 8} onClick={() => props.onConfirmJoin(selected, selectedRemoteLedgerId)} className="zc-btn zc-btn--danger">验证、备份并加入</button>
              <button type="button" disabled={busy} onClick={props.onCancelJoin} className="zc-btn">取消</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
