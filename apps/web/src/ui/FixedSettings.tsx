import { useMemo, useState } from 'react';
import { fixedDefaultActiveOnly, parseFixedWorkspace } from '@zichan/core';
import { updateFixedWorkspace } from '@zichan/db';
import type { Snapshot } from '../db/snapshot.js';
import { useStore } from '../db/store.js';
import { clearFixedInventorySessionFilters } from '../fixed-inventory-preferences.js';

export function FixedSettings({ snap }: { snap: Snapshot }) {
  const { store, bump } = useStore();
  const preferences = useMemo(
    () => parseFixedWorkspace(snap.setting?.fixedAssetWorkspaceJson),
    [snap.setting?.fixedAssetWorkspaceJson],
  );
  const defaultActiveOnly = fixedDefaultActiveOnly(preferences);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function toggleDefaultActiveOnly(next: boolean) {
    if (busy || !snap.setting) return;
    setBusy(true);
    setError('');
    try {
      await updateFixedWorkspace(store, (current) => ({ ...current, defaultActiveOnly: next }));
      clearFixedInventorySessionFilters(snap.setting.id);
      bump();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存物品资产设置失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="zc-card" aria-label="物品资产设置">
      <h2 className="zc-section-title">物品资产</h2>
      <div>
        <label className="zc-label">
          <input
            type="checkbox"
            checked={defaultActiveOnly}
            disabled={busy || !snap.setting}
            onChange={(event) => void toggleDefaultActiveOnly(event.target.checked)}
          />
          物品清单默认仅显示使用中的物品
        </label>
        <p className="zc-caption">
          默认开启，进入物品资产页时自动筛选“使用中”物品（闲置和已处置物品可在状态筛选中随时查看）；关闭后默认显示全部状态。此设置随账本同步。
        </p>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
