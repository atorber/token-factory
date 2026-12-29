
import { useState } from 'react';
import { Btn, Panel, StatusBadge } from '../../components/ui';
import { computeActions as a, computeSelectors as x } from '../../mock/compute';
import { useV4Store } from '../../mock/store';
import { Detail, Grid, input, option, Page, select, split, time, useActions } from './DomainUI';
import { Impact, NodeMonitor } from './NodeDetail';

export default function P04Page() {
  const s = useV4Store();
  const [id, setId] = useState('');
  const c = s.clusters.find((item) => item.id === id);
  const action = useActions();
  const members = (cluster: string) => s.nodes.filter((n) => n.clusterId === cluster);
  const lines = (cluster: string) => s.productionLines.filter((l) => l.clusterId === cluster);
  function choices(model: string, clusterId = '') {
    return s.nodes.map((n) => {
      const lines = x.nodeImpact(s, n).lines.map((l) => l.code).join('、');
      const reason = n.nodeModel !== model ? '异构机型 ' + n.nodeModel : n.clusterId ? (n.clusterId === clusterId ? '已在集群' : '已入群 ' + n.clusterId) :
        n.takeoverStatus !== '已接管' ? '尚未接管' : x.nodeHealth(s, n) !== '健康' ? '需健康复检' :
        n.usage !== '空闲' || lines ? '占用' + (lines ? ' · ' + lines : '') : '';
      return option(n.id, n.code + (reason ? ' · ' + reason : ''), !!reason);
    });
  }
  return <Page id="P04" title="计算集群" description="同机型整机构建独立 Kubernetes 集群。" actions={action.button('创建集群', {
    fields: (v) => [input('code', '集群编码', s.clusters.length ? '' : 'K01'), input('name', '名称'),
      select('nodeModel', '机型', s.catalog.machineModels.map((m) => m.model), 'H800'),
      select('nodeIds', '成员（可多选）', choices(v.nodeModel || 'H800'), '', true, true)],
    onChange: (v, key) => key === 'nodeModel' ? { ...v, nodeIds: '' } : v,
    submit: (v) => a.createCluster({ code: v.code, name: v.name, nodeModel: v.nodeModel, nodeIds: split(v.nodeIds) }),
  }, !s.factory, true)}>
    <Panel title="集群列表">
      {!s.clusters.length && <p>从零建厂 · 接管 NV01、NV02 后，用两台 H800 创建 K01，再划入资源组。</p>}
      <Grid headers={['集群', '机型', '节点总数 / 健康', '未分组', '实例', '生产线', '状态']} rows={s.clusters.map((item) => [
        <Btn size="sm" variant="ghost" onClick={() => setId(item.id)}>{item.code} · {item.name}</Btn>, item.nodeModel,
        item.nodeIds.length + ' / ' + members(item.id).filter((n) => x.nodeHealth(s, n) === '健康').length,
        members(item.id).filter((n) => !n.groupId).length,
        s.instances.filter((i) => item.nodeIds.includes(i.nodeId) && i.status !== '已停止').length,
        lines(item.id).map((l) => l.code + ' ' + l.health).join('、') || '—', <StatusBadge status={item.status} />,
      ])} />
    </Panel>
    {c && <Detail title={c.code + ' · ' + c.name} close={() => setId('')}>
      <div className="cm-buttons">
        {action.button(c.status === '初始化失败' ? '重试初始化' : '初始化', { submit: () => a.initializeCluster(c.id) })}
        {action.button('增加成员', { fields: [select('nodeId', '节点', choices(c.nodeModel, c.id))], submit: (v) => a.addClusterMember(c.id, v.nodeId) })}
        {action.button('移除集群', { preview: <>{members(c.id).map((n) => <Impact key={n.id} state={s} node={n} />)}</>, submit: () => { a.removeCluster(c.id); setId(''); } })}
      </div>
      <h3>成员</h3><Grid headers={['节点', '健康', '资源组', '使用', '操作']} rows={members(c.id).map((n) => [
        n.code, <StatusBadge status={x.nodeHealth(s, n)} />, n.groupId, n.usage,
        action.button('移除 ' + n.code, { preview: <Impact state={s} node={n} />, submit: () => a.removeClusterMember(c.id, n.id) }),
      ])} />
      <h3>资源组</h3><Grid headers={['组', '用途', '节点']} rows={s.groups.filter((g) => g.clusterId === c.id).map((g) => [g.code + ' · ' + g.name, g.purpose, g.nodeIds.join('、')])} />
      <h3>生产线</h3><Grid headers={['生产线', '健康', '实例']} rows={lines(c.id).map((l) => [l.code, l.health, l.runningInstances])} />
      <h3>监控采样</h3><NodeMonitor state={s} ids={c.nodeIds} />
      <h3>集群事件</h3><Grid headers={['时间', '任务', '结果']} rows={(c.tasks ?? []).map((t) => [time(t.at), t.name, t.status])} />
      <h3>关联故障</h3><Grid headers={['时间', '对象', '原因']} rows={s.faults.filter((f) =>
        c.nodeIds.includes(f.targetId) || lines(c.id).some((l) => l.id === f.targetId) ||
        s.cards.some((card) => card.id === f.targetId && c.nodeIds.includes(card.nodeId))).map((f) => [time(f.startedAt), f.targetId, f.reason])} />
    </Detail>}
    {action.modal}
  </Page>;
}
