import { accountSessionStorage } from './account-storage.js';
import { isTauriRuntime, tauriInvoke } from './tauri.js';
import {
  loadSessionCredentials,
  saveSessionCredentials,
  SESSION_CREDENTIALS_KEY,
  type ServerCredential,
} from './sync-config.js';

const CLIENT_ID = 'zichan-sync-v1';
const RECORD_PREFIX = 'sync-server:';
export const CREDENTIALS_CHANGED_EVENT = 'zichan:credentials-changed';
export const VAULT_STATE_CHANGED_EVENT = 'zichan:vault-state-changed';

export interface NativeSecurityStatus {
  platform: string;
  mobile: boolean;
  strongholdPath: string;
  strongholdExists: boolean;
}

export interface CredentialVaultState {
  kind: 'browser-session' | 'native-stronghold';
  unlocked: boolean;
  unlocking: boolean;
  initialized: boolean;
  platform: string;
  mobile: boolean;
  message: string;
}

let runtimeCredentials: Record<string, ServerCredential> = isTauriRuntime() ? {} : loadSessionCredentials();
let credentialEpoch = 0;
const credentialVersions = new Map<string, number>();

export function credentialRevision(profileId: string): string {
  return `${credentialEpoch}:${credentialVersions.get(profileId) ?? 0}`;
}
let snapshotPath = '';
let pendingUnlocks = 0;
let vaultState: CredentialVaultState = isTauriRuntime()
  ? { kind: 'native-stronghold', unlocked: false, unlocking: false, initialized: false, platform: 'native', mobile: false, message: '安全密码库尚未解锁' }
  : { kind: 'browser-session', unlocked: true, unlocking: false, initialized: true, platform: 'web', mobile: false, message: '账号密码不写入浏览器存储；同站登录使用安全会话 Cookie' };

function emit(name: string): void {
  globalThis.dispatchEvent?.(new CustomEvent(name));
}

function requiredInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const request = tauriInvoke<T>(command, args);
  if (!request) return Promise.reject(new Error('当前不是 Tauri 原生运行环境'));
  return request;
}

function recordKey(profileId: string): string {
  return `${RECORD_PREFIX}${profileId}`;
}

function decodeCredential(bytes: number[] | null): ServerCredential | null {
  if (!bytes?.length) return null;
  const parsed = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes))) as Partial<ServerCredential>;
  return {
    password: '',
    inviteCode: '',
    refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : undefined,
    sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined,
    sessionTransport: 'token',
  };
}

async function invalidateNativeVault(message: string): Promise<void> {
  if (snapshotPath) await requiredInvoke('plugin:stronghold|destroy', { snapshotPath }).catch(() => undefined);
  runtimeCredentials = {};
  credentialEpoch += 1;
  vaultState = { ...vaultState, unlocked: false, message };
  emit(VAULT_STATE_CHANGED_EVENT);
  emit(CREDENTIALS_CHANGED_EVENT);
}

export function credentialVaultState(): CredentialVaultState {
  return { ...vaultState };
}

export function runtimeCredentialMap(): Record<string, ServerCredential> {
  return Object.fromEntries(Object.entries(runtimeCredentials).map(([id, value]) => [id, { ...value }]));
}

/** The Web bootstrap imports this module before the account namespace is activated. */
export function restoreBrowserCredentialRuntimeState(): void {
  if (isTauriRuntime()) return;
  runtimeCredentials = loadSessionCredentials();
  credentialEpoch += 1;
}

export function runtimeCredential(profileId: string): ServerCredential | undefined {
  const value = runtimeCredentials[profileId];
  return value ? { ...value } : undefined;
}

export function setRuntimeCredential(profileId: string, value: ServerCredential, notify = true): void {
  if (JSON.stringify(runtimeCredentials[profileId]) !== JSON.stringify(value)) {
    credentialVersions.set(profileId, (credentialVersions.get(profileId) ?? 0) + 1);
  }
  runtimeCredentials = { ...runtimeCredentials, [profileId]: { ...value } };
  if (!isTauriRuntime()) saveSessionCredentials(runtimeCredentials);
  if (notify) emit(CREDENTIALS_CHANGED_EVENT);
}

export function removeRuntimeCredential(profileId: string): void {
  if (!(profileId in runtimeCredentials)) return;
  const next = { ...runtimeCredentials };
  delete next[profileId];
  runtimeCredentials = next;
  credentialVersions.set(profileId, (credentialVersions.get(profileId) ?? 0) + 1);
  if (!isTauriRuntime()) saveSessionCredentials(runtimeCredentials);
  emit(CREDENTIALS_CHANGED_EVENT);
}

