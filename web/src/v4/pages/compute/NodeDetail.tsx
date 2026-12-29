
import { computeSelectors as x } from '../../mock/compute';
import type { ComputeNode, V4State } from '../../mock/types';
import { Details, Grid, time } from './DomainUI';

export function Impact({ state, node }: { state: V4State; node: ComputeNode }) {
  const i = x.nodeImpact(state, node);
  return <><Details entries={[
    ['实例', i.instances.map((item) => item.id).join('、') || '无'],
    ['生产线', i.lines.map((item) => item.code).join('、') || '无'],
    ['关联保障客户', i.customers.map((item) => item.name).join('、') || '无'],
  ]} /><p>变更归属前须排空并取得释放回执。</p></>;
}
export function NodeHistory({ state, node }: { state: V4State; node: ComputeNode }) {
  return <><h3>归属历史</h3><Grid headers={['时间', '事件', '工厂', '集群', '资源组']} empty="暂无变更记录"
    rows={x.nodeHistory(state, node.id).map((h) => [time(h.at), h.event, h.factoryId, h.clusterId, h.groupId])} /></>;
}
export function NodeMonitor({ state, ids }: { state: V4State; ids: string[] }) {
  const samples = state.monitorSamples.filter((sample) => ids.includes(sample.nodeId));
  const recent = [...new Map(samples.map((sample) => [sample.cardId ?? sample.nodeId, sample])).values()];
  return <Grid headers={['节点', '卡', '采样时间', '计算 / 显存 / 温度 / 功耗']} empty="暂无监控样本"
    rows={recent.map((sample) => [sample.nodeId, sample.cardId, time(sample.at),
      [sample.computeUtil + '%', sample.memUtil + '%', sample.tempC + ' ℃', sample.powerW + ' W'].join(' / ')])} />;
}
