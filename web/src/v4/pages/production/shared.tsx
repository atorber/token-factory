import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useV4Store, getRole } from '../../mock/store';
import { useLocation } from '../../router';
import { queryOf } from '../../router';
import { can, type Role } from '../../permissions';
import { formatInt } from '../../format';
import type { Vec } from '../../mock/types';
import { Badge } from '../../components/ui';

export function usePageState(): { state: ReturnType<typeof useV4Store>; role: Role } {
  const state = useV4Store();
  const role = getRole();
  return { state, role };
}

export function useQuery(): URLSearchParams {
  const loc = useLocation();
  return useMemo(() => queryOf(loc.search), [loc.search]);
}

export function canWrite(role: Role): boolean {
  return can(role, 'write');
}

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function VecInline({ v, dash = '—' }: { v?: Vec | null; dash?: string }) {
  if (!v) return <span className="v4-muted">{dash}</span>;
  return (
    <span className="v4-vec">
      {formatInt(v.in)} <span className="v4-muted">/</span> {formatInt(v.out)}
    </span>
  );
}

export interface NoticeState {
  tone: 'ok' | 'err' | 'info';
  text: string;
}

export function useActionNotice() {
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const run = <T,>(fn: () => T, okText?: string | ((r: T) => string)): T | null => {
    try {
      const r = fn();
      setNotice({ tone: 'ok', text: okText ? (typeof okText === 'function' ? okText(r) : okText) : '操作成功' });
      return r;
    } catch (e) {
      setNotice({ tone: 'err', text: errText(e) });
      return null;
    }
  };
  return { notice, setNotice, clear: () => setNotice(null), run };
}

export function NoticeBanner({ notice, onClose }: { notice: NoticeState | null; onClose?: () => void }) {
  if (!notice) return null;
  return (
    <div className={`v4-notice v4-notice-${notice.tone}`} data-testid="action-notice" role="status">
      <span>{notice.text}</span>
      {onClose ? (
        <button type="button" className="v4-notice-close" onClick={onClose} aria-label="关闭提示">
          ×
        </button>
      ) : null}
    </div>
  );
}

export function KV({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="v4-kv">
      <div className="v4-kv-label">{label}</div>
      <div className="v4-kv-value">{children}</div>
    </div>
  );
}

export function KVGrid({ children, cols = 3, style, className = '' }: { children: ReactNode; cols?: 2 | 3 | 4; style?: CSSProperties; className?: string }) {
  return <div className={`v4-kv-grid v4-kv-cols-${cols} ${className}`.trim()} style={style}>{children}</div>;
}

export function Muted({ children }: { children: ReactNode }) {
  return <span className="v4-muted">{children}</span>;
}

export function PassBadge({ pass, children }: { pass: boolean | null | undefined; children: ReactNode }) {
  if (pass === null || pass === undefined) return <Badge tone="gray">{children}</Badge>;
  return <Badge tone={pass ? 'green' : 'red'} dot>{children}</Badge>;
}

export function RiskBadge({ label }: { label: string }) {
  const tone = label === '正常' || label === '健康' || label === '运行中' ? 'green' : label === '降级' || label === '待投产' ? 'amber' : label === '不可用' || label === '保供风险' || label === '故障' ? 'red' : 'gray';
  return <Badge tone={tone} dot>{label}</Badge>;
}

export function SectionTitle({ title, sub, right }: { title: ReactNode; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="v4-between v4-section-head">
      <div>
        <h3 className="v4-h3">{title}</h3>
        {sub ? <div className="v4-muted v4-small">{sub}</div> : null}
      </div>
      {right ? <div className="v4-row">{right}</div> : null}
    </div>
  );
}

export function QuickLinks({ links }: { links: Array<{ label: string; onClick: () => void }> }) {
  if (!links.length) return null;
  return (
    <div className="v4-quicklinks">
      {links.map((l, i) => (
        <button key={`${l.label}-${i}`} type="button" className="v4-linkbtn" onClick={l.onClick}>
          {l.label}
        </button>
      ))}
    </div>
  );
}

export function ErrorList({ errors }: { errors: string[] }) {
  if (!errors.length) return null;
  return (
    <ul className="v4-error-list">
      {errors.map((e, i) => (
        <li key={i}>{e}</li>
      ))}
    </ul>
  );
}

/** 基础网关能力边界提示（P13 确认保障 / P15 网关均展示）。 */
export const GATEWAY_BOUNDARY_NOTICE = '已预留，网关未启用客户优先调度；基础网关不执行客户级抢占、优先调度或严格吞吐兜底（已预留不等于运行时保供）。';

export function BoundaryNotice({ compact }: { compact?: boolean }) {
  return (
    <div className={`v4-boundary ${compact ? 'is-compact' : ''}`} data-testid="gateway-boundary-notice">
      <strong>保障边界</strong>
      <span>{GATEWAY_BOUNDARY_NOTICE}</span>
    </div>
  );
}