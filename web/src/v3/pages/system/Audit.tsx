import { useState } from 'react';
import type { PageProps } from '../../contract';
import { useV3Store, deptForAppId, deptOfGrant, LEGACY_APP_DEPT } from '../../mock';
import type { AuditEntry, V3State } from '../../mock/types';
import { Drawer, EmptyState, FilterBar, KeyValue, PageHeader, Pagination, Tag } from '../../shell/ui';
import { dateTime, DayFilter, matchesDay, objectLabel, objectPath, Search, Select, Table } from './shared';

const pageSize = 15;

function redactText(value: string) {
  return value.replace(/tf-demo-[\w-]+/gi, (secret) => '***' + secret.slice(-4))
    .replace(/[a-z][a-z\d+.-]*:\/\/[^\s"'<>，。；、）]+/gi, '***（地址已脱敏）')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '***（地址已脱敏）');
}

function redactSnapshot(value: unknown, field = ''): unknown {
  if (value == null) return value;
  if (/^(keys?|apiKey|accessToken|authorization|secret|password|value)$/i.test(field)) {
    return typeof value === 'string' && value.startsWith('***') ? value :
      typeof value === 'string' && value.length > 4 ? '***' + value.slice(-4) : '***';
  }
  if (/prompt|messages|gateway|url|address|^(ip|endpoint|host|token|headers|credential)$/i.test(field)) return '***';
  if (Array.isArray(value)) return value.map((item) => redactSnapshot(item));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactSnapshot(entry, key)]));
  }
  return typeof value === 'string' ? redactText(value) : value;
}

/** 旧 appId → 部门（使用 dept helper 兼容映射，未知非空 id 保持原值）。 */
function appIdToDept(state: V3State, id: string): string {
  if (!id) return id;
  if (LEGACY_APP_DEPT[id]) return LEGACY_APP_DEPT[id];
  const app = state.apps.find((a) => a.id === id);
  if (app) return app.dept || deptForAppId(id, state.apps);
  return id;
}

/** 展示层文本映射：旧应用名/appId → 部门；旧入口文案 → 部门/调用凭证口径。 */
function mapAppText(state: V3State, text: string): string {
  let out = text;
  for (const app of state.apps) {
    const dept = app.dept || deptForAppId(app.id, state.apps);
    if (app.name) out = out.split(app.name).join(dept);
  }
  out = out.replace(/\b(A\d{2,})\b/g, (m) => appIdToDept(state, m));
  out = out
    .replace(/应用负责人/g, '部门负责人')
    .replace(/业务应用|授权应用|应用授权|应用 Key/g, '部门')
    .replace(/API Key/g, '调用凭证')
    .replace(/应用/g, '部门');
  return out;
}

/** 脱敏 + 旧 appId/app 字段映射为部门后的展示文本。 */
function displayText(state: V3State, text?: string | null): string {
  if (!text) return '—';
  return redactText(mapAppText(state, text));
}

function mapAppSnapshot(state: V3State, value: unknown): unknown {
  if (value == null) return value;
  if (Array.isArray(value)) return value.map((item) => mapAppSnapshot(state, item));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'appId') {
        if (!('dept' in out)) out.dept = typeof v === 'string' ? appIdToDept(state, v) : v;
        continue;
      }
      if (k === 'appIds') {
        if (!('depts' in out)) {
          out.depts = Array.isArray(v)
            ? v.map((x) => (typeof x === 'string' ? appIdToDept(state, x) : x))
            : v;
        }
        continue;
      }
      if (k === 'lenderAppId') {
        if (!('lenderDept' in out)) out.lenderDept = typeof v === 'string' ? appIdToDept(state, v) : v;
        continue;
      }
      if (k === 'borrowerAppId') {
        if (!('borrowerDept' in out)) out.borrowerDept = typeof v === 'string' ? appIdToDept(state, v) : v;
        continue;
      }
      if (k === 'appName' || k === 'app') {
        if (!('dept' in out)) out.dept = typeof v === 'string' ? mapAppText(state, v) : v;
        continue;
      }
      out[k] = mapAppSnapshot(state, v);
    }
    return out;
  }
  if (typeof value === 'string') return mapAppText(state, value);
  return value;
}

