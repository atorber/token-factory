import { useState } from 'react';
import type { PageProps } from '../../contract';
import { fmtInt } from '../../format';
import { useV3Store, deptForAppId, deptOfGrant } from '../../mock';
import { parseMs } from '../../mock/time';
import type { AlertRecord, V3State } from '../../mock/types';
import { AlertBar, ConfirmDialog, Drawer, EmptyState, FilterBar, KeyValue, PageHeader, Tag } from '../../shell/ui';
import { dateTime, DayFilter, matchesDay, objectLabel, objectPath, Select, Table } from './shared';

const levels = { critical: '严重', warning: '警告', info: '提示' };
const levelTones = { critical: 'err', warning: 'warn', info: 'info' } as const;
const types: Record<AlertRecord['type'], string> = {
  node_fault: '节点／产线故障', endpoint: '端点异常', gap: '保障缺口', lease: '租期临近',
  baseline: '基线失效', borrow_reclaim: '借用回收', task: '任务异常', system: '系统告警',
};
const statuses = { open: '待确认', ack: '已确认', recovered: '已恢复', closed: '已关闭' };
const statusTones = { open: 'warn', ack: 'info', recovered: 'ok', closed: 'ghost' } as const;
const taskStatuses = { pending: '待执行', running: '进行中', success: '成功', failed: '失败' };

function alertStatus(alert: AlertRecord) {
  if (alert.status === 'closed') return 'closed';
  return alert.recoveredAt ? 'recovered' : alert.status;
}

/** 告警对象展示：旧 app 对象映射为部门，授权对象展示部门与服务，不暴露旧应用名。 */
/** 列表/详情文本映射：旧应用名与 appId 统一按部门展示，旧入口措辞改为部门口径。 */
function alertText(state: V3State, text?: string | null): string {
  if (!text) return '—';
  let out = text;
  for (const app of state.apps) {
    const dept = app.dept || deptForAppId(app.id, state.apps);
    if (app.name) out = out.split(app.name).join(dept);
  }
  out = out.replace(/\b(A\d{2,})\b/g, (m) => deptForAppId(m, state.apps));
  return out
    .replace(/应用负责人/g, '部门负责人')
    .replace(/业务应用|授权应用|应用授权|应用 Key/g, '部门')
    .replace(/API Key/g, '调用凭证')
    .replace(/应用/g, '部门');
}

function objectText(state: V3State, type: string, id: string): string {
  if (type === 'app') return '已迁移部门 · ' + deptForAppId(id, state.apps);
  if (type === 'grant') {
    const g = state.grants.find((item) => item.id === id);
    if (g) return '部门授权 · ' + deptOfGrant(g, state.apps) + (g.serviceId ? ' · ' + g.serviceId : '');
  }
  return objectLabel(type) + ' · ' + id;
}

export function AlertsPage(props: PageProps) {
  const { scenario, identityEpoch } = useV3Store();
  return <AlertsView key={scenario + ':' + identityEpoch + ':' + (props.query.get('id') || '')} {...props} />;
}

