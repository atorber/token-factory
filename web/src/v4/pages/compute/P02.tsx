
import { useState } from 'react';
import { Btn, Panel, StatusBadge } from '../../components/ui';
import { computeActions as a, computeSelectors as x } from '../../mock/compute';
import { useV4Store } from '../../mock/store';
import { beijing, Detail, Details, Grid, input, option, Page, select, time, useActions } from './DomainUI';
import { Impact, NodeHistory } from './NodeDetail';

export default function P02Page() {
  const s = useV4Store();
  const [id, setId] = useState('');
  const n = s.nodes.find((item) => item.id === id);
  const action = useActions();
  const centers = s.centers.map((c) => option(c.id, c.code + ' · ' + c.name));
  const actions = <div className="cm-buttons">
    {action.button('登记中心', { fields: [input('code', '中心编码', 'DC01'), input('name', '中心名称'), input('region', '地区', '', false), input('note', '备注', '', false)], submit: (v) => a.registerCenter({ ...v, name: v.name }) }, false, true)}
    {action.button('创建工厂', { fields: [input('code', '工厂编码', 'F01'), input('name', '工厂名称'), select('centerId', '所属中心', centers, s.centers[0]?.id),
      input('owner', '负责人', '', false), input('timezone', '时区', 'Asia/Shanghai')], submit: (v) => a.createFactory({ ...v, name: v.name }) }, !!s.factory || !centers.length)}
    {action.button('登记节点', {
      fields: (v) => {
        const machine = s.catalog.machineModels.find((m) => m.model === (v.nodeModel || 'H800'));
        return [input('code', '节点编码'), input('assetId', '资产 ID'), input('address', '管理地址'),
          select('centerId', '交付中心', centers, s.factory?.centerId || s.centers[0]?.id),
          select('nodeModel', '机型', s.catalog.machineModels.map((m) => m.model), 'H800'),
          input('cards', '卡数', machine?.cardsPerNode ?? 8, true, 'number'),
          input('hourlyPrice', '租价（元/小时）', machine?.suggestedHourlyPrice ?? 80, true, 'number'),
          input('leaseStart', '租赁开始（北京时间）', s.clock.slice(0, 16), true, 'datetime-local'),
          input('leaseEnd', '租赁结束（北京时间）', '2027-06-30T00:00', true, 'datetime-local'),
          input('cpu', 'CPU', '', false), input('memoryGb', '内存（GB）', '', false, 'number'), input('diskGb', '磁盘（GB）', '', false, 'number'),
          input('network', '网络', '', false), input('interconnect', '互联', '', false), input('driver', '驱动版本', '', false)];
      },
      submit: (v) => a.registerNode({ ...v, nodeModel: v.nodeModel, cards: +v.cards, hourlyPrice: +v.hourlyPrice,
        leaseStart: beijing(v.leaseStart), leaseEnd: beijing(v.leaseEnd), memoryGb: v.memoryGb ? +v.memoryGb : undefined,
        diskGb: v.diskGb ? +v.diskGb : undefined }),
    }, !centers.length)}
  </div>;
  return <Page id="P02" title="算力中心" description="登记交付资产、管理工厂归属与租赁交接。" actions={actions}>
    <Panel title="中心与工厂">
      {!s.centers.length && <p>从零建厂 · 登记中心 DC01 → 创建工厂 F01 → 登记两台 H800（NV01、NV02）并分配入池。</p>}
      <Grid headers={['中心', '地区', '工厂', '已交付', '未分配', '状态']} rows={s.centers.map((c) => {
        const nodes = s.nodes.filter((item) => item.centerId === c.id);
        return [c.code + ' · ' + c.name, c.region, s.factory?.centerId === c.id ? s.factory.code + ' · ' + s.factory.name : '—',
          nodes.length + ' 台', nodes.filter((item) => !item.factoryId).length + ' 台', <StatusBadge status={c.status} />];
      })} />
      {s.factory && <div className="cm-buttons"><span>总池 {s.pools.find((p) => p.factoryId === s.factory?.id)?.id} · 负责人 {s.factory.owner} · {s.factory.timezone}</span>
        {action.button('更换工厂中心', { fields: [select('id', '新中心', centers)], submit: (v) => a.changeFactoryCenter(v.id) }, centers.length < 2)}
      </div>}
    </Panel>
    <Panel title="已交付节点">
      <Grid headers={['资产', '管理地址', '机型', '租期（北京时间）', '租价', '工厂归属', '操作']} rows={s.nodes.map((item) => {
        const d = x.nodeDelivery(s, item.id);
        return [<Btn size="sm" variant="ghost" onClick={() => setId(item.id)}>{item.code} · {d?.assetId || item.name}</Btn>,
          d?.address, item.nodeModel + ' / ' + item.cards + ' 卡', time(item.leaseStart) + ' 至 ' + time(item.leaseEnd),
          '¥' + item.hourlyPrice + '/时', item.factoryId || '未分配',
          item.factoryId ? action.button('移出工厂', { preview: <><Impact state={s} node={item} /><p>移出后租期与价格继续保留，费用按实际租期和交接记录结算。</p></>, submit: () => a.removeNodeFromFactory(item.id) }) :
            action.button('分配工厂', { preview: <p>{item.code} → {s.factory?.code || '尚未创建工厂'}</p>, submit: () => a.assignNodeToFactory(item.id) }, !s.factory)];
      })} />
    </Panel>
    {n && <Detail title={n.code + ' · 交付与归属'} close={() => setId('')}>
      <Details entries={[[ '中心', n.centerId ], ['工厂', n.factoryId], ['CPU', n.cpu], ['内存 GB', n.memoryGb], ['磁盘 GB', n.diskGb],
        ['网络', n.network], ['互联', n.interconnect], ['驱动', n.driver],
        ['当前租价', '¥' + n.hourlyPrice + '/时'], ['租期', time(n.leaseStart) + ' 至 ' + time(n.leaseEnd)]]} />
      <div className="cm-buttons">
        {action.button('修改租价', { fields: [input('price', '新租价（元/小时）', n.hourlyPrice, true, 'number'),
          input('effectiveFrom', '生效时间（北京时间，不得早于当前模拟时间）', s.clock.slice(0, 16), true, 'datetime-local'),
          input('reason', '变更原因')], submit: (v) => a.changeNodePrice(n.id, +v.price, beijing(v.effectiveFrom) as string, v.reason) })}
      </div>
      <NodeHistory state={s} node={n} />
      <h3>租金分段（截至模拟时刻）</h3>
      <Grid headers={['开始', '结束', '工厂归属', '单价', '计租小时', '金额']} empty="租赁尚未产生可计租的时段"
        rows={x.nodeLeaseSegments(s, n).map((segment) => [time(segment.from), time(segment.to), segment.factoryId || '未分配', '¥' + segment.price + '/时',
          segment.hours.toFixed(2), '¥' + segment.amount.toFixed(2)])} />
    </Detail>}
    {action.modal}
  </Page>;
}
