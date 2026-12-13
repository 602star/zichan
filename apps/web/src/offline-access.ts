import { aesGcmDecrypt, aesGcmEncrypt, createLedgerKeyEnvelope, encryptJson, decryptJson, hasNativeSubtle, newId, secureRandomBytes, unlockLedgerKeyEnvelope, type LedgerKeyEnvelope, type Encrypted, type LedgerCryptoSession } from '@zichan/core';
import { accountLocalStorage, accountDatabaseName, activateWebAccount, webLedgerNamespace } from './account-storage.js';
import { accountProtection, accountProtectionRevision, adoptAccountProtection, unlockAccountProtection, type UnlockedProtection } from './account-protection.js';
import {
  adoptBrowserDeviceSession,
  adoptNativeDeviceSession,
  nativePasswordSessionSnapshot,
  requireDeviceStorageSession,
  runtimeDeviceStorageSession,
  unlockDeviceStorage,
  type DeviceStorageSession,
} from './device-storage-key.js';
import {
  adoptUnlockedLedgerKeyEnvelope,
  requireLedgerCryptoSession,
  runtimeLedgerCryptoSession,
  storedLedgerKeyEnvelope,
} from './ledger-key-vault.js';
import type { SyncConnection } from './sync-config.js';
import { isTauriRuntime } from './tauri.js';

const OFFLINE_KEY = 'zichan.offline-access.v1';
const AAD = 'zichan-offline-access-v1';
const LOCAL_TRUSTED_RECORD_KEY = 'local-access';
export const TRUSTED_DEVICE_TTL_DAYS = 90;
export const TRUSTED_DEVICE_TTL_MS = TRUSTED_DEVICE_TTL_DAYS * 86400_000;
const TRUSTED_DEVICE_RENEW_INTERVAL_MS = 86400_000;
let runtimeLocalPassphraseValue: string | null = null;
interface OfflineRecord { envelope: LedgerKeyEnvelope; payload: Encrypted }

type PackedLedgerCryptoSession = Omit<
  LedgerCryptoSession,
  'dataKeys' | 'attachmentSecret' | 'backupSecret' | 'retiredAttachmentSecrets' | 'retiredBackupSecrets'
> & {
  dataKeys: [string, number[]][];
  attachmentSecret: number[];
  backupSecret: number[];
  retiredAttachmentSecrets?: number[][];
  retiredBackupSecrets?: number[][];
};

type PackedDeviceStorageSession = Omit<DeviceStorageSession, 'cryptoSession'> & {
  cryptoSession: PackedLedgerCryptoSession;
};

function packSession(session: LedgerCryptoSession): PackedLedgerCryptoSession {
  return {
    ...session,
    dataKeys: [...session.dataKeys].map(([id, key]) => [id, Array.from(key)]),
    attachmentSecret: Array.from(session.attachmentSecret),
    backupSecret: Array.from(session.backupSecret),
    retiredAttachmentSecrets: session.retiredAttachmentSecrets?.map((key) => Array.from(key)),
    retiredBackupSecrets: session.retiredBackupSecrets?.map((key) => Array.from(key)),
  };
}

function unpackSession(session: PackedLedgerCryptoSession): LedgerCryptoSession {
  return {
    ...session,
    dataKeys: new Map(session.dataKeys.map(([id, values]) => [id, new Uint8Array(values)])),
    attachmentSecret: new Uint8Array(session.attachmentSecret),
    backupSecret: new Uint8Array(session.backupSecret),
    retiredAttachmentSecrets: session.retiredAttachmentSecrets?.map((key) => new Uint8Array(key)),
    retiredBackupSecrets: session.retiredBackupSecrets?.map((key) => new Uint8Array(key)),
  };
}

/**
 * Native records keep a non-extractable CryptoKey that JavaScript can never read
 * back. Plain HTTP withholds SubtleCrypto, so the fallback must persist raw key
 * bytes: that is strictly weaker (any script on this origin can read the key) and
 * is reached only when the deployment explicitly enabled plain-HTTP LAN access.
 */
