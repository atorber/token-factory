
import { useState } from 'react';
import { Btn, Panel } from '../../components/ui';
import { computeActions as a, computeSelectors as x } from '../../mock/compute';
import { useV4Store } from '../../mock/store';
import type { Group } from '../../mock/types';
import { Detail, Details, distinct, Filter, Grid, input, option, Page, select, split, useActions, type Values } from './DomainUI';
import { Impact } from './NodeDetail';

function policyFields(g?: Group) {
  return [input('purpose', '用途', g?.purpose || '推理生产'), input('allowedRoles', '允许角色（逗号分隔）', g?.allowedRoles.join(',') || '混合,P,D'),
    select('isolation', '额外隔离要求', ['启用', '关闭'], g?.isolation ? '启用' : '关闭'),
    input('schedulingConditions', '拓扑与调度要求', g?.schedulingConditions, false)];
}
function policy(v: Values) {
  return { purpose: v.purpose, allowedRoles: split(v.allowedRoles) as Group['allowedRoles'], isolation: v.isolation === '启用', schedulingConditions: v.schedulingConditions };
}
export default function P05Page() {
  const s = useV4Store();
  const [cluster, setCluster] = useState('');
  const [purpose, setPurpose] = useState('');
  const [id, setId] = useState('');
  const g = s.groups.find((item) => item.id === id);
  const action = useActions();
  const clusters = s.clusters.map((c) => option(c.id, c.code + ' · ' + c.name));
  const linked = (group: Group) => s.productionLines.filter((l) => l.groupIds.includes(group.id) || group.linkedLineIds.includes(l.id));
  const nodes = (group: Group) => s.nodes.filter((n) => n.groupId === group.id);
  return <Page id="P05" title="资源组" description="在同一集群内划分整机，管理角色准入与资源策略。" actions={action.button('创建资源组', {
    fields: (v) => [input('code', '资源组编码', s.groups.length ? '' : 'G01'), input('name', '资源组名称'),
      select('clusterId', '集群', clusters, s.clusters[0]?.id),
      select('nodeIds', '节点（可多选）', s.nodes.filter((n) => n.clusterId).map((n) => {
        const reason = n.clusterId !== (v.clusterId || s.clusters[0]?.id) ? '其他集群' : n.groupId ? '已在组 ' + n.groupId : n.usage !== '空闲' ? n.usage + ' ' + (n.lineId || '') : '';
        return option(n.id, n.code + (reason ? ' · ' + reason : ''), !!reason);
      }), '', false, true), ...policyFields()],
    onChange: (v, k) => k === 'clusterId' ? { ...v, nodeIds: '' } : v,
    submit: (v) => a.createGroup({ code: v.code, name: v.name, clusterId: v.clusterId, nodeIds: split(v.nodeIds), ...policy(v) }),
  }, !s.clusters.length, true)}>
    <Panel title="资源组列表">
      {!s.groups.length && <p>从零建厂 · 在 K01 建立 G01，选择已接管的 H800 整机。</p>}
      <div className="cm-filters"><Filter label="集群" value={cluster} options={clusters} change={setCluster} />
        <Filter label="用途" value={purpose} options={distinct(s.groups.map((item) => item.purpose))} change={setPurpose} /></div>
      <Grid headers={['资源组', '集群', '用途', '空闲 / 占用', '允许角色', '资源策略', '生产线']} rows={x.filteredGroups(s, cluster, purpose).map((item) => [
        <Btn variant="ghost" size="sm" onClick={() => setId(item.id)}>{item.code} · {item.name}</Btn>, item.clusterId, item.purpose,
        nodes(item).filter((n) => n.usage === '空闲').length + ' / ' + nodes(item).filter((n) => x.nodeImpact(s, n).lines.length > 0 || n.usage === '已占用').length,
        item.allowedRoles.join(' / '), ['整机独占', item.isolation ? '额外隔离' : '', item.schedulingConditions].filter(Boolean).join(' · '),
        linked(item).map((l) => l.code + ' · ' + l.health).join('、') || '—',
      ])} />
    </Panel>
    {g && <Detail title={g.code + ' · ' + g.name} close={() => setId('')}>
      <Details entries={[[ '集群', g.clusterId ], ['用途', g.purpose], ['角色', g.allowedRoles.join(' / ')],
        ['策略', g.schedulingConditions || '整机独占'], ['隔离', g.isolation ? '启用' : '关闭']]} />
      <div className="cm-buttons">
        {action.button('修改策略', { fields: policyFields(g), submit: (v) => a.updateGroupPolicy(g.id, policy(v)) })}
        {action.button('整机调入', { fields: [select('nodeId', '同集群节点', s.nodes.filter((n) => n.clusterId === g.clusterId && n.groupId !== g.id)
          .map((n) => {
            const lines = x.nodeImpact(s, n).lines.map((l) => l.code).join('、');
            const reason = n.groupId ? '已在组 ' + n.groupId : n.usage !== '空闲' || lines ? '占用' + (lines ? ' · ' + lines : '') : '';
            return option(n.id, n.code + ' · ' + (reason || '未分组 · 空闲'), !!reason);
          }))],
          preview: (v) => { const n = s.nodes.find((item) => item.id === v.nodeId); return n ? <Impact state={s} node={n} /> : null; },
          submit: (v) => a.moveNodeToGroup(v.nodeId, g.id) })}
      </div>
      <Grid headers={['节点', '机型', '健康', '使用与生产线', '操作']} rows={nodes(g).map((n) => [
        n.code, n.nodeModel, x.nodeHealth(s, n), [n.usage, ...x.nodeImpact(s, n).lines.map((l) => l.code)].join(' · '),
        action.button('移出 ' + n.code, { preview: <Impact state={s} node={n} />, submit: () => a.moveNodeToGroup(n.id, null) }),
      ])} />
    </Detail>}
    {action.modal}
  </Page>;
}