function snapshotText(state: V3State, value: unknown) {
  if (value == null) return '—';
  const safe = mapAppSnapshot(state, redactSnapshot(value));
  return JSON.stringify(safe, null, 2);
}

function auditObjectIdText(state: V3State, entry: AuditEntry): string {
  if (entry.objectType === 'app') return appIdToDept(state, entry.objectId);
  return displayText(state, entry.objectId || '—');
}

function auditObjectText(state: V3State, entry: AuditEntry): string {
  if (entry.objectType === 'app') return '已迁移部门 · ' + appIdToDept(state, entry.objectId);
  if (entry.objectType === 'grant') {
    const grant = state.grants.find((item) => item.id === entry.objectId);
    if (grant) return '部门授权 · ' + deptOfGrant(grant, state.apps) + (grant.serviceId ? ' · ' + grant.serviceId : '');
  }
  return objectLabel(entry.objectType) + ' · ' + displayText(state, entry.objectName || entry.objectId || '—');
}

function auditObjectPath(state: V3State, entry: AuditEntry) {
  if (entry.objectType === 'app') return undefined;
  if (entry.objectType === 'grant') {
    const grant = state.grants.find((item) => item.id === entry.objectId);
    if (grant?.serviceId) return '/capacity/ledger?service=' + encodeURIComponent(grant.serviceId);
    return '/services/bindings';
  }
  if (entry.objectType === 'guarantee') {
    const guarantee = state.guarantees.find((item) => item.id === entry.objectId);
    return guarantee ? '/capacity/ledger?service=' + encodeURIComponent(guarantee.serviceId) : undefined;
  }
  return objectPath(entry.objectType, entry.objectId);
}

export function AuditPage(props: PageProps) {
  const { scenario, identityEpoch } = useV3Store();
  return <AuditView key={scenario + ':' + identityEpoch + ':' + props.query.toString()} {...props} />;
}

