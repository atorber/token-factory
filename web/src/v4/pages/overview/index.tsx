import { PageHeader, Panel, Metric, Badge, EmptyState } from '../../components/ui';
import { useV4Store } from '../../mock/store';
import { overviewSummary, plantCapacityAt, riskItems } from '../../mock/core';
import { fmtClock, formatInt, formatMoney, formatTokens, formatUnitCost, formatVec } from '../../format';
import { navigate } from '../../router';

/**
 * P01 生产总览 · 基线占位 stub。
 * 视觉、趋势图、资源环形图与盘钻由 gg 按 docs/v4.0/prototypes/overview.html 精修；
 * 本 stub 保证路由可达、两场景均有内容且 fresh 显示投建指引。
 */
export default function OverviewPage() {
  const state = useV4Store();
  const summary = overviewSummary(state, 'today');
  const capacity = plantCapacityAt(state, state.clock);
  const risks = riskItems(state);

  if (summary.empty) {
    return (
      <div className="v4-page" data-testid="overview-fresh">
        <PageHeader
          title="生产总览"
          subtitle="从零建厂场景"
          description="当前为空工厂。请按以下投建指引依次完成算力登记、模型与配方、QA 基线、生产线、产品线与首笔调用。"
          actions={<Badge tone="amber">空厂 · 待投建</Badge>}
        />
        <Panel title="投建指引" description="所有业务对象均从零开始；完成步骤后返回本页可查看总览指标。">
          <ol className="v4-guide-list">
            {state.catalog.freshSteps.map((s) => (
              <li key={s.step} className="v4-guide-item">
                <span className="v4-guide-step">{s.step}</span>
                <div className="v4-guide-body">
                  <div className="v4-guide-title">{s.title}</div>
                  <div className="v4-guide-desc">{s.desc}</div>
                </div>
                <button type="button" className="v4-link-btn" onClick={() => navigate(s.path)} data-testid={`fresh-step-${s.step}`}>
                  前往 →
                </button>
              </li>
            ))}
          </ol>
        </Panel>
        <Panel title="预置内容" description="仅预置身份、机型目录与表单样例，无任何历史业务数据。">
          <div className="v4-guide-meta">
            <div>
              <strong>机型目录：</strong>
              {state.catalog.machineModels.map((m) => `${m.model}（${m.cardsPerNode} 卡 / 建议 ¥${m.suggestedHourlyPrice}/时）`).join('、')}
            </div>
            <div>
              <strong>当前时钟：</strong>
              {fmtClock(state.clock)}（北京时间）
            </div>
          </div>
        </Panel>
      </div>
    );
  }

  const ch = summary.currentHour;
  return (
    <div className="v4-page" data-testid="overview-ops">
      <PageHeader
        title="生产总览"
        subtitle={`${state.factory?.name || '工厂'} · 更新于 ${fmtClock(state.clock)}`}
        description="今日核心指标快照（基线条带；完整趋势、资源运营、产品线运营与异常待办由 gg 按原型精修）。"
        actions={<Badge tone="green">日常运营</Badge>}
      />
      <div className="v4-metric-grid">
        <Metric label="加速卡" value={formatInt(summary.cardCount)} unit="卡" sub={`已部署 ${formatInt(summary.deployedCards)} 卡 · 空闲 ${formatInt(summary.idleCards)} 卡`} />
        <Metric label="有效输入 / 输出产能" value={formatVec(capacity.effective, false)} unit="Token/s" sub={`标准产能 ${formatVec(capacity.standard, false)}`} tone="blue" />
        <Metric label="今日累计处理量" value={formatTokens(summary.processed)} sub={`输入 ${formatTokens(summary.input)} · 输出 ${formatTokens(summary.output)}`} />
        <Metric label="当前小时单位成本" value={formatUnitCost(ch.productionUnitCost)} unit="元/百万 Token" sub={`综合 ${formatUnitCost(ch.totalUnitCost)} · 生产 ${formatMoney(ch.productionCost)} / 总租金 ${formatMoney(ch.totalCost)}`} tone="green" />
      </div>
      <Panel
        title="异常与待办"
        description="来自风险选择器（保障缺口、需求缺口、故障、告警、闲置等）。"
        actions={<Badge tone={risks.some((r) => r.severity === 'high') ? 'red' : 'gray'}>{risks.length} 项</Badge>}
      >
        {risks.length === 0 ? (
          <EmptyState title="暂无异常与待办" description="当前无保障缺口、故障或待处理需求。" />
        ) : (
          <ul className="v4-risk-list">
            {risks.slice(0, 8).map((r) => (
              <li key={r.id} className="v4-risk-row">
                <Badge tone={r.severity === 'high' ? 'red' : r.severity === 'medium' ? 'amber' : 'gray'}>{r.severity === 'high' ? '高' : r.severity === 'medium' ? '中' : '低'}</Badge>
                <div className="v4-risk-main">
                  <div className="v4-risk-title">{r.title}</div>
                  <div className="v4-risk-detail">{r.detail}</div>
                </div>
                {r.path ? (
                  <button type="button" className="v4-link-btn" onClick={() => navigate(r.path || '/overview')}>
                    处置 →
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}