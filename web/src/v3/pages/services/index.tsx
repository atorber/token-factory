import React from 'react';
import type { PageProps } from '../../contract';
import { PageHeader, EmptyState, Tag } from '../../shell/ui';

function Stub({ id, label, track, hint }: { id: string; label: string; track: string; hint: string }) {
  return (
    <div className="v3-page" data-testid={`page-${id}`}>
      <PageHeader title={label} subtitle={<span>{id} · {track} · 共享底座占位页面</span>} actions={<Tag tone="info">页面建设中</Tag>} />
      <div className="v3-card">
        <div className="v3-card-b">
          <EmptyState icon="route" title="页面建设中" desc={<span>{hint}<br />本页面由 {track} 整体替换 <code>web/src/v3/pages/services/index.tsx</code>；请通过 <code>useV3Store()</code> 读取状态、permissions helper 过滤数据并调用 actions。</span>} />
        </div>
      </div>
    </div>
  );
}

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/services/bindings': () => <Stub id="P12" label="模型服务" track="Track 4（服务）" hint="服务名称、调用标识、模型版本、健康产线数、可用吞吐、策略、状态；绑定/摘除产线、发布、启停、修改策略、在线体验模拟调用。" />,
  '/services/apps': () => <Stub id="P13" label="业务应用" track="Track 4（服务）" hint="应用、部门、负责人、服务数与调用量；创建、启停、授权、Key 发放/轮换/禁用、共享与保障、借用策略（无成本字段）。" />,
  '/services/requests': () => <Stub id="P14" label="请求记录" track="Track 4（服务）" hint="按请求号/应用/服务/产线/结果/时间查询；详情展示鉴权、限流、路由依据、实际端点、错误原因、用量与追踪号（隐藏 Key 与原文）。" />,
};