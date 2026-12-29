
import { useState } from 'react';
import { Btn, Panel, StatusBadge } from '../../components/ui';
import { computeActions as a, computeSelectors as x } from '../../mock/compute';
import { useV4Store } from '../../mock/store';
import { Detail, Details, distinct, Filter, Grid, input, option, Page, select, time, useActions } from './DomainUI';
import { Impact, NodeHistory, NodeMonitor } from './NodeDetail';

export default function P03Page() {
  const s = useV4Store();
  const query = new URLSearchParams(location.search);
  const [model, setModel] = useState(query.get('model') ?? '');
  const [status, setStatus] = useState(query.get('status') === 'idle' ? '空闲' : query.get('status') ?? '');
  const [health, setHealth] = useState('');
  const [takeover, setTakeover] = useState('');
  const [recipe, setRecipe] = useState('');
  const [id, setId] = useState(query.get('node') ?? '');
  const n = s.nodes.find((item) => item.id === id);
  const agent = s.agents.find((item) => item.id === n?.agentId);
  const action = useActions();
  const nodes = x.filteredNodes(s, { model, status, health, takeover });
  return <Page id="P03" title="算力池" description="工厂总池内的整机资源、独立卡资产与接管状态。">
    <Panel title={s.pools[0]?.name || '工厂总池'}>
      <div className="cm-filters">
        <Filter label="机型" value={model} options={distinct(s.nodes.map((item) => item.nodeModel))} change={setModel} />
        <Filter label="接入" value={takeover} options={['待接管', '接管中', '已接管', '失败', '已注销']} change={setTakeover} />
        <Filter label="健康" value={health} options={['健康', '降级', '故障', '未知']} change={setHealth} />
        <Filter label="占用" value={status} options={distinct(s.nodes.map((item) => item.usage))} change={setStatus} />
        <Filter label="配方资格" value={recipe} options={s.recipes.map((r) => option(r.id, r.code + ' · ' + r.version))} change={setRecipe} />
      </div>
      {!s.nodes.some((item) => item.poolId) && <p>先在算力中心登记并分配节点，再发起接管。</p>}
      <Grid headers={['节点', '机型 / 卡数', '接管', '健康', '组织', '使用', '调度资格']} rows={nodes.map((item) => {
        const reasons = x.eligibility(s, item, recipe);
        return [<Btn size="sm" variant="ghost" onClick={() => setId(item.id)}>{item.code}</Btn>, item.nodeModel + ' / ' + item.cards,
          <StatusBadge status={item.takeoverStatus} />, <StatusBadge status={x.nodeHealth(s, item)} />,
          item.org + (item.groupId ? ' · ' + item.groupId : ''), item.usage + (item.lineId ? ' · ' + item.lineId : ''),
          reasons.join('；') || '可调度'];
      })} />
    </Panel>
    {n && <Detail title={n.code + ' · 节点详情'} close={() => setId('')}>
      <Details entries={[[ '机型', n.nodeModel ], ['卡数', n.cards], ['租价', '¥' + n.hourlyPrice + '/时'], ['CPU', n.cpu],
        ['内存 GB', n.memoryGb], ['磁盘 GB', n.diskGb], ['网络', n.network], ['互联', n.interconnect], ['驱动', n.driver],
        ['接管', n.takeoverStatus], ['健康', x.nodeHealth(s, n)], ['组织', n.org], ['使用', n.usage],
        ['Agent', agent && agent.id + ' · ' + agent.version], ['心跳', time(agent?.heartbeatAt)], ['环境检查', agent?.envCheck]]} />
      <div className="cm-buttons">
        {action.button(n.takeoverStatus === '已接管' ? '复检' : n.takeoverStatus === '失败' ? '重试接管' : '发起接管', {
          preview: <p>安装 → 注册 → 资产发现 → 驱动与运行环境检查 → 健康复检</p>,
          fields: [input('cards', '实测卡数', n.cards, true, 'number'), input('model', '实测机型', n.nodeModel),
            input('interconnect', '实测互联', n.interconnect, false), select('env', '环境测试', ['通过', '失败'], '通过')],
          submit: (v) => {
            const observation = { cards: +v.cards, model: v.model, interconnect: v.interconnect || undefined, environmentOk: v.env === '通过' };
            return n.takeoverStatus === '已接管' ? a.recheckNode(n.id, observation) : a.takeOverNode(n.id, observation);
          },
        }, !n.factoryId, true)}
        {action.button(n.usage === '维护' ? '结束维护并复检' : '开始维护', { preview: <Impact state={s} node={n} />,
          submit: () => a.setMaintenance(n.id, n.usage !== '维护') }, n.takeoverStatus !== '已接管')}
        {action.button('入群', { fields: [select('clusterId', '计算集群', s.clusters.map((c) => option(c.id, c.name + (c.nodeModel === n.nodeModel ? '' : ' · 异构机型不可选'), c.nodeModel !== n.nodeModel)))],
          submit: (v) => a.addClusterMember(v.clusterId, n.id) }, !!n.clusterId || !s.clusters.length)}
        {action.button('核对失联', { submit: () => a.markHeartbeatUnknown(n.id) }, n.takeoverStatus !== '已接管' || x.nodeHealth(s, n) !== '未知')}
      </div>
      <Impact state={s} node={n} />
      <h3>接管任务与失败步骤</h3>
      <Grid headers={['时间', '步骤', '结果']} rows={(agent?.tasks ?? []).map((t) => [time(t.at), t.name, <StatusBadge status={t.status} />])} />
      <h3>独立卡资产</h3>
      <Grid headers={['槽位', '卡资产', '型号 / 显存', '状态', '换卡来源', '操作']} rows={s.cards.filter((c) => c.nodeId === n.id).map((c) => [
        c.slot, c.assetId || c.id, c.model + ' / ' + c.memoryGb + ' GB', n.cardIds.includes(c.id) ? c.health : '退役 · ' + c.health,
        c.replacedFrom, n.cardIds.includes(c.id) && (c.health === '故障' ? action.button('更换故障卡', {
          preview: <Impact state={s} node={n} />, fields: [input('assetId', '新卡资产 ID')], submit: (v) => a.replaceCard(c.id, v.assetId),
        }) : action.button('模拟单卡故障', { preview: <p>{c.assetId || c.id} · {n.code}</p>, submit: () => a.simulateCardFault(c.id) })),
      ])} />
      <h3>故障记录</h3>
      <Grid headers={['对象', '起始', '恢复', '原因']} rows={x.nodeFaults(s, n).map((f) => [f.targetId, time(f.startedAt), time(f.recoveredAt ?? undefined), f.reason])} />
      <h3>监控采样</h3><NodeMonitor state={s} ids={[n.id]} />
      <NodeHistory state={s} node={n} />
    </Detail>}
    {action.modal}
  </Page>;
}
