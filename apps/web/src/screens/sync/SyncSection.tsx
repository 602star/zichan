import type { ReactNode } from 'react';

/** Fold detailed server connection controls behind a labeled, accessible button. */
export function SyncSection({ id, title, summary, open, onToggle, children }: {
  id?: string;
  title: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section id={id} className="zc-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="zc-sync-section-toggle"
      >
        <span className="zc-sync-section-copy">
          <span className="zc-sync-section-title">{title}</span>
          <span className="zc-sync-section-summary">{summary}</span>
        </span>
        <span aria-hidden="true" className="zc-sync-section-action">{open ? '收起' : '展开'}</span>
      </button>
      {open && <div className="zc-sync-section-body">{children}</div>}
    </section>
  );
}
