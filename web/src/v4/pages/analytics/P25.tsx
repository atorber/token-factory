import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, Tabs, EmptyState, Btn, StatusBadge } from '../../components/ui';
import { useV4Store, getRole } from '../../mock/store';
import {
  resolveAnalyticsWindow,
  efficiencyAnalytics,
} from '../../mock/ops';
import { formatDecimal, formatInt, formatPercent, fmtTime as formatTime } from '../../format';
import {
  AnalyticsRangeBar,
  MissingCell,
  CompareHint,
  ExportControls,
  useAnalyticsRange,
  goAnalytics,
  shortTime,
} from './shared';

export default function P25Page() {
  const state = useV4Store();
  const role = getRole();
  const { range, setRange } = useAnalyticsRange('day');
  const resolved = useMemo(() => resolveAnalyticsWindow(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const [productLineId, setProductLineId] = useState('');
  const [lineId, setLineId] = useState('');
  const [nodeModel, setNodeModel] = useState('');
  const [recipeId, setRecipeId] = useState('');
  const [tab, setTab] = useState<'productLine' | 'productionLine' | 'model' | 'recipe' | 'card'>('productionLine');
  const filter = useMemo(
    () => ({ productLineId: productLineId || undefined, lineId: lineId || undefined, nodeModel: nodeModel || undefined, recipeId: recipeId || undefined }),
    [productLineId, lineId, nodeModel, recipeId],
  );
  const data = useMemo(
    () => efficiencyAnalytics(state, range.kind, { startIso: range.startIso, endIso: range.endIso }, filter),
    [state, range, filter],
  );

  if (state.nodes.length === 0) {
    return (
      <div className="v4-page" data-testid="page-P25">
        <PageHeader title="效率分析" subtitle="P25 · 运营分析" description="部署率、计算利用率、显存利用率、产能利用率与单卡效率。" />
        <EmptyState
          title="当前场景尚无算力节点"
          description="从零建厂场景登记节点并完成接管、建线后，效率分析可计算部署率与利用率。"
          action={<Btn variant="primary" onClick={() => goAnalytics('/compute/centers')}>前往算力中心</Btn>}
        />
      </div>
    );
  }

  const f = data.factoryRow;
  const tableRows = tab === 'productLine' ? data.byProductLine : tab === 'productionLine' ? data.byLine : tab === 'model' ? data.byModel : tab === 'recipe' ? data.byRecipe : data.byCard;
  const exportRows = tableRows.map((r) => [
    r.code,
    r.name,
    r.nodeModel || '—',
    r.recipeCode || '—',
    r.status || '—',
    r.totalCards,
    r.occupiedCards,
    r.deploymentRate != null ? formatPercent(r.deploymentRate) : '—',
    r.computeUtil != null ? formatPercent(r.computeUtil) : '—',
    r.memUtil != null ? formatPercent(r.memUtil) : '—',
    r.capacityUtilIn != null ? formatPercent(r.capacityUtilIn) : '—',
    r.capacityUtilOut != null ? formatPercent(r.capacityUtilOut) : '—',
    r.processedPerCardHour != null ? formatInt(r.processedPerCardHour) : '—',
    `${formatInt(r.stdPerCard.in)}/${formatInt(r.stdPerCard.out)}`,
    `${formatInt(r.effPerCard.in)}/${formatInt(r.effPerCard.out)}`,
    r.actualThroughputIn != null ? formatInt(r.actualThroughputIn) : '—',
    r.actualThroughputOut != null ? formatInt(r.actualThroughputOut) : '—',
    r.paused ? '是' : '否',
    r.coverageNote,
    r.missingReason || '—',
  ]);

  return (
    <div className="v4-page" data-testid="page-P25">
      <PageHeader
        title="效率分析"
        subtitle={`P25 · 运营分析 · ${state.factory?.name || '—'}`}
        description="部署率、计算与显存利用率、产能利用率、单卡效率；按工厂/产品线/生产线/单卡及机型与配方比较；暂停计入部署率与成本；缺测仅取共同覆盖区间；分离线分别列 P 输入效率、D 输出效率与联合产能。"
        actions={
          <>
            <Badge tone="blue" dot>时钟 {formatTime(state.clock)}</Badge>
            <ExportControls
              filenameBase="p25-efficiency"
              role={role}
              filters={`维度=${tab}; 产品线=${productLineId || '全部'}; 生产线=${lineId || '全部'}; 机型=${nodeModel || '全部'}; 配方=${recipeId || '全部'}`}
              unit="部署率/利用率=%；单卡效率=Token/s/卡；周期处理量=Token/卡时"
              timeText={state.clock}
              coverage={f.coverageNote}
              headers={['编码', '名称', '机型', '配方', '状态', '总卡数', '占用卡数', '部署率', '计算利用率', '显存利用率', '产能利用率(输入)', '产能利用率(输出)', '周期处理量/卡时', '标准单卡效率(输入/输出)', '有效单卡效率(输入/输出)', '实际吞吐/卡(输入)', '实际吞吐/卡(输出)', '暂停', '监控覆盖', '缺测原因']}
              rows={exportRows}
              testIdPrefix="p25-export"
            />
          </>
        }
      />

      <AnalyticsRangeBar range={range} onChange={setRange} resolved={resolved} clockIso={state.clock} />

      <div className="an-filter-bar">
        <label>
          产品线
          <select className="an-filter-select" value={productLineId} onChange={(e) => setProductLineId(e.target.value)} data-testid="p25-filter-pl">
            <option value="">全部</option>
            {state.productLines.map((pl) => (
              <option key={pl.id} value={pl.id}>{pl.code} {pl.name}</option>
            ))}
          </select>
        </label>
        <label>
          生产线
          <select className="an-filter-select" value={lineId} onChange={(e) => setLineId(e.target.value)} data-testid="p25-filter-line">
            <option value="">全部</option>
            {state.productionLines.map((l) => (
              <option key={l.id} value={l.id}>{l.code} {l.name}</option>
            ))}
          </select>
        </label>
        <label>
          机型
          <select className="an-filter-select" value={nodeModel} onChange={(e) => setNodeModel(e.target.value)} data-testid="p25-filter-model">
            <option value="">全部</option>
            {Array.from(new Set(state.productionLines.map((l) => l.nodeModel))).map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>
        <label>
          配方
          <select className="an-filter-select" value={recipeId} onChange={(e) => setRecipeId(e.target.value)} data-testid="p25-filter-recipe">
            <option value="">全部</option>
            {state.recipes.map((r) => (
              <option key={r.id} value={r.id}>{r.code} {r.name}</option>
            ))}
          </select>
        </label>
      </div>

      <CompareHint>{data.comparisonNote}</CompareHint>
      <div className="an-cov-note" data-testid="p25-coverage">
        监控覆盖：{data.coverage.missing ? data.coverage.missingReason : `${shortTime(data.coverage.firstSampleAt)}–${shortTime(data.coverage.lastSampleAt)}，样本 ${data.coverage.sampleCount} 条，覆盖 ${data.coverage.coveredSeconds} / ${data.coverage.totalSeconds} 秒`}；
        缺测仅取共同覆盖区间，不伪造数据。窗口 {shortTime(data.window.startIso)}–{shortTime(data.window.endIso)}（{data.window.label}）。
      </div>

      <div className="v4-metric-grid">
        <Metric
          label="部署率（当前）"
          value={f.deploymentRate != null ? formatPercent(f.deploymentRate) : '—'}
          sub={`占用 ${f.occupiedCards} / ${f.totalCards} 卡 · ${f.extra}`}
          tone="blue"
          hint={`暂停保留占用并计入部署率与成本：${f.paused ? '当前有暂停产线' : '无'}`}
        />
        <Metric
          label="计算 / 显存利用率"
          value={f.computeUtil != null ? formatPercent(f.computeUtil) : '—'}
          sub={f.memUtil != null ? `显存利用率 ${formatPercent(f.memUtil)}` : f.missingReason || '窗口内无监控样本'}
          tone="green"
          hint={`样本 ${f.sampleCount} 条 · ${f.coverageNote}`}
        />
        <Metric
          label="产能利用率（输入 / 输出）"
          value={f.capacityUtilIn != null ? `${formatPercent(f.capacityUtilIn)} / ${formatPercent(f.capacityUtilOut)}` : '—'}
          sub={f.capacityUtilIn == null ? f.missingReason || '窗口内无用量样本' : '处理量 ÷ Σ(有效产能 × 有效秒数)，有效产能按时间加权'}
        />
        <Metric
          label="单卡效率（周期处理量/占用卡时）"
          value={f.processedPerCardHour != null ? formatInt(f.processedPerCardHour) : '—'}
          unit={f.processedPerCardHour != null ? 'Token/卡时' : undefined}
          sub={f.processedPerCardHour == null ? f.missingReason || '占用卡时为 0 或无用量' : `标准单卡 ${formatInt(f.stdPerCard.in)}/${formatInt(f.stdPerCard.out)} Token/s · 有效单卡 ${formatInt(f.effPerCard.in)}/${formatInt(f.effPerCard.out)}`}
        />
      </div>

      <Panel
        title="效率明细"
        description="按产品线 / 生产线 / 机型 / 配方 / 单卡查看；单卡吞吐为部署折算均值，单卡硬件监控使用设备实测样本。"
        actions={
          <Tabs
            items={[
              { key: 'productLine', label: '产品线', count: data.byProductLine.length },
              { key: 'productionLine', label: '生产线', count: data.byLine.length },
              { key: 'model', label: '按机型比较', count: data.byModel.length },
              { key: 'recipe', label: '按配方比较', count: data.byRecipe.length },
              { key: 'card', label: '单卡', count: data.byCard.length },
            ]}
            value={tab}
            onChange={(k) => setTab(k as typeof tab)}
          />
        }
        padded={false}
      >
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p25-table">
            <thead>
              <tr>
                <th>对象</th>
                <th>机型 / 配方 / 状态</th>
                <th className="num">总卡 / 占用卡</th>
                <th className="num">部署率</th>
                <th className="num">计算利用率</th>
                <th className="num">显存利用率</th>
                <th className="num">产能利用率（输入/输出）</th>
                <th className="num">处理量/卡时</th>
                <th className="num">标准单卡效率（输入/输出）</th>
                <th className="num">有效单卡效率（输入/输出）</th>
                <th className="num">实际吞吐/卡（输入/输出）</th>
                <th>暂停/备注</th>
                <th>覆盖 / 缺测</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((r) => (
                <tr key={r.id} data-testid={`p25-row-${r.id}`}>
                  <td><span className="an-cell-main">{r.code}</span><div className="an-cell-sub">{r.name}{r.extra ? ` · ${r.extra}` : ''}</div></td>
                  <td>
                    {r.nodeModel || '—'}
                    <div className="an-cell-sub">{r.recipeCode ? `配方 ${r.recipeCode} · ` : ''}{r.status ? <StatusBadge status={r.status} /> : '—'}</div>
                  </td>
                  <td className="num">{r.totalCards} / {r.occupiedCards}</td>
                  <td className="num">{r.deploymentRate != null ? formatPercent(r.deploymentRate) : <MissingCell reason="无卡" />}</td>
                  <td className="num">{r.computeUtil != null ? formatPercent(r.computeUtil) : <MissingCell reason={r.missingReason || '窗口内无监控样本'} />}</td>
                  <td className="num">{r.memUtil != null ? formatPercent(r.memUtil) : <MissingCell reason={r.missingReason || '窗口内无监控样本'} />}</td>
                  <td className="num">
                    {r.capacityUtilIn != null ? `${formatPercent(r.capacityUtilIn)} / ${formatPercent(r.capacityUtilOut)}` : <MissingCell reason={r.missingReason || '无用量样本'} />}
                  </td>
                  <td className="num">{r.processedPerCardHour != null ? formatInt(r.processedPerCardHour) : <MissingCell reason={r.missingReason || '无占用卡时'} />}</td>
                  <td className="num">{formatInt(r.stdPerCard.in)} / {formatInt(r.stdPerCard.out)}</td>
                  <td className="num">{formatInt(r.effPerCard.in)} / {formatInt(r.effPerCard.out)}</td>
                  <td className="num">{r.actualThroughputIn != null ? `${formatInt(r.actualThroughputIn)} / ${formatInt(r.actualThroughputOut || 0)}` : <MissingCell reason="无用量样本" />}</td>
                  <td>{r.paused ? <Badge tone="amber">暂停（计入部署率/成本）</Badge> : <span className="v4-muted">—</span>}</td>
                  <td>{r.coverageNote}{r.missingReason ? <div className="an-cell-sub">缺测：{r.missingReason}</div> : null}</td>
                </tr>
              ))}
              {tableRows.length === 0 ? (
                <tr>
                  <td colSpan={13}><EmptyState title="当前筛选下无对象" description="调整筛选或时间范围。" /></td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Panel>

      {tab !== 'card' ? (
        <Panel title="产线角色效率（P/D 分离与联合产能）" description="分离线分别列示 P 输入效率、D 输出效率与联合产能；联合产能只计一次，避免重复分摊相加。混合部署同列输入/输出效率。">
          <div style={{ overflowX: 'auto' }}>
            <table className="v4-table" data-testid="p25-role-table">
              <thead>
                <tr>
                  <th>生产线</th>
                  <th>拓扑</th>
                  <th>角色</th>
                  <th className="num">实例（总数/健康）</th>
                  <th className="num">输入效率（每单元 Token/s）</th>
                  <th className="num">输出效率（每单元 Token/s）</th>
                  <th className="num">联合产能（有效，输入/输出）</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                {data.byLine.flatMap((line) =>
                  line.roleBreakdown.map((rb, idx) => (
                    <tr key={`${line.id}-${rb.role}-${idx}`} data-testid={`p25-role-${line.id}-${rb.role}-${idx}`}>
                      {idx === 0 ? (
                        <>
                          <td rowSpan={line.roleBreakdown.length}><span className="an-cell-main">{line.code}</span><div className="an-cell-sub">{line.name}</div></td>
                          <td rowSpan={line.roleBreakdown.length}>{line.recipeCode ? `配方 ${line.recipeCode}` : '—'}<div className="an-cell-sub">{line.nodeModel}</div></td>
                        </>
                      ) : null}
                      <td><Badge tone={rb.role === 'P' ? 'blue' : rb.role === 'D' ? 'green' : 'gray'}>{rb.label}</Badge></td>
                      <td className="num">{rb.instances} / {rb.healthy}</td>
                      <td className="num">{rb.inputEfficiency != null ? formatDecimal(rb.inputEfficiency, 0) : <MissingCell reason="无有效输入或该角色不适用" />}</td>
                      <td className="num">{rb.outputEfficiency != null ? formatDecimal(rb.outputEfficiency, 0) : <MissingCell reason="无有效输出或该角色不适用" />}</td>
                      <td className="num">{rb.jointCapacity ? `${formatInt(rb.jointCapacity.in)} / ${formatInt(rb.jointCapacity.out)}` : '—（不与 P/D 行相加）'}</td>
                      <td>{rb.note}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}

      <Panel title="口径与说明">
        <ul className="an-note-list">
          {data.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
          <li>部署率 = 生产线占用卡数（含暂停/预热占用）÷ 当前工厂总卡数；历史按占用卡时计算。</li>
          <li>计算利用率按采样时长加权，不同厂商指标分列并附监控覆盖率；显存利用率 = 已用显存之和 ÷ 总显存。</li>
          <li>产能利用率 = 处理量 ÷ Σ(有效产能 × 有效秒数)；缺测仅取共同覆盖区间；单卡效率的标准/有效/实际吞吐 ÷ 对应部署卡数。</li>
          <li>暂停占用计入部署率/成本；分离线 P 输入效率、D 输出效率与联合产能分列，不对同一联合能力重复分摊相加。</li>
        </ul>
      </Panel>
    </div>
  );
}