export async function refreshCredentialVaultState(): Promise<CredentialVaultState> {
  if (!isTauriRuntime()) return credentialVaultState();
  const status = await requiredInvoke<NativeSecurityStatus>('native_security_status');
  snapshotPath = status.strongholdPath;
  vaultState = {
    ...vaultState,
    kind: 'native-stronghold',
    unlocking: pendingUnlocks > 0,
    initialized: status.strongholdExists,
    platform: status.platform,
    mobile: status.mobile,
    message: vaultState.unlocked
      ? '登录会话由 Stronghold 加密保存，不保存账号密码'
      : status.strongholdExists ? '请输入本机密码解锁 Stronghold' : '请设置本机密码创建 Stronghold',
  };
  emit(VAULT_STATE_CHANGED_EVENT);
  return credentialVaultState();
}

export async function unlockCredentialVault(password: string, profileIds: string[]): Promise<Record<string, ServerCredential>> {
  if (!isTauriRuntime()) return runtimeCredentialMap();
  if (password.length < 8) throw new Error('本机密码至少需要 8 个字符');
  pendingUnlocks += 1;
  let counted = true;
  const releaseUnlock = () => {
    if (!counted) return;
    counted = false;
    pendingUnlocks = Math.max(0, pendingUnlocks - 1);
  };
  vaultState = { ...vaultState, unlocking: true };
  emit(VAULT_STATE_CHANGED_EVENT);
  let strongholdLoaded = false;
  let status: NativeSecurityStatus | undefined;
  try {
    status = await requiredInvoke<NativeSecurityStatus>('native_security_status');
    snapshotPath = status.strongholdPath;
    await requiredInvoke('plugin:stronghold|initialize', { snapshotPath, password });
    strongholdLoaded = true;
    try {
      await requiredInvoke('plugin:stronghold|load_client', { snapshotPath, client: CLIENT_ID });
    } catch {
      await requiredInvoke('plugin:stronghold|create_client', { snapshotPath, client: CLIENT_ID });
      await requiredInvoke('plugin:stronghold|save', { snapshotPath });
    }

    const loaded: Record<string, ServerCredential> = {};
    const pendingSessions: Array<{ profileId: string; credential: ServerCredential }> = [];
    for (const profileId of profileIds) {
      const bytes = await requiredInvoke<number[] | null>('plugin:stronghold|get_store_record', {
        snapshotPath,
        client: CLIENT_ID,
        key: recordKey(profileId),
      });
      const value = decodeCredential(bytes);
      const runtime = runtimeCredentials[profileId];
      if (!value && !runtime?.refreshToken) continue;
      const credential: ServerCredential = {
        ...value,
        password: '', inviteCode: '', sessionTransport: 'token',
        accessToken: runtime?.accessToken,
        refreshToken: runtime?.refreshToken ?? value?.refreshToken,
        accessExpiresAt: runtime?.accessExpiresAt,
        sessionId: runtime?.sessionId ?? value?.sessionId,
      };
      loaded[profileId] = credential;
      if (runtime?.refreshToken && runtime.refreshToken !== value?.refreshToken) {
        pendingSessions.push({ profileId, credential });
      }
    }
    runtimeCredentials = loaded;
    credentialEpoch += 1;
    releaseUnlock();
    vaultState = {
      kind: 'native-stronghold',
      unlocked: true,
      unlocking: pendingUnlocks > 0,
      initialized: true,
      platform: status.platform,
      mobile: status.mobile,
      message: '登录会话由 Stronghold 加密保存，不保存账号密码',
    };
    emit(VAULT_STATE_CHANGED_EVENT);
    emit(CREDENTIALS_CHANGED_EVENT);
    // A user can log in before the Stronghold is unlocked for a new ledger profile.
    // Preserve that live session and durably save its refresh token before opening the ledger.
    for (const pending of pendingSessions) {
      await persistCredential(pending.profileId, pending.credential);
    }
    return runtimeCredentialMap();
  } catch (error) {
    releaseUnlock();
    if (strongholdLoaded) {
      await requiredInvoke('plugin:stronghold|destroy', { snapshotPath }).catch(() => undefined);
      runtimeCredentials = {};
      credentialEpoch += 1;
      const initialized = status?.strongholdExists ?? vaultState.initialized;
      vaultState = {
        kind: 'native-stronghold',
        unlocked: false,
        unlocking: pendingUnlocks > 0,
        initialized,
        platform: status?.platform ?? vaultState.platform,
        mobile: status?.mobile ?? vaultState.mobile,
        message: initialized ? 'Stronghold 解锁失败，请重试' : 'Stronghold 创建失败，请重试',
      };
      emit(VAULT_STATE_CHANGED_EVENT);
      emit(CREDENTIALS_CHANGED_EVENT);
    } else {
      vaultState = { ...vaultState, unlocking: pendingUnlocks > 0 };
      emit(VAULT_STATE_CHANGED_EVENT);
    }
    throw error;
  }
}