function AuditView({ query, navigate, notify }: PageProps) {
  const { state } = useV3Store();
  const object = query.get('object') || '';
  const [search, setSearch] = useState('');
  const [actor, setActor] = useState('');
  const [type, setType] = useState('');
  const [action, setAction] = useState('');
  const [result, setResult] = useState('');
  const [day, setDay] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(query.get('id') || '');
  const records = state.audit.slice().reverse();
  const entry = records.find((item) => item.id === selected);
  const actorOptions = [...new Set(records.map((item) => item.actor))].map((name): [string, string] => [name, displayText(state, name)]);
  const typeOptions = [...new Set(records.map((item) => item.objectType))].map((key): [string, string] => [key, objectLabel(key)]);
  const actionOptions = new Map(records.map((item) => [item.action, displayText(state, item.actionLabel)]));
  const term = search.trim().toLowerCase();
  const objectMapped = object ? mapAppText(state, object) : '';
  const visible = records.filter((item) =>
    (!object || item.objectId === object || mapAppText(state, item.objectId) === objectMapped || item.objectName === object || auditObjectIdText(state, item) === object)
    && (!actor || item.actor === actor) && (!type || item.objectType === type) &&
    (!action || item.action === action) && (!result || item.result === result) && matchesDay(item.at, day) &&
    [item.id, item.actor, item.objectId, item.objectName, item.action, item.actionLabel, item.taskId || '']
      .some((value) => displayText(state, value).toLowerCase().includes(term) || mapAppText(state, value).toLowerCase().includes(term)));
  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const locator = entry && auditObjectPath(state, entry);

  function filter(setValue: (value: string) => void) {
    return (value: string) => { setValue(value); setPage(1); };
  }

  async function copyObject(item: AuditEntry) {
    try {
      await navigator.clipboard.writeText(auditObjectIdText(state, item));
      notify('已复制对象编号。', 'ok');
    } catch {
      notify('无法写入剪贴板，请直接选择并复制对象编号。', 'err');
    }
  }

  return <div className="v3-page" data-testid="page-P21">
    <PageHeader title="操作日志" subtitle="查询模拟时钟下的操作记录。变更详情按脱敏口径展示，旧 appId 统一按部门展示。" actions={<Tag>只读</Tag>} />
    <section className="v3-card"><div className="v3-card-b">
      <FilterBar>
        <Search label="搜索对象、动作或任务号" value={search} onChange={filter(setSearch)} />
        <Select label="操作人" value={actor} onChange={filter(setActor)} options={actorOptions} empty="全部操作人" />
        <Select label="对象类型" value={type} onChange={filter(setType)} options={typeOptions} empty="全部对象类型" />
        <Select label="操作动作" value={action} onChange={filter(setAction)} options={[...actionOptions]} empty="全部动作" />
        <Select label="操作结果" value={result} onChange={filter(setResult)} options={ [['ok', '成功'], ['fail', '失败']] } empty="全部结果" />
        <DayFilter value={day} onChange={filter(setDay)} />
        {object && <button className="v3-btn" onClick={() => navigate('/system/audit', { replace: true })}>清除对象筛选 · {redactText(objectMapped)} ×</button>}
      </FilterBar>
      {visible.length ? <>
        <Table headers={['动作', '操作人', '记录时间', '对象', '结果', '任务号']}>
          {visible.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((item) => <tr key={item.id} data-testid="audit-row">
            <td><button className="v3-btn sm" onClick={() => setSelected(item.id)}>{displayText(state, item.actionLabel)}</button>
              <div className="v3-help">{item.id}</div></td>
            <td>{displayText(state, item.actor)}</td><td>{dateTime(item.at)}</td>
            <td>{auditObjectText(state, item)}</td>
            <td><Tag tone={item.result === 'ok' ? 'ok' : 'err'}>{item.result === 'ok' ? '成功' : '失败'}</Tag></td>
            <td className="mono">{item.taskId || '—'}</td>
          </tr>)}
        </Table>
        <Pagination page={currentPage} totalPages={totalPages} onChange={setPage} total={visible.length} />
      </> : <EmptyState icon="clipboard" title={object || records.length ? '没有符合筛选条件的日志' : '暂无操作日志'}
        desc={object || records.length ? '调整筛选条件后重试。' : '设置变更、故障处理及失败操作将在这里留下记录。'} />}
    </div></section>
    {entry && <Drawer open testId="audit-detail" title={displayText(state, entry.actionLabel)} subtitle={entry.id} onClose={() => setSelected('')}>
      <KeyValue items={[
        { label: '操作人', value: displayText(state, entry.actor) },
        { label: '操作身份', value: displayText(state, entry.actorRole) },
        { label: '记录时间（模拟时钟）', value: dateTime(entry.at) },
        { label: '结果', value: <Tag tone={entry.result === 'ok' ? 'ok' : 'err'}>{entry.result === 'ok' ? '成功' : '失败'}</Tag> },
        { label: '对象', value: auditObjectText(state, entry) },
        { label: '对象编号', value: auditObjectIdText(state, entry) },
        { label: '任务号', value: entry.taskId || '—' },
        { label: '动作编码', value: redactText(entry.action) },
      ]} />
      {entry.result === 'fail' && <p className="v3-error-text">失败原因 · {entry.reason ? displayText(state, entry.reason) : '未记录原因'}</p>}
      <div className="v3-form-actions">
        {entry.objectId && <button className="v3-btn" data-testid="btn-copy-audit-object" onClick={() => void copyObject(entry)}>复制对象编号</button>}
        {locator && <button className="v3-btn" onClick={() => navigate(locator)}>查看关联对象</button>}
      </div>
      <div className="v3-grid-2">
        {[['变更前', entry.before], ['变更后', entry.after]].map(([label, value]) => <section key={String(label)} className="v3-card">
          <div className="v3-card-h"><span className="v3-card-title">{String(label)}</span></div>
          <div className="v3-card-b"><pre className="v3-mono" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}>{snapshotText(state, value)}</pre></div>
        </section>)}
      </div>
    </Drawer>}
  </div>;
}