import { PageHeader, Panel, Badge } from '../../components/ui';
import { useV4Store } from '../../mock/store';
import { fmtClock } from '../../format';

/**
 * P10 产品线 · 基线占位 stub（归属：生产与调度 Track）。
 * 路由、导航、权限与 Mock 数据契约已由基础设施 Track 提供；
 * 页面内容由对应 Track 在其归属文件内实现。
 */
export default function P10Page() {
  const state = useV4Store();
  return (
    <div className="v4-page" data-testid="page-P10">
      <PageHeader
        title="产品线"
        subtitle="P10 · 生产管理"
        description="产品规格、准入、产线聚合与交付状态。"
        actions={<Badge tone="gray">基线骨架</Badge>}
      />
      <Panel title="页面骨架已就绪">
        <p>本页路由 <code>/production/products</code>、导航入口、角色权限与隔离 Mock 引擎已接通；业务视图与交互由「生产与调度」Track 实现。</p>
        <p className="v4-muted">
          当前场景：{state.scenario === 'fresh' ? '从零建厂' : '日常运营'} · 模拟时间 {fmtClock(state.clock)} · 工厂 {state.factory ? state.factory.name : '尚未创建'}
        </p>
      </Panel>
    </div>
  );
}