type TrustedRecord =
  | { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer; expiresAt: number }
  | { kind: 'raw'; key: Uint8Array; iv: Uint8Array; ciphertext: Uint8Array; expiresAt: number };

async function trustedStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>, databaseName = accountDatabaseName()): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`${databaseName}:trusted-device`, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('vault');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('vault', mode);
      const operation = action(transaction.objectStore('vault'));
      transaction.oncomplete = () => { db.close(); resolve(operation.result); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
      transaction.onerror = () => { db.close(); reject(transaction.error); };
    };
  });
}

export function hasOfflinePassword(): boolean { return !!accountLocalStorage.getItem(OFFLINE_KEY); }

export async function enableOfflinePassword(password: string): Promise<void> {
  const state = accountProtection();
  if (!state) throw new Error('请先在线解锁账号账本');
  if (password.length < 8) throw new Error('账号密码至少需要 8 个字符');
  const created = await createLedgerKeyEnvelope(newId(), password);
  const payload = await encryptJson(created.session, state, AAD);
  if (accountProtection() !== state) return;
  accountLocalStorage.setItem(OFFLINE_KEY, JSON.stringify({ envelope: created.envelope, payload }));
}

export async function rememberDevice(): Promise<void> {
  const state = accountProtection();
  if (!state) throw new Error('请先解锁账号账本');
  const databaseName = accountDatabaseName();
  const aad = new TextEncoder().encode(databaseName);
  const device = requireDeviceStorageSession();
  const nativePassword = isTauriRuntime() ? nativePasswordSessionSnapshot() : undefined;
  const plaintext = new TextEncoder().encode(JSON.stringify({
    version: 2,
    protection: state,
    ledger: packSession(requireLedgerCryptoSession()),
    device: { ...device, cryptoSession: packSession(device.cryptoSession) } satisfies PackedDeviceStorageSession,
    ...(nativePassword ? { nativePassword: packSession(nativePassword) } : {}),
  }));
  const expiresAt = Date.now() + TRUSTED_DEVICE_TTL_MS;
  if (hasNativeSubtle()) {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plaintext);
    if (accountProtection() === state) await trustedStore('readwrite', (store) => accountProtection() === state
      ? store.put({ key, iv, ciphertext, expiresAt } satisfies TrustedRecord, 'access') : store.get('access'), databaseName);
    return;
  }
  const key = secureRandomBytes(32);
  const iv = secureRandomBytes(12);
  const ciphertext = await aesGcmEncrypt(key, iv, plaintext, aad);
  if (accountProtection() === state) await trustedStore('readwrite', (store) => accountProtection() === state
    ? store.put({ kind: 'raw', key, iv, ciphertext, expiresAt } satisfies TrustedRecord, 'access') : store.get('access'), databaseName);
}

export async function forgetOfflineAccess(): Promise<void> {
  accountLocalStorage.removeItem(OFFLINE_KEY);
  await trustedStore('readwrite', (store) => store.delete('access'));
  await forgetLocalDevicePassphrase().catch(() => undefined);
}

export function setRuntimeLocalPassphrase(passphrase: string): void {
  runtimeLocalPassphraseValue = passphrase.length >= 8 ? passphrase : null;
}

export function clearRuntimeLocalPassphrase(): void {
  runtimeLocalPassphraseValue = null;
}

export async function rememberLocalDevicePassphrase(passphrase = runtimeLocalPassphraseValue ?? ''): Promise<boolean> {
  if (passphrase.length < 8) return false;
  const databaseName = accountDatabaseName();
  const aad = new TextEncoder().encode(`local:${databaseName}`);
  const device = isTauriRuntime() ? runtimeDeviceStorageSession() : undefined;
  const ledger = isTauriRuntime() ? runtimeLedgerCryptoSession() : undefined;
  const body = device && device.state.kind === 'native-stronghold' && device.databaseKeyHex
    ? {
      v: 2,
      passphrase,
      device: { ...device, cryptoSession: packSession(device.cryptoSession) } satisfies PackedDeviceStorageSession,
      ...(ledger ? { ledger: packSession(ledger) } : {}),
    }
    : { v: 1, passphrase };
  const plaintext = new TextEncoder().encode(JSON.stringify(body));
  const expiresAt = Date.now() + TRUSTED_DEVICE_TTL_MS;
  if (hasNativeSubtle()) {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plaintext);
    await trustedStore('readwrite', (store) => store.put({ key, iv, ciphertext, expiresAt } satisfies TrustedRecord, LOCAL_TRUSTED_RECORD_KEY), databaseName);
    return true;
  }
  const key = secureRandomBytes(32);
  const iv = secureRandomBytes(12);
  const ciphertext = await aesGcmEncrypt(key, iv, plaintext, aad);
  await trustedStore('readwrite', (store) => store.put({ kind: 'raw', key, iv, ciphertext, expiresAt } satisfies TrustedRecord, LOCAL_TRUSTED_RECORD_KEY), databaseName);
  return true;
}

