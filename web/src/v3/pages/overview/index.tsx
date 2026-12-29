import React from 'react';
import type { PageProps } from '../../contract';
import { PageHeader, EmptyState, Tag } from '../../shell/ui';

function Stub({ id, label, track, hint }: { id: string; label: string; track: string; hint: string }) {
  return (
    <div className="v3-page" data-testid={`page-${id}`}>
      <PageHeader title={label} subtitle={<span>{id} · {track} · 共享底座占位页面</span>} actions={<Tag tone="info">页面建设中</Tag>} />
      <div className="v3-card">
        <div className="v3-card-b">
          <EmptyState icon="activity" title="页面建设中" desc={<span>{hint}<br />本页面由 {track} 整体替换 <code>web/src/v3/pages/overview/index.tsx</code>；请通过 <code>useV3Store()</code> 读取状态与调用 actions。</span>} />
        </div>
      </div>
    </div>
  );
}

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/overview': () => <Stub id="P01" label="生产总览" track="Track 5（总览/分析）" hint="默认展示当前工厂：核心指标、生产趋势、产能分配、算力分布、成本构成、产线运行状态与异常告警；未建厂时给出“开始建设”。" />,
};