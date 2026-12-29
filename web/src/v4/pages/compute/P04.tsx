import { PageHeader, Panel, Badge } from '../../components/ui';
import { useV4Store } from '../../mock/store';
import { fmtClock } from '../../format';

/**
 * P04 计算集群 · 基线占位 stub（归属：算力与模型 Track）。
 * 路由、导航、权限与 Mock 数据契约已由基础设施 Track 提供；
 * 页面内容由对应 Track 在其归属文件内实现。
 */
export default function P04Page() {
  const state = useV4Store();
  return (
    <div className="v4-page" data-testid="page-P04">
      <PageHeader
        title="计算集群"
        subtitle="P04 · 算力管理"
        description="同构 Kubernetes 集群、成员、健康与任务。"
        actions={<Badge tone="gray">基线骨架</Badge>}
      />
      <Panel title="页面骨架已就绪">
        <p>本页路由 <code>/compute/clusters</code>、导航入口、角色权限与隔离 Mock 引擎已接通；业务视图与交互由「算力与模型」Track 实现。</p>
        <p className="v4-muted">
          当前场景：{state.scenario === 'fresh' ? '从零建厂' : '日常运营'} · 模拟时间 {fmtClock(state.clock)} · 工厂 {state.factory ? state.factory.name : '尚未创建'}
        </p>
      </Panel>
    </div>
  );
}