export async function hasRememberedLocalDevice(): Promise<boolean> {
  try {
    const databaseName = accountDatabaseName();
    const record = await trustedStore<TrustedRecord | undefined>('readonly', (store) => store.get(LOCAL_TRUSTED_RECORD_KEY), databaseName);
    return Boolean(record && record.expiresAt > Date.now());
  } catch {
    return false;
  }
}

interface DecryptedLocalDeviceRecord {
  v?: number;
  passphrase?: unknown;
  device?: PackedDeviceStorageSession;
  ledger?: PackedLedgerCryptoSession;
  expiresAt?: number;
}

async function readLocalDeviceRecord(): Promise<DecryptedLocalDeviceRecord | null> {
  const databaseName = accountDatabaseName();
  const record = await trustedStore<TrustedRecord | undefined>('readonly', (store) => store.get(LOCAL_TRUSTED_RECORD_KEY), databaseName);
  if (!record) return null;
  if (record.expiresAt <= Date.now()) {
    await trustedStore('readwrite', (store) => store.delete(LOCAL_TRUSTED_RECORD_KEY), databaseName);
    return null;
  }
  const aad = new TextEncoder().encode(`local:${databaseName}`);
  const plaintext = 'kind' in record
    ? await aesGcmDecrypt(record.key, record.iv, record.ciphertext, aad)
    : new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: aad }, record.key, record.ciphertext));
  return { ...(JSON.parse(new TextDecoder().decode(plaintext)) as DecryptedLocalDeviceRecord), expiresAt: record.expiresAt };
}

export async function readRememberedLocalDevicePassphrase(): Promise<string | null> {
  const payload = await readLocalDeviceRecord();
  return payload && (payload.v === 1 || payload.v === 2) && typeof payload.passphrase === 'string' && payload.passphrase.length >= 8
    ? payload.passphrase
    : null;
}

export async function unlockRememberedLocalDevice(): Promise<{ kind: 'fast' | 'passphrase'; passphrase: string } | null> {
  const payload = await readLocalDeviceRecord();
  if (!payload || (payload.v !== 1 && payload.v !== 2) || typeof payload.passphrase !== 'string' || payload.passphrase.length < 8) {
    return null;
  }
  if (payload.v === 2 && isTauriRuntime() && payload.device) {
    try {
      adoptNativeDeviceSession(
        { ...payload.device, cryptoSession: unpackSession(payload.device.cryptoSession) },
        { vaultPassword: payload.passphrase },
      );
      if (payload.ledger) {
        const envelope = storedLedgerKeyEnvelope();
        const ledger = unpackSession(payload.ledger);
        if (envelope
          && envelope.ledgerId === ledger.ledgerId
          && envelope.keyringId === ledger.keyringId
          && envelope.generation === ledger.generation) {
          adoptUnlockedLedgerKeyEnvelope(envelope, ledger);
        }
      }
      setRuntimeLocalPassphrase(payload.passphrase);
      if (payload.expiresAt !== undefined && payload.expiresAt - Date.now() < TRUSTED_DEVICE_TTL_MS - TRUSTED_DEVICE_RENEW_INTERVAL_MS) {
        void rememberLocalDevicePassphrase(payload.passphrase).catch(() => undefined);
      }
      return { kind: 'fast', passphrase: payload.passphrase };
    } catch {
      // Fall back to full passphrase unlock if cached native metadata changed.
    }
  }
  return { kind: 'passphrase', passphrase: payload.passphrase };
}

