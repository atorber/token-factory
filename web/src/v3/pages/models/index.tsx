import React from 'react';
import type { PageProps } from '../../contract';
import { PageHeader, EmptyState, Tag } from '../../shell/ui';

function Stub({ id, label, track, hint }: { id: string; label: string; track: string; hint: string }) {
  return (
    <div className="v3-page" data-testid={`page-${id}`}>
      <PageHeader title={label} subtitle={<span>{id} · {track} · 共享底座占位页面</span>} actions={<Tag tone="info">页面建设中</Tag>} />
      <div className="v3-card">
        <div className="v3-card-b">
          <EmptyState icon="box" title="页面建设中" desc={<span>{hint}<br />本页面由 {track} 整体替换 <code>web/src/v3/pages/models/index.tsx</code>；请通过 <code>useV3Store()</code> 读取状态与调用 actions。</span>} />
        </div>
      </div>
    </div>
  );
}

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/models/repository': () => <Stub id="P06" label="模型仓库" track="Track 2（模型）" hint="模型、提供方、参数量、最大上下文；录入权重版本、地址、格式、大小、精度，模拟校验与启停。" />,
  '/models/recipes': () => <Stub id="P07" label="生产配方" track="Track 2（模型）" hint="预置/自定义配方、机型/引擎/拓扑；新建、复制、比较、提交评测、发布、停用与改版。" />,
  '/models/baselines': () => <Stub id="P08" label="QA 基线" track="Track 2（模型）" hint="配方版本、测试规模、输入吞吐、命中率、输出吞吐、报告与状态；草稿、发布、替换、停用。" />,
};