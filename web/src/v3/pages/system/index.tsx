import React from 'react';
import type { PageProps } from '../../contract';
import { PageHeader, EmptyState, Tag } from '../../shell/ui';

function Stub({ id, label, track, hint }: { id: string; label: string; track: string; hint: string }) {
  return (
    <div className="v3-page" data-testid={`page-${id}`}>
      <PageHeader title={label} subtitle={<span>{id} · {track} · 共享底座占位页面</span>} actions={<Tag tone="info">页面建设中</Tag>} />
      <div className="v3-card">
        <div className="v3-card-b">
          <EmptyState icon="settings" title="页面建设中" desc={<span>{hint}<br />本页面由 {track} 整体替换 <code>web/src/v3/pages/system/index.tsx</code>；请通过 <code>useV3Store()</code> 读取状态与调用 actions。</span>} />
        </div>
      </div>
    </div>
  );
}

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/system/factory': () => <Stub id="P18" label="工厂设置" track="Track 6（系统）" hint="中心、工厂名称、编码、负责人、时区、统一网关地址与模拟环境信息；已投产后保护归属与统计时区。" />,
  '/system/users': () => <Stub id="P19" label="用户与权限" track="Track 6（系统）" hint="用户、部门、角色、可访问范围、状态；增改用户、授予/撤销角色、启停账号（保护最后一位有效管理员）。" />,
  '/system/alerts': () => <Stub id="P20" label="告警中心" track="Track 6（系统）" hint="按等级/资源/时间/状态筛选；查看影响、确认、定位处理、复检恢复、关闭（确认保留风险提示直至恢复）。" />,
  '/system/audit': () => <Stub id="P21" label="操作日志" track="Track 6（系统）" hint="操作人、时间、对象、动作、结果、任务号；查看脱敏前后值、失败原因与关联对象（按权限只读）。" />,
};