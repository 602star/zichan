import { useId, useState } from 'react';
import {
  readEntryCloseDraftBehavior,
  readRestoreEntryDraft,
  writeEntryCloseDraftBehavior,
  writeRestoreEntryDraft,
  type EntryCloseDraftBehavior,
} from '../draft-preferences.js';

export function DraftSettings() {
  const closeSelectId = useId();
  const [restore, setRestore] = useState(readRestoreEntryDraft);
  const [closeBehavior, setCloseBehavior] = useState<EntryCloseDraftBehavior>(readEntryCloseDraftBehavior);
  const [error, setError] = useState('');
  return (
    <section className="zc-card" aria-label="记账草稿设置">
      <h2 className="zc-section-title">记账草稿</h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)' }}>
        <div>
          <label className="zc-label" htmlFor={closeSelectId}>关闭未保存的记账弹窗</label>
          <select
            id={closeSelectId}
            className="zc-select"
            value={closeBehavior}
            onChange={(event) => {
              const next = event.target.value as EntryCloseDraftBehavior;
              try {
                writeEntryCloseDraftBehavior(next);
                setCloseBehavior(next);
                setError('');
              } catch {
                setError('无法保存本机偏好，请重试。');
              }
            }}
          >
            <option value="ask">每次弹窗询问（默认）</option>
            <option value="discard">直接关闭，不保存草稿</option>
            <option value="keep">自动保留草稿并直接关闭</option>
          </select>
          <p className="zc-caption" style={{ marginTop: 6 }}>
            选择“直接关闭，不保存草稿”后，点关闭或返回将直接放弃未保存内容，不弹确认框也不自动存草稿。
          </p>
        </div>
        <div>
          <label className="zc-label">
            <input
              type="checkbox"
              checked={restore}
              onChange={(event) => {
                try { writeRestoreEntryDraft(event.target.checked); setRestore(event.target.checked); setError(''); }
                catch { setError('无法保存本机偏好，请重试。'); }
              }}
            />
            新建记账时自动恢复最近草稿
          </label>
          <p className="zc-caption">默认关闭，每次打开空白新记录。旧草稿保留在草稿列表中，可手动恢复，不影响选择附件；此设置仅保存在本机。</p>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