export async function persistCredential(profileId: string, credential: ServerCredential): Promise<void> {
  const session = { ...credential, password: '', inviteCode: '' };
  if (!isTauriRuntime()) {
    setRuntimeCredential(profileId, session);
    return;
  }
  if (!vaultState.unlocked || !snapshotPath) throw new Error('请先解锁 Stronghold 安全密码库');
  const revision = credentialRevision(profileId);
  const path = snapshotPath;
  const stillCurrent = () => vaultState.unlocked && snapshotPath === path && revision === credentialRevision(profileId);
  const contents = JSON.stringify({ refreshToken: credential.refreshToken, sessionId: credential.sessionId });
  try {
    await requiredInvoke('plugin:stronghold|save_store_record', {
      snapshotPath: path,
      client: CLIENT_ID,
      key: recordKey(profileId),
      value: [...new TextEncoder().encode(contents)],
    });
    if (!stillCurrent()) throw new Error('登录会话已改变，已忽略旧凭据保存结果');
    await requiredInvoke('plugin:stronghold|save', { snapshotPath: path });
    if (!stillCurrent()) throw new Error('登录会话已改变，已忽略旧凭据保存结果');
  } catch (error) {
    if (stillCurrent()) await invalidateNativeVault('Stronghold 保存失败，已锁定，请重新解锁后重试');
    throw error;
  }
  setRuntimeCredential(profileId, session);
}

export async function readCredentialVaultRecord(key: string): Promise<number[] | null> {
  if (!isTauriRuntime()) throw new Error('浏览器不使用 Stronghold 安全密码库');
  if (!vaultState.unlocked || !snapshotPath) throw new Error('请先解锁 Stronghold 安全密码库');
  return requiredInvoke<number[] | null>('plugin:stronghold|get_store_record', {
    snapshotPath,
    client: CLIENT_ID,
    key,
  });
}

export async function writeCredentialVaultRecord(key: string, value: Uint8Array): Promise<void> {
  if (!isTauriRuntime()) throw new Error('浏览器不使用 Stronghold 安全密码库');
  if (!vaultState.unlocked || !snapshotPath) throw new Error('请先解锁 Stronghold 安全密码库');
  try {
    await requiredInvoke('plugin:stronghold|save_store_record', {
      snapshotPath,
      client: CLIENT_ID,
      key,
      value: [...value],
    });
    await requiredInvoke('plugin:stronghold|save', { snapshotPath });
  } catch (error) {
    await invalidateNativeVault('Stronghold 保存失败，已锁定，请重新解锁后重试');
    throw error;
  }
}

export async function deleteCredential(profileId: string): Promise<void> {
  if (!isTauriRuntime() || !vaultState.initialized) {
    removeRuntimeCredential(profileId);
    return;
  }
  if (!vaultState.unlocked || !snapshotPath) throw new Error('请先解锁 Stronghold，再删除服务器或同步凭据');
  try {
    await requiredInvoke('plugin:stronghold|remove_store_record', {
      snapshotPath,
      client: CLIENT_ID,
      key: recordKey(profileId),
    });
    await requiredInvoke('plugin:stronghold|save', { snapshotPath });
  } catch (error) {
    await invalidateNativeVault('Stronghold 删除失败，已锁定，请重新解锁后重试');
    throw error;
  }
  removeRuntimeCredential(profileId);
}

export async function lockCredentialVault(): Promise<void> {
  if (isTauriRuntime() && snapshotPath && vaultState.unlocked) {
    await requiredInvoke('plugin:stronghold|destroy', { snapshotPath });
    runtimeCredentials = {};
    credentialEpoch += 1;
    vaultState = { ...vaultState, unlocked: false, message: 'Stronghold 已锁定' };
    emit(CREDENTIALS_CHANGED_EVENT);
    emit(VAULT_STATE_CHANGED_EVENT);
  }
}

export async function resetCredentialVault(): Promise<void> {
  if (!isTauriRuntime()) throw new Error('浏览器没有 Stronghold 安全密码库');
  if (snapshotPath && vaultState.unlocked) {
    await requiredInvoke('plugin:stronghold|destroy', { snapshotPath }).catch(() => undefined);
  }
  await requiredInvoke('native_reset_security_vault');
  runtimeCredentials = {};
  credentialEpoch += 1;
  snapshotPath = '';
  vaultState = {
    ...vaultState,
    unlocked: false,
    initialized: false,
    message: '请设置本机密码创建 Stronghold',
  };
  emit(CREDENTIALS_CHANGED_EVENT);
  emit(VAULT_STATE_CHANGED_EVENT);
}

/** Clear cached browser credentials after a full local-data reset. */
export function clearCredentialVaultRuntimeState(): void {
  runtimeCredentials = {};
  credentialEpoch += 1;
  accountSessionStorage?.removeItem(SESSION_CREDENTIALS_KEY);
  if (!isTauriRuntime()) {
    snapshotPath = '';
    vaultState = {
      kind: 'browser-session',
      unlocked: true,
      unlocking: false,
      initialized: true,
      platform: 'web',
      mobile: false,
      message: '账号密码不写入浏览器存储；同站登录使用安全会话 Cookie',
    };
  }
  emit(CREDENTIALS_CHANGED_EVENT);
  emit(VAULT_STATE_CHANGED_EVENT);
}
