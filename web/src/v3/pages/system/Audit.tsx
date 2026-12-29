import { useState } from 'react';
import type { PageProps } from '../../contract';
import { useV3Store } from '../../mock';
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

function snapshotText(value: unknown) {
  return value == null ? '—' : JSON.stringify(redactSnapshot(value), null, 2);
}

function auditObjectPath(state: V3State, entry: AuditEntry) {
  if (entry.objectType === 'grant') {
    const grant = state.grants.find((item) => item.id === entry.objectId);
    return grant ? objectPath('app', grant.appId) : undefined;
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
  const actorOptions = [...new Set(records.map((item) => item.actor))].map((name): [string, string] => [name, redactText(name)]);
  const typeOptions = [...new Set(records.map((item) => item.objectType))].map((key): [string, string] => [key, objectLabel(key)]);
  const actionOptions = new Map(records.map((item) => [item.action, redactText(item.actionLabel)]));
  const term = search.trim().toLowerCase();
  const visible = records.filter((item) =>
    (!object || item.objectId === object) && (!actor || item.actor === actor) && (!type || item.objectType === type) &&
    (!action || item.action === action) && (!result || item.result === result) && matchesDay(item.at, day) &&
    [item.id, item.actor, item.objectId, item.objectName, item.action, item.actionLabel, item.taskId || '']
      .some((value) => redactText(value).toLowerCase().includes(term)));
  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const locator = entry && auditObjectPath(state, entry);

  function filter(setValue: (value: string) => void) {
    return (value: string) => { setValue(value); setPage(1); };
  }

  async function copyObject(item: AuditEntry) {
    try {
      await navigator.clipboard.writeText(redactText(item.objectId));
      notify('已复制对象编号。', 'ok');
    } catch {
      notify('无法写入剪贴板，请直接选择并复制对象编号。', 'err');
    }
  }

  return <div className="v3-page" data-testid="page-P21">
    <PageHeader title="操作日志" subtitle="查询模拟时钟下的操作记录。变更详情按脱敏口径展示。" actions={<Tag>只读</Tag>} />
    <section className="v3-card"><div className="v3-card-b">
      <FilterBar>
        <Search label="搜索对象、动作或任务号" value={search} onChange={filter(setSearch)} />
        <Select label="操作人" value={actor} onChange={filter(setActor)} options={actorOptions} empty="全部操作人" />
        <Select label="对象类型" value={type} onChange={filter(setType)} options={typeOptions} empty="全部对象类型" />
        <Select label="操作动作" value={action} onChange={filter(setAction)} options={[...actionOptions]} empty="全部动作" />
        <Select label="操作结果" value={result} onChange={filter(setResult)} options={ [['ok', '成功'], ['fail', '失败']] } empty="全部结果" />
        <DayFilter value={day} onChange={filter(setDay)} />
        {object && <button className="v3-btn" onClick={() => navigate('/system/audit', { replace: true })}>清除对象筛选 · {redactText(object)} ×</button>}
      </FilterBar>
      {visible.length ? <>
        <Table headers={['动作', '操作人', '记录时间', '对象', '结果', '任务号']}>
          {visible.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((item) => <tr key={item.id} data-testid="audit-row">
            <td><button className="v3-btn sm" onClick={() => setSelected(item.id)}>{redactText(item.actionLabel)}</button>
              <div className="v3-help">{item.id}</div></td>
            <td>{redactText(item.actor)}</td><td>{dateTime(item.at)}</td>
            <td>{objectLabel(item.objectType)} · {redactText(item.objectName || item.objectId || '—')}</td>
            <td><Tag tone={item.result === 'ok' ? 'ok' : 'err'}>{item.result === 'ok' ? '成功' : '失败'}</Tag></td>
            <td className="mono">{item.taskId || '—'}</td>
          </tr>)}
        </Table>
        <Pagination page={currentPage} totalPages={totalPages} onChange={setPage} total={visible.length} />
      </> : <EmptyState icon="clipboard" title={object || records.length ? '没有符合筛选条件的日志' : '暂无操作日志'}
        desc={object || records.length ? '调整筛选条件后重试。' : '设置变更、故障处理及失败操作将在这里留下记录。'} />}
    </div></section>
    {entry && <Drawer open testId="audit-detail" title={redactText(entry.actionLabel)} subtitle={entry.id} onClose={() => setSelected('')}>
      <KeyValue items={[
        { label: '操作人', value: redactText(entry.actor) },
        { label: '操作身份', value: redactText(entry.actorRole) },
        { label: '记录时间（模拟时钟）', value: dateTime(entry.at) },
        { label: '结果', value: <Tag tone={entry.result === 'ok' ? 'ok' : 'err'}>{entry.result === 'ok' ? '成功' : '失败'}</Tag> },
        { label: '对象', value: objectLabel(entry.objectType) + ' · ' + redactText(entry.objectName || entry.objectId || '—') },
        { label: '对象编号', value: redactText(entry.objectId || '—') },
        { label: '任务号', value: entry.taskId || '—' },
        { label: '动作编码', value: redactText(entry.action) },
      ]} />
      {entry.result === 'fail' && <p className="v3-error-text">失败原因 · {entry.reason ? redactText(entry.reason) : '未记录原因'}</p>}
      <div className="v3-form-actions">
        {entry.objectId && <button className="v3-btn" data-testid="btn-copy-audit-object" onClick={() => void copyObject(entry)}>复制对象编号</button>}
        {locator && <button className="v3-btn" onClick={() => navigate(locator)}>查看关联对象</button>}
      </div>
      <div className="v3-grid-2">
        {[['变更前', entry.before], ['变更后', entry.after]].map(([label, value]) => <section key={String(label)} className="v3-card">
          <div className="v3-card-h"><span className="v3-card-title">{String(label)}</span></div>
          <div className="v3-card-b"><pre className="v3-mono" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}>{snapshotText(value)}</pre></div>
        </section>)}
      </div>
    </Drawer>}
  </div>;
}
