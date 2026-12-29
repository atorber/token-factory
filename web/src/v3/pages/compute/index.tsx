import React from 'react';
import type { PageProps } from '../../contract';
import { PageHeader, EmptyState, Tag } from '../../shell/ui';

function Stub({ id, label, track, hint }: { id: string; label: string; track: string; hint: string }) {
  return (
    <div className="v3-page" data-testid={`page-${id}`}>
      <PageHeader title={label} subtitle={<span>{id} · {track} · 共享底座占位页面</span>} actions={<Tag tone="info">页面建设中</Tag>} />
      <div className="v3-card">
        <div className="v3-card-b">
          <EmptyState icon="server" title="页面建设中" desc={<span>{hint}<br />本页面由 {track} 整体替换 <code>web/src/v3/pages/compute/index.tsx</code>；请通过 <code>useV3Store()</code> 读取状态与调用 actions。</span>} />
        </div>
      </div>
    </div>
  );
}

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/compute/centers': () => <Stub id="P02" label="算力中心" track="Track 1（算力）" hint="按中心、厂商、型号、分配状态查询；中心信息、工厂、全部节点、分配历史；登记中心/建厂/登记节点/分配/回收。" />,
  '/compute/pool': () => <Stub id="P03" label="算力池" track="Track 1（算力）" hint="工厂已获节点池、五类池状态、健康/故障/到期独立标签；多选加入集群、隔离与复检。" />,
  '/compute/clusters': () => <Stub id="P04" label="计算集群" track="Track 1（算力）" hint="同厂同型号节点建集群、模拟初始化、成员增减、重试与销毁；详情含成员、资源组、产线、任务。" />,
  '/compute/groups': () => <Stub id="P05" label="资源组" track="Track 1（算力）" hint="按集群/状态选组；新建、改名、整机移入移出、删除空组、使用所选组去建产线。" />,
};