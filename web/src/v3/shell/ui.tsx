import React, { useEffect } from 'react';
import { Icon } from '../components/Icon';

export type ToastTone = 'ok' | 'err' | 'warn' | '';

export interface ToastItem {
  id: number;
  msg: string;
  tone: ToastTone;
}

export function ToastHost({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss: (id: number) => void }) {
  return (
    <div className="v3-toast-host" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`v3-toast ${t.tone || ''}`} role="status" data-testid="toast">
          <span className="v3-toast-msg">{t.msg}</span>
          <button className="v3-toast-x" onClick={() => onDismiss(t.id)} aria-label="关闭提示"><Icon name="x" size={14} /></button>
        </div>
      ))}
    </div>
  );
}

export function Drawer({
  open, title, subtitle, onClose, children, footer, width = 560, testId, className = '',
}: {
  open: boolean; title: React.ReactNode; subtitle?: React.ReactNode; onClose: () => void;
  children: React.ReactNode; footer?: React.ReactNode; width?: number; testId?: string; className?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="v3-overlay v3-drawer-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className={`v3-drawer ${className}`} style={{ width }} data-testid={testId} role="dialog" aria-modal="true">
        <header className="v3-drawer-h">
          <div>
            <div className="v3-drawer-title">{title}</div>
            {subtitle && <div className="v3-drawer-sub">{subtitle}</div>}
          </div>
          <button className="v3-icon-btn" onClick={onClose} aria-label="关闭"><Icon name="x" size={20} /></button>
        </header>
        <div className="v3-drawer-b">{children}</div>
        {footer && <footer className="v3-drawer-f">{footer}</footer>}
      </aside>
    </div>
  );
}

export function Modal({
  open, title, onClose, children, footer, width = 520, testId, className = '',
}: {
  open: boolean; title: React.ReactNode; onClose: () => void; children: React.ReactNode;
  footer?: React.ReactNode; width?: number; testId?: string; className?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="v3-overlay v3-modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`v3-modal ${className}`} style={{ width }} role="dialog" aria-modal="true" data-testid={testId}>
        <header className="v3-drawer-h">
          <div className="v3-drawer-title">{title}</div>
          <button className="v3-icon-btn" onClick={onClose} aria-label="关闭"><Icon name="x" size={20} /></button>
        </header>
        <div className="v3-modal-b">{children}</div>
        {footer && <footer className="v3-drawer-f">{footer}</footer>}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open, title, children, impact, confirmLabel = '确认', cancelLabel = '取消', tone = 'brand',
  onConfirm, onCancel, testId, confirmTestId, cancelTestId, busy,
}: {
  open: boolean; title: React.ReactNode; children?: React.ReactNode; impact?: React.ReactNode;
  confirmLabel?: string; cancelLabel?: string; tone?: 'brand' | 'danger';
  onConfirm: () => void; onCancel: () => void; testId?: string; confirmTestId?: string; cancelTestId?: string; busy?: boolean;
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      width={520}
      testId={testId}
      footer={(
        <>
          <button className="v3-btn ghost" onClick={onCancel} data-testid={cancelTestId} disabled={busy}>{cancelLabel}</button>
          <button className={`v3-btn ${tone === 'danger' ? 'danger' : 'primary'}`} onClick={onConfirm} data-testid={confirmTestId} disabled={busy}>{confirmLabel}</button>
        </>
      )}
    >
      <div className="v3-confirm-body">
        {children}
        {impact && <div className="v3-impact-box">{impact}</div>}
      </div>
    </Modal>
  );
}

export function Tag({ tone = 'ghost', children, dot = false }: { tone?: 'ok' | 'err' | 'warn' | 'info' | 'brand' | 'ghost'; children: React.ReactNode; dot?: boolean }) {
  return (
    <span className={`v3-tag ${tone}`}>
      {dot && <i className="v3-dot" />}
      {children}
    </span>
  );
}

export function PageHeader({
  title, subtitle, actions, back, testId,
}: { title: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode; back?: { label: string; onClick: () => void }; testId?: string }) {
  return (
    <div className="v3-page-head" data-testid={testId}>
      <div className="v3-page-head-l">
        {back && (
          <button className="v3-link v3-back" onClick={back.onClick}><Icon name="chevron-left" size={16} />{back.label}</button>
        )}
        <h1 className="v3-h1">{title}</h1>
        {subtitle && <div className="v3-subtitle">{subtitle}</div>}
      </div>
      {actions && <div className="v3-page-head-actions">{actions}</div>}
    </div>
  );
}

export function EmptyState({ icon = 'package', title, desc, action }: { icon?: string; title: React.ReactNode; desc?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="v3-empty">
      <div className="v3-empty-icon"><Icon name={icon} size={28} /></div>
      <div className="v3-empty-title">{title}</div>
      {desc && <div className="v3-empty-desc">{desc}</div>}
      {action && <div className="v3-empty-action">{action}</div>}
    </div>
  );
}

export function AlertBar({ tone = 'info', children, icon }: { tone?: 'info' | 'warn' | 'err' | 'ok'; children: React.ReactNode; icon?: string }) {
  const ic = icon || (tone === 'warn' || tone === 'err' ? 'alert-triangle' : tone === 'ok' ? 'check' : 'info');
  return (
    <div className={`v3-alert ${tone}`}>
      <Icon name={ic} size={16} />
      <div>{children}</div>
    </div>
  );
}

export function Tabs({ tabs, value, onChange, testIdPrefix }: { tabs: Array<{ key: string; label: React.ReactNode; count?: number }>; value: string; onChange: (key: string) => void; testIdPrefix?: string }) {
  return (
    <div className="v3-tabs" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.key}
          role="tab"
          aria-selected={value === t.key}
          className={`v3-tab ${value === t.key ? 'active' : ''}`}
          onClick={() => onChange(t.key)}
          data-testid={testIdPrefix ? `${testIdPrefix}-${t.key}` : undefined}
        >
          {t.label}
          {t.count !== undefined && <span className="v3-tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function FilterBar({ children, actions }: { children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="v3-filterbar">
      <div className="v3-filterbar-fields">{children}</div>
      {actions && <div className="v3-filterbar-actions">{actions}</div>}
    </div>
  );
}

export function Pagination({ page, totalPages, onChange, total }: { page: number; totalPages: number; onChange: (p: number) => void; total?: number }) {
  if (totalPages <= 1) return total !== undefined ? <div className="v3-pagination"><span className="v3-muted">共 {total} 条</span></div> : null;
  return (
    <div className="v3-pagination">
      <span className="v3-muted">共 {total ?? '—'} 条 · 第 {page}/{totalPages} 页</span>
      <div className="v3-pagination-btns">
        <button className="v3-btn ghost sm" disabled={page <= 1} onClick={() => onChange(page - 1)}>上一页</button>
        <button className="v3-btn ghost sm" disabled={page >= totalPages} onClick={() => onChange(page + 1)}>下一页</button>
      </div>
    </div>
  );
}

export function KeyValue({ items, cols = 2 }: { items: Array<{ label: React.ReactNode; value: React.ReactNode }>; cols?: number }) {
  return (
    <div className="v3-kv" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {items.map((it, i) => (
        <div key={i} className="v3-kv-item">
          <div className="v3-kv-label">{it.label}</div>
          <div className="v3-kv-value">{it.value ?? '—'}</div>
        </div>
      ))}
    </div>
  );
}

export function LoadingButton({ busy, children, className = 'v3-btn primary', ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; children: React.ReactNode }) {
  return (
    <button {...rest} className={className} disabled={busy || rest.disabled}>
      {busy ? '提交中…' : children}
    </button>
  );
}