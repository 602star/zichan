import { useState } from 'react';
import type { TransactionSavedView } from '@zichan/core';
import { buttonCls, primaryCls } from './shared.js';

export function SavedViews(props: {
  views: TransactionSavedView[];
  name: string;
  error: string;
  onNameChange: (name: string) => void;
  onApply: (view: TransactionSavedView) => void;
  onSave: () => void;
  onRename: (view: TransactionSavedView, name: string) => void;
  onTogglePin: (view: TransactionSavedView) => void;
  onRemove: (view: TransactionSavedView) => void;
}) {
  const [editingId, setEditingId] = useState('');
  const [editingName, setEditingName] = useState('');
  return (
    <div className="zc-tx-saved">
      <div className="zc-tx-saved-row">
        <input
          className="zc-input zc-tx-saved-input"
          value={props.name}
          onChange={(e) => props.onNameChange(e.target.value)}
          placeholder="筛选名称"
        />
        <button onClick={props.onSave} className={primaryCls}>保存当前筛选</button>
        {props.error && <span className="zc-tx-saved-error">{props.error}</span>}
      </div>
      {props.views.length > 0 && (
        <div className="zc-tx-saved-list">
          {props.views.map((view) => {
            const editing = editingId === view.id;
            return (
              <span key={view.id} className="zc-tx-saved-chip">
                {editing ? (
                  <>
                    <input className="zc-input zc-tx-saved-rename" value={editingName} onChange={(e) => setEditingName(e.target.value)} />
                    <button
                      onClick={() => {
                        props.onRename(view, editingName);
                        setEditingId('');
                      }}
                      className={`${buttonCls} zc-tx-saved-save`}
                    >
                      保存
                    </button>
                  </>
                ) : (
                  <>
                    <button onClick={() => props.onApply(view)} className="zc-btn zc-btn--ghost">{view.name}</button>
                    <button type="button" onClick={() => props.onTogglePin(view)} aria-label={view.isPinned ? `取消置顶 ${view.name}` : `置顶 ${view.name}`} aria-pressed={view.isPinned} title={view.isPinned ? '取消置顶' : '置顶'} className="zc-btn zc-btn--sm">{view.isPinned ? '★' : '☆'}</button>
                    <button
                      onClick={() => {
                        setEditingId(view.id);
                        setEditingName(view.name);
                      }}
                      title="重命名"
                      className="zc-btn zc-btn--sm"
                    >
                      改名
                    </button>
                  </>
                )}
                <button type="button" aria-label={`删除保存的筛选 ${view.name}`} onClick={() => props.onRemove(view)} title="删除保存的筛选" className="zc-btn zc-btn--sm">×</button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