function AlertsView({ navigate, query }: PageProps) {
  const { state } = useV3Store();
  const [level, setLevel] = useState('');
  const [resource, setResource] = useState('');
  const [status, setStatus] = useState('');
  const [day, setDay] = useState('');
  const [selected, setSelected] = useState(query.get('id') || '');
  const alert = state.alerts.find((item) => item.id === selected || item.code === selected);
  const resources = new Map(state.alerts.map((item) => [
    item.resourceType + ':' + item.resourceId, objectText(state, item.resourceType, item.resourceId),
  ]));
  const alerts = state.alerts.slice().reverse().sort((a, b) => parseMs(b.createdAt) - parseMs(a.createdAt)).filter((item) =>
    (!level || item.level === level) && (!resource || resource === item.resourceType + ':' + item.resourceId) &&
    (!status || alertStatus(item) === status) && matchesDay(item.createdAt, day));
  const counts = state.alerts.reduce((out, item) => {
    out[alertStatus(item)]++;
    return out;
  }, { open: 0, ack: 0, recovered: 0, closed: 0 });

  return <div className="v3-page" data-testid="page-P20">
    <PageHeader title="告警中心" subtitle="检查异常影响，定位相关对象并复检恢复。" actions={
      <Tag tone={counts.open + counts.ack ? 'warn' : 'ok'} dot>风险仍在 {counts.open + counts.ack}</Tag>} />
    <section className="v3-card"><div className="v3-card-b">
      <FilterBar>
        <Select label="告警等级" value={level} onChange={setLevel} options={Object.entries(levels)} empty="全部等级" />
        <Select label="告警资源" value={resource} onChange={setResource} options={[...resources]} empty="全部资源" />
        <Select label="告警状态" value={status} onChange={setStatus} options={Object.entries(statuses)} empty="全部状态" />
        <DayFilter value={day} onChange={setDay} />
      </FilterBar>
      {alerts.length ? <Table headers={['告警', '等级', '类型', '对象', '发生时间', '状态']}>
        {alerts.map((item) => {
          const current = alertStatus(item);
          return <tr key={item.id} data-testid="alert-row">
            <td><button className="v3-btn sm" data-testid={item.code ? 'alert-' + item.code : undefined} onClick={() => setSelected(item.id)}>{alertText(state, item.title)}</button>
              <div className="v3-help">{item.id}</div></td>
            <td><Tag tone={levelTones[item.level]} dot>{levels[item.level]}</Tag></td>
            <td>{types[item.type]}</td><td>{objectText(state, item.resourceType, item.resourceId)}</td>
            <td>{dateTime(item.createdAt)}</td><td><Tag tone={statusTones[current]}>{statuses[current]}</Tag></td>
          </tr>;
        })}
      </Table> : state.alerts.length ? <EmptyState icon="bell" title="没有符合筛选条件的告警" desc="调整等级、资源、状态或日期后重试。" />
        : <EmptyState icon="bell" title="当前没有告警" desc="可在顶栏演示控制中注入 L02 故障，也可使用端点失效等演示开关触发告警。" />}
    </div></section>
    {alert && <AlertDetail key={alert.id} alert={alert} navigate={navigate} onClose={() => setSelected('')} />}
  </div>;
}

