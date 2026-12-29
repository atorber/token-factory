import { useState } from 'react';
import { Btn, EmptyState, Field, Modal, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { fmtClock } from '../../format';
import { getRole, useV4Store } from '../../mock/store';
import { auditResult, canUseSystem, systemSelectors } from '../../mock/system';
import type { AuditLog, V4State } from '../../mock/types';
import { ROLE_LABEL, ROLE_LIST, type Role } from '../../permissions';
import { navigate } from '../../router';
import { Details } from './details';

const objectLabels: Record<string, string> = {
  system: '系统', settings: '工厂设置', user: '用户', factory: '工厂', clock: '模拟时钟',
  center: '算力中心', node: '节点', card: '加速卡', pool: '算力池', cluster: '集群', group: '资源组',
  model: '模型', weight: '权重', image: '镜像', recipe: '生产配方', qaRecord: 'QA 评测',
  qaBaseline: 'QA 标准基线', productLine: '产品线', productionLine: '生产线', customer: '客户',
  demand: '生产需求', reservation: '保障预留', policy: '调度策略', gateway: '推理网关',
  request: '请求', alert: '告警', alertRule: '告警规则', fault: '故障',
};

function objectName(log: AuditLog): string {
  const labels = [objectLabels[log.objectType] ?? log.objectType];
  if (log.objectName && log.objectName !== log.objectId) labels.push(log.objectName);
  if (log.objectId !== '—') labels.push(log.objectId);
  return labels.join(' · ');
}

function AuditDetails({ log, close }: { log: AuditLog; close: () => void }) {
  return (
    <Modal open title="操作详情" onClose={close} testId="audit-detail" width={680} footer={<Btn onClick={close}>关闭</Btn>}>
      <Details fields={[
        ['操作时间', fmtClock(log.at)], ['人员', `${log.actorName} · ${ROLE_LABEL[log.role]}`],
        ['对象', objectName(log)], ['动作', log.action], ['结果', <StatusBadge status={auditResult(log)} />],
        ['关联任务', log.taskId], ['操作理由', log.reason],
        ['变更前', log.before], ['变更后', log.after],
        ...(auditResult(log) === '失败' ? [['失败原因', log.result.replace(/^失败[：:]?\s*/, '') || '未记录失败原因']] as const : []),
      ]} />
    </Modal>
  );
}

function AuditList({ state, role }: { state: V4State; role: Role }) {
  const [filters, setFilters] = useState<Parameters<typeof systemSelectors.auditLogsForRole>[2]>({});
  const [selected, setSelected] = useState<AuditLog>();
  const all = systemSelectors.auditLogsForRole(state, role);
  const rows = systemSelectors.auditLogsForRole(state, role, filters);
  const detail = selected && all.find((log) => log.id === selected.id && log.at === selected.at && log.actorId === selected.actorId);
  const filtering = Object.values(filters ?? {}).some(Boolean);
  const filterOptions = [
    ['role', '角色', ROLE_LIST.map((role) => [role, ROLE_LABEL[role]])],
    ['objectType', '对象', [...new Set(all.map((log) => log.objectType))].sort().map((type) => [type, objectLabels[type] ?? type])],
    ['action', '动作', [...new Set(all.map((log) => log.action))].sort().map((action) => [action, action])],
    ['result', '结果', [['成功', '成功'], ['失败', '失败']]],
  ] as const;

  return <>
    <Panel title="筛选">
      <div className="v4-system-controls">
        {filterOptions.map(([key, label, options]) => (
          <Field key={key} label={label} htmlFor={`audit-${key}`}>
            <select className="v4-select" id={`audit-${key}`} value={filters?.[key] ?? ''}
              onChange={(event) => setFilters({ ...filters, [key]: event.target.value })}>
              <option value="">全部</option>
              {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </Field>
        ))}
        <Btn onClick={() => setFilters({})} disabled={!filtering}>重置筛选</Btn>
      </div>
    </Panel>
    <Panel title="操作记录" description={`${rows.length} 条记录 · 北京时间`}>
      {rows.length > 0 ? <div className="v4-system-table" tabIndex={0} role="region" aria-label="操作日志列表">
        <table className="v4-table">
          <thead><tr>{['操作时间', '人员', '对象', '动作', '结果', '关联任务', '详情'].map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{rows.map((log) => <tr key={log.id} data-audit-id={log.id}>
            <td>{fmtClock(log.at)}</td>
            <td>{log.actorName}<br /><span className="v4-muted">{ROLE_LABEL[log.role]}</span></td>
            <td>{objectName(log)}</td><td>{log.action}</td><td><StatusBadge status={auditResult(log)} /></td><td>{log.taskId ?? '—'}</td>
            <td><Btn size="sm" variant="ghost" onClick={() => setSelected(log)}>查看</Btn></td>
          </tr>)}</tbody>
        </table>
      </div> : <EmptyState
        title={filtering ? '没有匹配的操作日志' : '当前范围内暂无操作日志'}
        description={filtering ? '清除筛选后可查看当前范围内的全部记录。' : '执行有权限的业务操作后，可在此查看记录。'}
        action={filtering ? <Btn onClick={() => setFilters({})}>重置筛选</Btn> :
          <Btn onClick={() => navigate(role === 'admin' ? '/system/factory' : '/overview')}>{role === 'admin' ? '前往工厂设置' : '返回生产总览'}</Btn>}
      />}
    </Panel>
    {detail && <AuditDetails log={detail} close={() => setSelected(undefined)} />}
  </>;
}

export default function P31Page() {
  const state = useV4Store();
  const role = getRole();
  const allowed = canUseSystem(state, role, 'view:audit');
  return (
    <div className="v4-page" data-testid="page-P31">
      <PageHeader title="操作日志" description={allowed ? (role === 'admin' ? '查看当前工厂的操作记录。' : '查看本人的操作记录。') : undefined} />
      {allowed ? <AuditList key={`${state.scenario}:${role}`} state={state} role={role} /> :
        <Panel><EmptyState title="无权限访问" description="需要当前工厂的可用管理员或操作员身份。" /></Panel>}
    </div>
  );
}
