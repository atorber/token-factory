import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, Tabs, EmptyState, Btn } from '../../components/ui';
import { useV4Store, getRole } from '../../mock/store';
import { can } from '../../permissions';
import {
  resolveAnalyticsWindow,
  productionAnalytics,
  productionDimensionRows,
  productionTrendBuckets,
} from '../../mock/ops';
import { formatInt, formatPercent, formatTokens, fmtTime as formatTime } from '../../format';
import {
  AnalyticsRangeBar,
  MissingCell,
  CompareHint,
  ExportControls,
  useAnalyticsRange,
  goAnalytics,
  shortTime,
} from './shared';

export default function P24Page() {
  const state = useV4Store();
  const role = getRole();
  const { range, setRange } = useAnalyticsRange('day');
  const resolved = useMemo(() => resolveAnalyticsWindow(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const [productLineId, setProductLineId] = useState('');
  const [lineId, setLineId] = useState('');
  const [nodeModel, setNodeModel] = useState('');
  const [recipeId, setRecipeId] = useState('');
  const [dimTab, setDimTab] = useState<'factory' | 'productLine' | 'productionLine'>('productLine');
  const [expandedPl, setExpandedPl] = useState('');

  const filter = useMemo(
    () => ({
      productLineId: productLineId || undefined,
      lineId: lineId || undefined,
      nodeModel: nodeModel || undefined,
      recipeId: recipeId || undefined,
    }),
    [productLineId, lineId, nodeModel, recipeId],
  );
  const report = useMemo(() => productionAnalytics(state, range.kind, { startIso: range.startIso, endIso: range.endIso }, filter), [state, range, filter]);
  const dimRows = useMemo(
    () => (dimTab === 'factory' ? productionDimensionRows(state, report.window, 'factory', filter) : dimTab === 'productLine' ? report.byProductLine : report.byLine),
    [state, report, dimTab, filter],
  );
  const peakIn = useMemo(() => {
    const vals = productionTrendBuckets(state, report.window.startIso, report.window.endIso, report.window.includeCurrentHour, { lineId: filter.lineId, productLineId: filter.productLineId }).map((b) => b.throughputIn).filter((v): v is number => v != null);
    return vals.length ? Math.max(...vals) : null;
  }, [state, report.window, filter]);
  const peakOut = useMemo(() => {
    const vals = productionTrendBuckets(state, report.window.startIso, report.window.endIso, report.window.includeCurrentHour, { lineId: filter.lineId, productLineId: filter.productLineId }).map((b) => b.throughputOut).filter((v): v is number => v != null);
    return vals.length ? Math.max(...vals) : null;
  }, [state, report.window, filter]);

  if (state.factory === null && state.nodes.length === 0) {
    return (
      <div className="v4-page" data-testid="page-P24">
        <PageHeader title="生产分析" subtitle="P24 · 运营分析" description="供需、标准/有效产能、吞吐、处理量、命中率与峰值。" />
        <EmptyState
          title="当前为空厂，暂无生产分析数据"
          description="从零建厂场景在完成算力、配方、生产线与产品线并发出首笔调用后，生产分析将显示处理量与产能。"
          action={<Btn variant="primary" onClick={() => goAnalytics('/overview')}>返回生产总览</Btn>}
        />
      </div>
    );
  }

  const f = report.factoryRow;
  const exportRows = dimRows.map((r) => [
    r.code,
    r.name,
    r.nodeModel || '—',
    r.recipeCode || '—',
    `${formatInt(r.standardNow.in)}/${formatInt(r.standardNow.out)}`,
    `${formatInt(r.effectiveNow.in)}/${formatInt(r.effectiveNow.out)}`,
    `${formatInt(r.standardAvg.in)}/${formatInt(r.standardAvg.out)}`,
    `${formatInt(r.effectiveAvg.in)}/${formatInt(r.effectiveAvg.out)}`,
    formatInt(r.processed),
    formatInt(r.input),
    formatInt(r.hit),
    formatInt(r.output),
    r.hitRate != null ? formatPercent(r.hitRate) : '—',
    formatInt(r.requests),
    r.successRate != null ? formatPercent(r.successRate) : '—',
    r.throughputIn != null ? formatInt(r.throughputIn) : '—',
    r.throughputOut != null ? formatInt(r.throughputOut) : '—',
    r.peakIn != null ? formatInt(r.peakIn) : '—',
    r.peakOut != null ? formatInt(r.peakOut) : '—',
    r.coverageNote,
    r.missingReason || '—',
  ]);

  return (
    <div className="v4-page" data-testid="page-P24">
      <PageHeader
        title="生产分析"
        subtitle={`P24 · 运营分析 · ${state.factory?.name || '—'}`}
        description="供需、标准/有效产能、吞吐、处理量、命中率与峰值；对比工厂/产品线/生产线/时段；耗时扩容按时间加权，速率峰值取同桶聚合峰值不相加，部分失效降级。"
        actions={
          <>
            <Badge tone="blue" dot>时钟 {formatTime(state.clock)}</Badge>
            <ExportControls
              filenameBase="p24-production"
              role={role}
              filters={`维度=${dimTab}; 产品线=${productLineId || '全部'}; 生产线=${lineId || '全部'}; 机型=${nodeModel || '全部'}; 配方=${recipeId || '全部'}`}
              unit="处理量=Token；吞吐/产能=Token/s；命中率/成功率=%"
              timeText={state.clock}
              coverage={report.coverage}
              headers={['编码', '名称', '机型', '配方', '标准产能(现)', '有效产能(现)', '标准产能(均)', '有效产能(均)', '处理量', '输入', '命中', '输出', '命中率', '请求数', '成功率', '吞吐输入', '吞吐输出', '峰值输入', '峰值输出', '覆盖', '缺测原因']}
              rows={exportRows}
            />
          </>
        }
      />

      <AnalyticsRangeBar range={range} onChange={setRange} resolved={resolved} clockIso={state.clock} />

      <div className="an-filter-bar" data-testid="p24-filters">
        <label>
          产品线
          <select className="an-filter-select" value={productLineId} onChange={(e) => setProductLineId(e.target.value)} data-testid="p24-filter-pl">
            <option value="">全部</option>
            {state.productLines.map((pl) => (
              <option key={pl.id} value={pl.id}>{pl.code} {pl.name}</option>
            ))}
          </select>
        </label>
        <label>
          生产线
          <select className="an-filter-select" value={lineId} onChange={(e) => setLineId(e.target.value)} data-testid="p24-filter-line">
            <option value="">全部</option>
            {state.productionLines.map((l) => (
              <option key={l.id} value={l.id}>{l.code} {l.name}</option>
            ))}
          </select>
        </label>
        <label>
          机型
          <select className="an-filter-select" value={nodeModel} onChange={(e) => setNodeModel(e.target.value)} data-testid="p24-filter-model">
            <option value="">全部</option>
            {Array.from(new Set(state.productionLines.map((l) => l.nodeModel))).map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>
        <label>
          配方
          <select className="an-filter-select" value={recipeId} onChange={(e) => setRecipeId(e.target.value)} data-testid="p24-filter-recipe">
            <option value="">全部</option>
            {state.recipes.map((r) => (
              <option key={r.id} value={r.id}>{r.code} {r.name}</option>
            ))}
          </select>
        </label>
        <span className="v4-muted">切换时间范围保留筛选</span>
      </div>

      <CompareHint />
      <div className="an-cov-note" data-testid="p24-coverage">
        覆盖：{report.coverage} · 时间窗 {shortTime(report.window.startIso)}–{shortTime(report.window.endIso)}（{report.window.label}）· 用量仅统计已实现小时桶（bucketEnd ≤ 时钟）· 标准/有效产能按时间加权（故障/扩容/暂停边界切段）· 峰值取同桶聚合峰值。
      </div>

      <div className="v4-metric-grid">
        <Metric label="处理量" value={formatTokens(f.processed)} sub={`输入 ${formatTokens(f.input)} · 命中 ${formatTokens(f.hit)} · 输出 ${formatTokens(f.output)}`} tone="blue" hint={`命中率 ${f.hitRate != null ? formatPercent(f.hitRate) : '—（无输入样本）'}`} />
        <Metric label="标准 / 有效产能（当前）" value={`${formatInt(f.standardNow.in)} / ${formatInt(f.standardNow.out)}`} unit="输入/输出 Token/s" sub={`有效 ${formatInt(f.effectiveNow.in)} / ${formatInt(f.effectiveNow.out)} · 窗口均值 ${formatInt(f.standardAvg.in)}/${formatInt(f.effectiveAvg.in)}`} tone={f.effectiveNow.in < f.standardNow.in ? 'red' : 'blue'} />
        <Metric label="窗口吞吐 / 同桶峰值" value={f.throughputIn != null ? `${formatInt(f.throughputIn)} / ${formatInt(f.throughputOut)}` : '—'} unit={f.throughputIn != null ? 'Token/s' : undefined} sub={f.throughputIn != null ? `峰值（同桶聚合，不相加）：${peakIn != null ? formatInt(peakIn) : '—'} / ${peakOut != null ? formatInt(peakOut) : '—'} Token/s` : f.missingReason || '窗口内无用数据'} tone="green" />
        <Metric label="请求与成功率" value={formatInt(f.requests)} unit="请求" sub={`成功率 ${f.successRate != null ? formatPercent(f.successRate) : '—（无已结束请求）'} · 成功 ${formatInt(f.success)} / 失败 ${formatInt(f.failed)}`} />
      </div>

      {report.supplyDemand.some((r) => r.degraded) ? (
        <div className="an-danger" data-testid="p24-degrade-banner">
          部分失效降级：{report.supplyDemand.filter((r) => r.degraded).map((r) => r.code).join('、')} 存在故障/暂停，有效产能已按健康单元折算；保障与缺口按有效台账计算。
        </div>
      ) : null}

      <Panel
        title="供需与产能（工厂 / 产品线）"
        description="逐产品线分别计算剩余与缺口后再汇总，缺口不被其他产品线余额抵消；点击进入产能台账对应时窗。"
        padded={false}
      >
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p24-supply-table">
            <thead>
              <tr>
                <th>产品线</th>
                <th>状态</th>
                <th className="num">标准产能 S</th>
                <th className="num">有效产能 E</th>
                <th className="num">已保障 G</th>
                <th className="num">剩余</th>
                <th className="num">保障缺口</th>
                <th className="num">待满足需求 D</th>
                <th className="num">新增需求缺口</th>
                <th>客户</th>
                <th>时窗</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {report.supplyDemand.map((row) => (
                <tr key={row.productLineId}>
                  <td><span className="an-cell-main">{row.code}</span><div className="an-cell-sub">{row.name}</div></td>
                  <td>
                    <Badge tone={row.status === '已启用' ? 'green' : 'amber'}>{row.status}</Badge>
                    {row.degraded ? <Badge tone="red">降级</Badge> : null}
                  </td>
                  <td className="num">{formatInt(row.standard.in)} / {formatInt(row.standard.out)}</td>
                  <td className="num">{formatInt(row.effective.in)} / {formatInt(row.effective.out)}</td>
                  <td className="num">{formatInt(row.guaranteed.in)} / {formatInt(row.guaranteed.out)}</td>
                  <td className="num">{formatInt(row.remaining.in)} / {formatInt(row.remaining.out)}</td>
                  <td className="num">{row.gap.in + row.gap.out > 0 ? <Badge tone="red">{formatInt(row.gap.in)} / {formatInt(row.gap.out)}</Badge> : '0 / 0'}</td>
                  <td className="num">{formatInt(row.pendingDemand.in)} / {formatInt(row.pendingDemand.out)}</td>
                  <td className="num">{row.demandGap.in + row.demandGap.out > 0 ? <Badge tone="amber">{formatInt(row.demandGap.in)} / {formatInt(row.demandGap.out)}</Badge> : '0 / 0'}</td>
                  <td>{row.customers.join('、') || '—'}</td>
                  <td>
                    <button type="button" className="v4-link-btn" onClick={() => setExpandedPl(expandedPl === row.productLineId ? '' : row.productLineId)}>
                      {expandedPl === row.productLineId ? '收起' : `展开 ${row.windows.length} 窗`}
                    </button>
                  </td>
                  <td>
                    <button type="button" className="v4-link-btn" onClick={() => goAnalytics('/production/ledger', { productLine: row.productLineId, window: state.clock })}>
                      P14 台账 →
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {expandedPl ? (
          <div style={{ padding: '0 12px 12px' }}>
            <table className="v4-table">
              <thead>
                <tr>
                  <th>逐窗台账时窗</th>
                  <th className="num">有效产能</th>
                  <th className="num">已保障</th>
                  <th className="num">剩余</th>
                  <th className="num">保障缺口</th>
                  <th className="num">新增需求缺口</th>
                </tr>
              </thead>
              <tbody>
                {report.supplyDemand.find((r) => r.productLineId === expandedPl)?.windows.map((w) => (
                  <tr key={`${w.startIso}-${w.endIso}`}>
                    <td>{shortTime(w.startIso)} – {shortTime(w.endIso)}</td>
                    <td className="num">{formatInt(w.effective.in)} / {formatInt(w.effective.out)}</td>
                    <td className="num">{formatInt(w.guaranteed.in)} / {formatInt(w.guaranteed.out)}</td>
                    <td className="num">{formatInt(w.remaining.in)} / {formatInt(w.remaining.out)}</td>
                    <td className="num">{formatInt(w.gap.in)} / {formatInt(w.gap.out)}</td>
                    <td className="num">{formatInt(w.demandGap.in)} / {formatInt(w.demandGap.out)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Panel>

      <Panel title="时段趋势（固定时间桶）" description="吞吐按桶内秒数计算，含小时桶/历史日；标准与有效产能按桶内时间加权。缺测桶显示 — 及原因。" padded={false}>
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p24-trend-table">
            <thead>
              <tr>
                <th>时间桶</th>
                <th>来源</th>
                <th className="num">处理量</th>
                <th className="num">输入 / 命中 / 输出</th>
                <th className="num">请求</th>
                <th className="num">命中率</th>
                <th className="num">吞吐（输入/输出）</th>
                <th className="num">标准均值 / 有效均值</th>
              </tr>
            </thead>
            <tbody>
              {report.buckets.map((b) => (
                <tr key={b.key} className={b.source === 'empty' ? '' : ''}>
                  <td>{shortTime(b.startIso)}</td>
                  <td>{b.source === 'usage' ? <Badge tone="blue">用量桶</Badge> : b.source === 'history' ? <Badge tone="gray">历史日</Badge> : <Badge tone="amber">缺测</Badge>}</td>
                  <td className="num">{b.source === 'empty' ? <MissingCell reason="该时间桶无用量/历史数据" /> : formatInt(b.processed)}</td>
                  <td className="num">{b.source === 'empty' ? '—' : `${formatInt(b.input)} / ${formatInt(b.hit)} / ${formatInt(b.output)}`}</td>
                  <td className="num">{b.source === 'empty' ? '—' : formatInt(b.requests)}</td>
                  <td className="num">{b.hitRate != null ? formatPercent(b.hitRate) : <MissingCell reason="无输入样本" />}</td>
                  <td className="num">{b.throughputIn != null ? `${formatInt(b.throughputIn)} / ${formatInt(b.throughputOut || 0)}` : <MissingCell reason="无数据" />}</td>
                  <td className="num">{formatInt(b.standardAvg.in)}/{formatInt(b.standardAvg.out)} · {formatInt(b.effectiveAvg.in)}/{formatInt(b.effectiveAvg.out)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel
        title="维度对比"
        description="对比工厂 / 产品线 / 生产线；标准/有效产能同时展示当前快照与窗口时间加权均值；峰值取同桶聚合峰值，不相加各对象峰值。"
        actions={
          <Tabs
            items={[
              { key: 'factory', label: '工厂', count: 1 },
              { key: 'productLine', label: '产品线', count: report.byProductLine.length },
              { key: 'productionLine', label: '生产线', count: report.byLine.length },
            ]}
            value={dimTab}
            onChange={(k) => setDimTab(k as typeof dimTab)}
          />
        }
        padded={false}
      >
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p24-dim-table">
            <thead>
              <tr>
                <th>对象</th>
                <th>机型 / 配方</th>
                <th className="num">标准产能（当前 / 均值）</th>
                <th className="num">有效产能（当前 / 均值）</th>
                <th className="num">处理量</th>
                <th className="num">输入/命中/输出</th>
                <th className="num">命中率</th>
                <th className="num">请求 / 成功率</th>
                <th className="num">吞吐（输入/输出）</th>
                <th className="num">峰值（同桶聚合）</th>
                <th>覆盖 / 缺测原因</th>
              </tr>
            </thead>
            <tbody>
              {dimRows.map((r) => (
                <tr key={r.id} data-testid={`p24-dim-row-${r.id}`}>
                  <td><span className="an-cell-main">{r.code}</span><div className="an-cell-sub">{r.name}</div></td>
                  <td>{r.nodeModel || '—'}<div className="an-cell-sub">{r.recipeCode ? `配方 ${r.recipeCode}` : '—'}</div></td>
                  <td className="num">{formatInt(r.standardNow.in)}/{formatInt(r.standardNow.out)}<div className="an-cell-sub">均 {formatInt(r.standardAvg.in)}/{formatInt(r.standardAvg.out)}</div></td>
                  <td className="num">{formatInt(r.effectiveNow.in)}/{formatInt(r.effectiveNow.out)}<div className="an-cell-sub">均 {formatInt(r.effectiveAvg.in)}/{formatInt(r.effectiveAvg.out)}</div></td>
                  <td className="num">{r.missingReason ? <MissingCell reason={r.missingReason} /> : formatInt(r.processed)}</td>
                  <td className="num">{r.missingReason ? '—' : `${formatInt(r.input)} / ${formatInt(r.hit)} / ${formatInt(r.output)}`}</td>
                  <td className="num">{r.hitRate != null ? formatPercent(r.hitRate) : <MissingCell reason="无输入样本" />}</td>
                  <td className="num">{formatInt(r.requests)} / {r.successRate != null ? formatPercent(r.successRate) : '—'}</td>
                  <td className="num">{r.throughputIn != null ? `${formatInt(r.throughputIn)} / ${formatInt(r.throughputOut || 0)}` : <MissingCell reason="无用量样本" />}</td>
                  <td className="num">{r.peakIn != null ? `${formatInt(r.peakIn)} / ${formatInt(r.peakOut || 0)}` : <MissingCell reason="无样本" />}</td>
                  <td>{r.coverageNote}{r.missingReason ? <div className="an-cell-sub">缺测：{r.missingReason}</div> : null}</td>
                </tr>
              ))}
              {dimRows.length === 0 ? (
                <tr>
                  <td colSpan={11}><EmptyState title="当前筛选下无对象" description="调整产品线/生产线/机型/配方筛选或时间范围。" /></td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="口径与说明" description="与总览/对象详情一致的统计口径">
        <ul className="an-note-list">
          {report.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
          <li>处理量 = 输入 I + 输出 O；缓存命中量 H 为输入子集，不重复相加；命中率 = ΣH ÷ ΣI（仅输入样本）。</li>
          <li>标准/有效产能按时间加权积分：在扩容联验、故障/恢复、暂停、关联生效等边界切段计算；部分失效降级。</li>
          <li>速率峰值取同一时间桶内聚合吞吐的最大值，不累加各对象在不同时刻的峰值。</li>
          <li>当前角色：{can(role, 'write') ? '可写' : '只读（查看者）'}；导出为只读操作，不改变业务数据。</li>
        </ul>
      </Panel>
    </div>
  );
}