function AlertDetail({ alert, navigate, onClose }: { alert: AlertRecord; navigate: PageProps['navigate']; onClose: () => void }) {
  const { state, actions, selectors } = useV3Store();
  const [message, setMessage] = useState<{ tone: 'err' | 'warn' | 'ok'; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const impact = selectors.computeAlertImpact(state, alert);
  const service = state.services.find((item) => item.id === impact.serviceId);
  const task = state.tasks.find((item) => item.id === alert.taskId);
  const ledgerPath = impact.serviceId ? '/capacity/ledger?service=' + encodeURIComponent(impact.serviceId) : undefined;
  const locator = alert.type === 'gap' || alert.type === 'borrow_reclaim' ? ledgerPath :
    alert.type === 'baseline' && alert.resourceType === 'recipe' ? objectPath('recipe', alert.resourceId) :
    alert.type === 'baseline' ? objectPath('baseline', alert.resourceId) :
    alert.resourceType === 'config' ? (alert.resourceId === 'weightUnreachable' ? '/models/repository' : '/production-line/lines') :
    objectPath(alert.resourceType, alert.resourceId);
  const status = alertStatus(alert);
  const closed = status === 'closed';

  function recheck() {
    if (!alert.recoveredAt && alert.type === 'lease') {
      setMessage({ tone: 'warn', text: '租约仍需处理。请在算力池确认续租或迁移结果。' });
      return;
    }
    if (!alert.recoveredAt && alert.type === 'baseline') {
      const recipeId = alert.resourceType === 'recipe' ? alert.resourceId :
        state.baselines.find((item) => item.id === alert.resourceId)?.recipeId;
      if (!state.baselines.some((item) => item.recipeId === recipeId && item.status === 'published')) {
        setMessage({ tone: 'warn', text: '仍无已发布的 QA 基线，请完成发布后复检。' });
        return;
      }
    }
    if (alert.resourceType === 'config' &&
        ((alert.resourceId === 'warmupFail' && state.faults.warmupFail) ||
         (alert.resourceId === 'weightUnreachable' && state.faults.weightUnreachable))) {
      setMessage({ tone: 'warn', text: '演示开关仍在生效，请先在顶栏演示控制中恢复。' });
      return;
    }
    if (!alert.recoveredAt && alert.type === 'task' &&
        (state.faults.warmupFail || state.faults.weightUnreachable ||
         state.lines.some((line) => line.id === alert.resourceId &&
           (line.failure?.taskId === alert.taskId || line.pendingScale?.taskId === alert.taskId)))) {
      setMessage({ tone: 'warn', text: '演示故障或失败占用仍需处理，请在产线清理后复检。' });
      return;
    }
    const result = actions.recheckAlert({ alertId: alert.id });
    if (result.ok && result.data) {
      setMessage({ tone: result.data.recovered ? 'ok' : 'warn', text: result.data.message });
    } else {
      setMessage({ tone: 'err', text: result.error || '复检失败' });
    }
  }

  return <>
    <Drawer open title={alertText(state, alert.title)} subtitle={alert.id + (alert.code ? ' · ' + alert.code : '')}
      onClose={() => confirm ? setConfirm(false) : onClose()}>
      <div className="v3-btn-row"><Tag tone={levelTones[alert.level]}>{levels[alert.level]}</Tag>
        <Tag tone={statusTones[status]}>{statuses[status]}</Tag></div>
      <p>{alertText(state, alert.desc)}</p>
      {status === 'ack' && <AlertBar tone="warn">告警已确认，风险仍在。请处理故障并复检。</AlertBar>}
      {message && <div role="status"><AlertBar tone={message.tone}>{message.text}</AlertBar></div>}
      <KeyValue items={[
        { label: '告警对象', value: objectText(state, alert.resourceType, alert.resourceId) },
        { label: '发生时间', value: dateTime(alert.createdAt) },
        { label: '确认时间', value: dateTime(alert.ackedAt) },
        { label: '确认人', value: alert.ackedBy || '—' },
        { label: '恢复时间', value: dateTime(alert.recoveredAt) },
        { label: '关闭时间', value: dateTime(alert.closedAt) },
      ]} />
      <h3>当前影响</h3>
      <KeyValue cols={1} items={[
        { label: '受影响服务', value: service ? service.id + ' · ' + service.displayName : impact.serviceId || '—' },
        { label: '当前保障缺口（输入 / 输出 Token/s）', value: impact.serviceId ? fmtInt(impact.gapInput) + ' / ' + fmtInt(impact.gapOutput) : '—' },
        { label: '受影响部门', value: [...new Set(impact.affectedDepts)].join('、') || '—' },
      ]} />
      {impact.note && <p className="v3-muted">{alertText(state, impact.note)}</p>}
      {alert.taskId && <>
        <h3>关联任务</h3>
        <KeyValue cols={1} items={[
          { label: '任务号', value: alert.taskId },
          { label: '任务', value: task ? task.title + ' · ' + taskStatuses[task.status] : '—' },
          ...(task?.steps.map((step) => ({ label: step.name, value: taskStatuses[step.status] })) || []),
        ]} />
      </>}
      <div className="v3-form-actions">
        {locator && <button className="v3-btn" data-testid="btn-locate-alert" onClick={() => navigate(locator)}>定位处理</button>}
        {ledgerPath && ledgerPath !== locator && <button className="v3-btn" onClick={() => navigate(ledgerPath)}>查看产能台账</button>}
        {service && objectPath('service', service.id) !== locator &&
          <button className="v3-btn" onClick={() => navigate('/services/bindings?id=' + encodeURIComponent(service.id))}>查看模型服务</button>}
      </div>
      {!closed && <>
        <div className="v3-form-actions">
          <button className="v3-btn" data-testid="btn-ack-alert" disabled={status !== 'open'} onClick={() => {
            const result = actions.ackAlert({ alertId: alert.id });
            setMessage(result.ok ? null : { tone: 'err', text: result.error || '确认失败' });
          }}>确认告警</button>
          <button className="v3-btn" data-testid="btn-recheck-alert" onClick={recheck}>复检</button>
          <button className="v3-btn primary" data-testid="btn-close-alert" disabled={!alert.recoveredAt} onClick={() => setConfirm(true)}>关闭告警</button>
        </div>
        {!alert.recoveredAt && <p className="v3-help">异常恢复后才可关闭告警。</p>}
      </>}
    </Drawer>
    <ConfirmDialog open={confirm} title="关闭告警" impact="关闭后从待处理队列移除，仍可按已关闭状态查询历史。"
      onCancel={() => setConfirm(false)} onConfirm={() => {
        const result = actions.closeAlert({ alertId: alert.id });
        setConfirm(false);
        setMessage({ tone: result.ok ? 'ok' : 'err', text: result.ok ? '告警已关闭。' : result.error || '关闭失败' });
      }}>{alertText(state, alert.title)}</ConfirmDialog>
  </>;
}