export async function forgetLocalDevicePassphrase(): Promise<void> {
  runtimeLocalPassphraseValue = null;
  await trustedStore('readwrite', (store) => store.delete(LOCAL_TRUSTED_RECORD_KEY));
}

async function restore(profile: SyncConnection, state: UnlockedProtection): Promise<void> {
  if (state.profileId !== profile.id || state.info.replica?.serverId !== profile.serverId) throw new Error('离线授权不属于当前账号');
  await unlockAccountProtection(profile, { ...state.info, secret: state.info.mode === 'managed' ? state.secret : null });
  await unlockDeviceStorage(state.secret, true);
}

export async function unlockOffline(profile: SyncConnection, password: string): Promise<void> {
  const record = JSON.parse(accountLocalStorage.getItem(OFFLINE_KEY) ?? 'null') as OfflineRecord | null;
  if (!record) throw new Error('此设备尚未准备离线访问，请联网登录');
  const session = await unlockLedgerKeyEnvelope(password, record.envelope);
  await restore(profile, await decryptJson<UnlockedProtection>(session, record.payload, AAD));
}

export async function hasRememberedDevice(profile: SyncConnection): Promise<boolean> {
  try {
    const databaseName = isTauriRuntime() ? accountDatabaseName()
      : `${webLedgerNamespace(profile.serverId!, profile.accountId!, profile.replicaId)}database`;
    const record = await trustedStore<TrustedRecord | undefined>('readonly', (store) => store.get('access'), databaseName);
    return Boolean(record && record.expiresAt > Date.now());
  } catch {
    return false;
  }
}

export async function unlockRememberedDevice(profile: SyncConnection): Promise<boolean> {
  if (accountProtection()?.profileId === profile.id) return true;
  const revision = accountProtectionRevision();
  const databaseName = isTauriRuntime() ? accountDatabaseName()
    : `${webLedgerNamespace(profile.serverId!, profile.accountId!, profile.replicaId)}database`;
  const record = await trustedStore<TrustedRecord | undefined>('readonly', (store) => store.get('access'), databaseName);
  if (!record) return false;
  if (record.expiresAt <= Date.now()) { await trustedStore('readwrite', (store) => store.delete('access'), databaseName); return false; }
  const aad = new TextEncoder().encode(databaseName);
  const plaintext = 'kind' in record
    ? await aesGcmDecrypt(record.key, record.iv, record.ciphertext, aad)
    : new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: aad }, record.key, record.ciphertext));
  if (revision !== accountProtectionRevision()) return false;
  const payload = JSON.parse(new TextDecoder().decode(plaintext));
  const state: UnlockedProtection = payload.version === 2 ? payload.protection : payload;
  if (state.profileId !== profile.id || !state.info.replica || state.info.replica.serverId !== profile.serverId
    || state.info.replica.replicaId !== profile.replicaId || state.info.replica.streamEpoch !== profile.streamEpoch) return false;
  if (!isTauriRuntime()) activateWebAccount(profile.serverId!, profile.accountId!, profile.replicaId);
  if (payload.version === 2) {
    adoptAccountProtection(profile, { ...state.info, secret: state.secret }, unpackSession(payload.ledger));
    const deviceSession: DeviceStorageSession = { ...payload.device, cryptoSession: unpackSession(payload.device.cryptoSession) };
    if (isTauriRuntime()) {
      adoptNativeDeviceSession(deviceSession, {
        nativePassword: payload.nativePassword ? unpackSession(payload.nativePassword) : undefined,
      });
    } else {
      adoptBrowserDeviceSession(deviceSession);
    }
    if (record.expiresAt - Date.now() < TRUSTED_DEVICE_TTL_MS - TRUSTED_DEVICE_RENEW_INTERVAL_MS) {
      void rememberDevice().catch(() => undefined);
    }
  } else {
    await restore(profile, state);
    // Upgrade legacy v1 records in the background so subsequent cold starts skip Argon2id.
    void rememberDevice().catch(() => undefined);
  }
  return true;
}
