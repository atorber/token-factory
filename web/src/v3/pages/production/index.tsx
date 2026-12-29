import React from 'react';
import type { PageProps } from '../../contract';
import { PageHeader, EmptyState, Tag } from '../../shell/ui';

function Stub({ id, label, track, hint }: { id: string; label: string; track: string; hint: string }) {
  return (
    <div className="v3-page" data-testid={`page-${id}`}>
      <PageHeader title={label} subtitle={<span>{id} · {track} · 共享底座占位页面</span>} actions={<Tag tone="info">页面建设中</Tag>} />
      <div className="v3-card">
        <div className="v3-card-b">
          <EmptyState icon="factory" title="页面建设中" desc={<span>{hint}<br />本页面由 {track} 整体替换 <code>web/src/v3/pages/production/index.tsx</code>；请通过 <code>useV3Store()</code> 读取状态与调用 actions。</span>} />
        </div>
      </div>
    </div>
  );
}

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/planning/demands': () => <Stub id="P09" label="生产需求" track="Track 3（生产）" hint="按部门/模型/日期/状态查询；新建、评估、去扩产、开通、结束；修改已开通需求展示变更前后影响。" />,
  '/capacity/ledger': () => <Stub id="P10" label="产能台账" track="Track 3（生产）" hint="选服务、时窗与产线：可用 C、保障 L、剩余 S、缺口 G（输入/输出）；产线明细、保障记录、借用记录三标签。" />,
  '/production-line/lines': () => <Stub id="P11" label="生产线" track="Track 3（生产）" hint="创建、部署、预热、启动、停止、重启、扩缩容、下线；详情含节点分配、端点、指标、成本与任务。" />,
};