import type { ReactNode } from 'react';
import { formatShDate, formatShDateTime } from '../../mock/time';

export const objectLabels: Record<string, string> = {
  factory: '工厂', center: '算力中心', node: '节点', cluster: '计算集群', group: '资源组',
  model: '模型', recipe: '生产配方', baseline: 'QA 基线', demand: '生产需求',
  line: '生产线', service: '模型服务', app: '业务应用', request: '请求',
  grant: '应用授权', guarantee: '保障记录', user: '用户', alert: '告警',
  clock: '模拟时钟', fault: '演示故障', config: '演示配置', guide: '演示导览', cost: '成本',
};

const objectRoutes: Record<string, string> = {
  factory: '/system/factory', center: '/compute/centers', node: '/compute/pool',
  cluster: '/compute/clusters', group: '/compute/groups', model: '/models/repository',
  recipe: '/models/recipes', baseline: '/models/baselines', demand: '/planning/demands',
  line: '/production-line/lines', service: '/services/bindings', app: '/services/apps',
  request: '/services/requests', user: '/system/users', alert: '/system/alerts',
  cost: '/analytics/cost',
};

export function objectPath(type: string, id: string) {
  const route = objectRoutes[type];
  return route && id ? route + '?id=' + encodeURIComponent(id) : undefined;
}

export function objectLabel(type: string) {
  return objectLabels[type] || type || '—';
}

export function dateTime(value?: string | null) {
  return value ? formatShDateTime(value) : '—';
}

export function matchesDay(at: string, day: string) {
  return !day || formatShDate(at) === day;
}

export function Field({ label, children, full }: { label: string; children: ReactNode; full?: boolean }) {
  return <label className={full ? 'v3-field full' : 'v3-field'}><span className="v3-label">{label}</span>{children}</label>;
}

export function Select({ label, value, onChange, options, empty }: {
  label: string; value: string; onChange: (value: string) => void;
  options: Array<[string, string]>; empty?: string;
}) {
  return <select className="v3-select" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
    {empty && <option value="">{empty}</option>}
    {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
  </select>;
}

export function Search({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <input className="v3-input" type="search" aria-label={label} placeholder={label} value={value} onChange={(event) => onChange(event.target.value)} />;
}

export function DayFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <Field label="记录日期"><input className="v3-input" type="date" value={value} onChange={(event) => onChange(event.target.value)} /></Field>;
}

export function Table({ headers, children }: { headers: string[]; children: ReactNode }) {
  return <div className="v3-table-wrap" tabIndex={0} aria-label="可横向滚动的记录表">
    <table className="v3-table">
      <thead><tr>{headers.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}
