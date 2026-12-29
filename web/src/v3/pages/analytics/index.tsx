import React from 'react';
import type { PageProps } from '../../contract';
import { PageHeader, EmptyState, Tag } from '../../shell/ui';

function Stub({ id, label, track, hint }: { id: string; label: string; track: string; hint: string }) {
  return (
    <div className="v3-page" data-testid={`page-${id}`}>
      <PageHeader title={label} subtitle={<span>{id} · {track} · 共享底座占位页面</span>} actions={<Tag tone="info">页面建设中</Tag>} />
      <div className="v3-card">
        <div className="v3-card-b">
          <EmptyState icon="bar-chart" title="页面建设中" desc={<span>{hint}<br />本页面由 {track} 整体替换 <code>web/src/v3/pages/analytics/index.tsx</code>；请通过 <code>useV3Store()</code> 与 permissions/appIdsForIdentity 过滤数据并调用 actions。</span>} />
        </div>
      </div>
    </div>
  );
}

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/analytics/production': () => <Stub id="P15" label="生产分析" track="Track 5（总览/分析）" hint="按时间/模型/服务/机型/产线查看标准与实际双维吞吐、命中率、利用率、成功率、首 Token 时延；下钻产线、异常与请求。" />,
  '/analytics/usage': () => <Stub id="P16" label="用量分析" track="Track 5（总览/分析）" hint="按时间/部门/应用/服务分析输入、命中、输出、请求量、峰值并发及成功率；应用负责人仅见授权应用（A01 动态受限）。" />,
  '/analytics/cost': () => <Stub id="P17" label="成本分析" track="Track 5（总览/分析）" hint="租金、部署成本、闲置成本、累计卡时、每百万 Token 成本；按时间/机型/集群/产线/模型服务查询，服务下钻到产线、节点与租价区间。" />,
};