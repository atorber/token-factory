import { PageHeader, Panel, Badge } from '../../components/ui';
import { useV4Store } from '../../mock/store';
import { fmtClock } from '../../format';

/**
 * P02 算力中心 · 基线占位 stub（归属：算力与模型 Track）。
 * 路由、导航、权限与 Mock 数据契约已由基础设施 Track 提供；
 * 页面内容由对应 Track 在其归属文件内实现。
 */
export default function P02Page() {
  const state = useV4Store();
  return (
    <div className="v4-page" data-testid="page-P02">
      <PageHeader
        title="算力中心"
        subtitle="P02 · 算力管理"
        description="中心、工厂、已交付节点与未分配资源。"
        actions={<Badge tone="gray">基线骨架</Badge>}
      />
      <Panel title="页面骨架已就绪">
        <p>本页路由 <code>/compute/centers</code>、导航入口、角色权限与隔离 Mock 引擎已接通；业务视图与交互由「算力与模型」Track 实现。</p>
        <p className="v4-muted">
          当前场景：{state.scenario === 'fresh' ? '从零建厂' : '日常运营'} · 模拟时间 {fmtClock(state.clock)} · 工厂 {state.factory ? state.factory.name : '尚未创建'}
        </p>
      </Panel>
    </div>
  );
}
