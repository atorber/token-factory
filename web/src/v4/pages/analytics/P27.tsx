import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, Tabs, EmptyState, Btn } from '../../components/ui';
import { useV4Store, getRole } from '../../mock/store';
import {
  resolveAnalyticsWindow,
  costAnalytics,
  type CostCategoryKey,
} from '../../mock/ops';
import { formatDecimal, formatInt, formatMoney, formatPercent, formatUnitCost, fmtTime as formatTime } from '../../format';
import {
  AnalyticsRangeBar,
  MissingCell,
  ExportControls,
  useAnalyticsRange,
  goAnalytics,
  shortTime,
} from './shared';

const CAT_LABELS: Record<CostCategoryKey, string> = {
  maintenance: '维护',
  fault: '故障',
  qa: '评测',
  production: '生产',
  idle: '闲置',
  unverified: '待核对',
};

const CAT_COLORS: Record<CostCategoryKey, string> = {
  maintenance: '#8b5cf6',
  fault: '#d64545',
  qa: '#c47a12',
  production: '#2366e8',
  idle: '#7b8598',
  unverified: '#94a3b8',
};

const CAT_ORDER: CostCategoryKey[] = ['maintenance', 'fault', 'qa', 'production', 'idle', 'unverified'];

export default function P27Page() {
  const state = useV4Store();
  const role = getRole();
  const { range, setRange } = useAnalyticsRange('day');
  const resolved = useMemo(() => resolveAnalyticsWindow(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const data = useMemo(() => costAnalytics(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const [resTab, setResTab] = useState<'segment' | 'model' | 'cluster' | 'group' | 'node'>('segment');
  const [prodFilter, setProdFilter] = useState<'all' | 'productLine' | 'productionLine' | 'unlinked' | 'nonProduction'>('all');
  const [segmentNode, setSegmentNode] = useState('');
  const [segmentCategory, setSegmentCategory] = useState('');
  const [basisTarget, setBasisTarget] = useState<{ kind: 'node' | 'line'; id: string } | null>(null);

  const s = data.summary;
  const hr = data.currentHourRate;
  const hrUnit = data.currentHourUnit;
  const comp = data.comparisonWindow.summary;
  const hourlyCardHours = hr.cardHours;

  const segments = useMemo(
    () =>
      data.resourceRows.filter((r) => {
        if (segmentNode && r.nodeId !== segmentNode) return false;
        if (segmentCategory && r.category !== segmentCategory) return false;
        if (basisTarget?.kind === 'node' && r.nodeId !== basisTarget.id) return false;
        if (basisTarget?.kind === 'line' && !r.basis.includes(basisTarget.id)) return false;
        return true;
      }),
    [data.resourceRows, segmentNode, segmentCategory, basisTarget],
  );

  const categoryAmount = (k: CostCategoryKey): number => {
    switch (k) {
      case 'maintenance': return s.maintenanceCost;
      case 'fault': return s.faultCost;
      case 'qa': return s.qaCost;
      case 'production': return s.productionCost;
      case 'idle': return s.idleCost;
      case 'unverified': return s.unverifiedCost;
    }
  };
  const share = (v: number) => (s.totalCost > 0 ? v / s.totalCost : null);
  const accounted = s.productionCost + s.idleCost + s.faultCost + s.maintenanceCost + s.qaCost + s.unverifiedCost;

  const resourceExportRows = data.resourceRows.map((r) => [
    r.id,
    r.categoryLabel,
    r.nodeModel || '—',
    r.clusterLabel,
    r.groupLabel,
    r.nodeId || '—',
    r.hours.toFixed(4),
    r.cards,
    r.cardHours.toFixed(4),
    r.amount.toFixed(4),
    r.lineId || '—',
    r.productLineId || '—',
    r.recipeVersionId || '—',
    r.bindingBasis || '—',
    r.basis,
  ]);
  const prodExportRows = data.productionRows.map((r) => [r.kind, r.label, r.productionCost.toFixed(4), r.otherCost.toFixed(4), r.totalCost.toFixed(4), r.segments, r.note]);

  const displayedProdRows = data.productionRows.filter((r) => prodFilter === 'all' || r.kind === prodFilter);
  const windowUnitNote = `${shortTime(data.window.startIso)}–${shortTime(data.window.endIso)}（${data.window.label}）`;

  return (
    <div className="v4-page" data-testid="page-P27">
      <PageHeader
        title="成本分析"
        subtitle={`P27 · 运营分析 · ${state.factory?.name || '—'}`}
        description="租金、分类占比、卡时、单位成本、趋势、同比环比；资源视角与生产视角引用同一明细不相加；五类成本顺序裁定：维护 > 故障 > 评测 > 生产 > 闲置，已归集 + 待核对 = 已知租金。"
        actions={
          <>
            <Badge tone="blue" dot>时钟 {formatTime(state.clock)}</Badge>
            <Badge tone={s.conservationOk ? 'green' : 'red'}>{s.conservationOk ? '五类守恒校验通过' : '守恒校验失败'}</Badge>
          </>
        }
      />

      <AnalyticsRangeBar range={range} onChange={setRange} resolved={resolved} clockIso={state.clock} />
      <div className="an-cov-note" data-testid="p27-window-note">
        当前分析窗口：{windowUnitNote} · 费用来源为在租节点租金（整机计租）· 资源/生产归属明细覆盖实时区间 {shortTime(s.liveStartIso)}–{shortTime(s.liveEndIso)}
        {s.historyDays > 0 ? `；历史日 ${s.historyDays} 天仅有总租金/生产租金/卡时汇总，五类细分不重写历史` : ''}；用量仅统计已实现小时桶（bucketEnd ≤ 时钟），未实现桶缺测不零填充，费用保留、单位成本为空。
      </div>

      <div className="v4-metric-grid">
        <Metric
          label={`当前小时成本速率（${formatTime(data.currentHourRate.windowStart).slice(0, 5)} 起 [t, t+1h)）`}
          value={formatMoney(hr.total)}
          unit="元/时"
          sub={`生产 ${formatMoney(hr.production)} + 闲置 ${formatMoney(hr.idle)} + 故障 ${formatMoney(hr.fault)} + 维护 ${formatMoney(hr.maintenance)} + 评测 ${formatMoney(hr.qa)} + 待核对 ${formatMoney(hr.unverified)}`}
          tone="blue"
          hint={`卡时 ${formatDecimal(hourlyCardHours.total)} = 生产 ${formatDecimal(hourlyCardHours.production)} + 闲置 ${formatDecimal(hourlyCardHours.idle)} + 故障 ${formatDecimal(hourlyCardHours.fault)}；当前小时桶单位成本 ${formatUnitCost(hrUnit.productionUnitCost)} / ${formatUnitCost(hrUnit.totalUnitCost)}${hrUnit.processedTokens > 0 ? `（当前小时实时处理量 ${formatInt(hrUnit.processedTokens)} Token）` : '（零处理量费用保留、单位成本空）'}`}
          testId="p27-hour-rate"
        />
        <Metric
          label={`窗口五类成本（${windowUnitNote}）`}
          value={formatMoney(s.totalCost)}
          unit="元（已知租金）"
          sub={`生产 ${formatMoney(s.productionCost)} · 闲置 ${formatMoney(s.idleCost)} · 故障 ${formatMoney(s.faultCost)} · 维护 ${formatMoney(s.maintenanceCost)} · 评测 ${formatMoney(s.qaCost)} · 待核对 ${formatMoney(s.unverifiedCost)}`}
          tone={s.conservationOk ? 'green' : 'red'}
          hint={`已归集 ${formatMoney(accounted)} + 待核对 ${formatMoney(s.unverifiedCost)} = 已知租金 ${formatMoney(s.knownRent)} · 卡时 ${formatDecimal(s.cardHoursTotal)}（生产 ${formatDecimal(s.cardHoursProduction)} / 闲置 ${formatDecimal(s.cardHoursIdle)}）`}
        />
        <Metric
          label="统一单位成本（窗口）"
          value={`${formatUnitCost(s.productionUnitCost)} / ${formatUnitCost(s.totalUnitCost)}`}
          unit="元/百万 Token（生产 / 综合）"
          sub={
            s.processedTokens > 0
              ? `生产 = 生产成本×10⁶ ÷ 处理量；综合 = 总租金×10⁶ ÷ 全厂处理量；处理量 ${formatInt(s.processedTokens)} Token`
              : `零处理量：费用保留 ${formatMoney(s.productionCost)} / ${formatMoney(s.totalCost)}，单位成本为空（—）`
          }
          tone="green"
          hint="初期只展示统一处理成本，不生成伪精确分项单价"
        />
        <Metric
          label="独立成本对照（08:00–09:00）"
          value={`${formatUnitCost(comp.productionUnitCost)} / ${formatUnitCost(comp.totalUnitCost)}`}
          unit="元/百万 Token"
          sub={`处理量 ${formatInt(comp.processedTokens)} Token · 生产 ${formatMoney(comp.productionCost)} / 总租金 ${formatMoney(comp.totalCost)} · 卡时 ${formatDecimal(comp.cardHoursTotal)}（生产 ${formatDecimal(comp.cardHoursProduction)} / 闲置 ${formatDecimal(comp.cardHoursIdle)}）`}
          tone={comp.processedTokens > 0 && comp.totalUnitCost != null ? 'green' : 'default'}
          hint={
            comp.processedTokens > 0
              ? Math.abs(comp.productionCost - 260) < 1e-6 && Math.abs(comp.idleCost - 50) < 1e-6 && comp.processedTokens === 100_000_000
                ? '符合 06 独立成本对照基线：处理量 100,000,000 Token · 32 生产卡时 + 8 闲置卡时（生产 ¥260.00 / 总租金 ¥310.00 → ¥2.60 / ¥3.10）'
                : `已实现小时桶计入：处理量 ${formatInt(comp.processedTokens)} Token（08:00–09:00 内已发生扩产占用或实时调用；重置运营场景后推进至 09:00 可核对未扩容基线 ¥2.60 / ¥3.10）`
              : '08:00–09:00 用量桶尚未实现（bucketEnd ≤ 时钟才计入）；推进时钟至 09:00 后计入该桶，届时为 1 亿 Token → 2.60 / 3.10 元/百万 Token；费用保留、单位成本为空'
          }
          testId="p27-independent-cost"
        />
      </div>

      <div className="an-inline-actions" style={{ marginBottom: 10 }}>
        <span className="v4-muted" style={{ fontSize: 12 }}>快捷窗口：</span>
        <Btn size="sm" variant="ghost" onClick={() => setRange({ kind: 'custom', startIso: '2026-12-29T08:00', endIso: '2026-12-29T09:00' })} data-testid="p27-quick-0800-0900">
          08:00–09:00 独立成本对照
        </Btn>
        <Btn size="sm" variant="ghost" onClick={() => setRange({ kind: 'hour', startIso: '', endIso: '' })}>最近完整小时</Btn>
        <Btn size="sm" variant="ghost" onClick={() => setRange({ kind: 'day', startIso: '', endIso: '' })}>今日</Btn>
      </div>

      {data.rentAnomalies.length > 0 ? (
        <div className="an-danger" data-testid="p27-rent-anomaly">
          <strong>租价异常（待核对）：</strong>
          {data.rentAnomalies.map((n) => (
            <div key={n.nodeId}>节点 {n.code}（{n.nodeId}）：小时租价 {n.hourlyPrice} — {n.issue}</div>
          ))}
        </div>
      ) : (
        <div className="an-hint" data-testid="p27-rent-ok">
          租价核对：全部在租节点均已登记正数小时租金，无缺失/零租金异常；若出现零租金需提供依据，状态证据冲突列待核对金额，不静默填入闲置。
        </div>
      )}

      <Panel
        title="分类占比与五类守恒"
        description="裁定顺序：维护 > 故障 > 评测 > 生产 > 闲置；每个在租卡时只进入一个类别；已归集金额 + 待核对金额 = 已知租金。"
      >
        <div className="an-legend">
          {CAT_ORDER.map((k) => (
            <span key={k}>
              <span className="an-legend-dot" style={{ background: CAT_COLORS[k] }} />
              {CAT_LABELS[k]}
            </span>
          ))}
        </div>
        <div className="an-bar-track" style={{ height: 18, marginBottom: 10 }} data-testid="p27-category-bar">
          {CAT_ORDER.map((k) => {
            const v = categoryAmount(k);
            const pct = s.totalCost > 0 ? (v / s.totalCost) * 100 : 0;
            if (pct <= 0) return null;
            return <div key={k} className="an-bar-fill" style={{ width: `${pct}%`, background: CAT_COLORS[k], borderRadius: 0 }} title={`${CAT_LABELS[k]} ${formatMoney(v)} (${pct.toFixed(1)}%)`} />;
          })}
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p27-category-table">
            <thead>
              <tr>
                <th>顺序</th>
                <th>成本类别</th>
                <th className="num">金额（元）</th>
                <th className="num">占总租金</th>
                <th className="num">卡时（卡·时）</th>
                <th>归属说明</th>
              </tr>
            </thead>
            <tbody>
              {CAT_ORDER.map((k, idx) => (
                <tr key={k} data-testid={`p27-category-${k}`}>
                  <td>{idx === 5 ? '—' : idx + 1}</td>
                  <td><span className="an-legend-dot" style={{ background: CAT_COLORS[k] }} /><strong>{CAT_LABELS[k]}</strong></td>
                  <td className="num">{formatMoney(categoryAmount(k))}</td>
                  <td className="num">{share(categoryAmount(k)) != null ? formatPercent(share(categoryAmount(k))!) : '—'}</td>
                  <td className="num">
                    {k === 'maintenance' ? formatDecimal(s.cardHoursMaintenance)
                      : k === 'fault' ? formatDecimal(s.cardHoursFault)
                      : k === 'qa' ? formatDecimal(s.cardHoursQa)
                      : k === 'production' ? formatDecimal(s.cardHoursProduction)
                      : k === 'idle' ? formatDecimal(s.cardHoursIdle)
                      : '—'}
                  </td>
                  <td>
                    {k === 'maintenance' ? '已明确进入计划维护且不可产的资源（顺序 1）'
                      : k === 'fault' ? '非计划故障无法生产的卡时，保留受影响产线（顺序 2）'
                      : k === 'qa' ? 'QA/配方验证专用占用（顺序 3）'
                      : k === 'production' ? '部署/预热/运行/排空/暂停未释放；无流量仍计成本；未关联产品线计入生产成本未关联项（顺序 4）'
                      : k === 'idle' ? '其他已确认在租未使用，含未入群/释放后仍在租（顺序 5）'
                      : '状态证据冲突列待核对，不静默填入闲置；与五类合计 = 已知租金'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className={`an-${s.conservationOk ? 'hint' : 'danger'}`} style={{ marginTop: 8 }} data-testid="p27-conservation">
          守恒校验：生产 {formatMoney(s.productionCost)} + 闲置 {formatMoney(s.idleCost)} + 故障 {formatMoney(s.faultCost)} + 维护 {formatMoney(s.maintenanceCost)} + 评测 {formatMoney(s.qaCost)} + 待核对 {formatMoney(s.unverifiedCost)} = {formatMoney(accounted)}，已知租金 {formatMoney(s.knownRent)}（{s.conservationOk ? '一致' : '存在差异，请核对租价/状态证据'}）。
          卡时单价 = 节点小时租金 ÷ 该时段计租卡数；分段成本 = 卡时单价 × 占用秒数 ÷ 3600；整机计租、换卡不重复收租。
        </div>
      </Panel>

      <Panel
        title="资源视角"
        description="按工厂 / 机型 / 集群 / 资源组 / 节点 / 卡展开；在租节点全覆盖，未入群/未分组保留独立分类。与生产视角引用同一明细，两条路径不可相加。"
        actions={
          <>
            <Tabs
              items={[
                { key: 'segment', label: '最小明细段', count: data.resourceRows.length },
                { key: 'model', label: '机型', count: data.resourceByModel.length },
                { key: 'cluster', label: '集群', count: data.resourceByCluster.length },
                { key: 'group', label: '资源组', count: data.resourceByGroup.length },
                { key: 'node', label: '节点', count: data.resourceByNode.length },
              ]}
              value={resTab}
              onChange={(k) => setResTab(k as typeof resTab)}
            />
          </>
        }
        padded={false}
      >
        <div style={{ padding: '8px 12px 0' }}>
          <ExportControls
            filenameBase="p27-cost-resource"
            role={role}
            filters={`资源视角=${resTab}; 节点=${segmentNode || '全部'}; 类别=${segmentCategory || '全部'}`}
            unit="金额=元；时长=小时；卡时=卡·时"
            timeText={state.clock}
            coverage={`实时区间 ${shortTime(s.liveStartIso)}–${shortTime(s.liveEndIso)}；历史日 ${s.historyDays} 天仅汇总`}
            headers={['明细ID', '类别', '机型', '集群', '资源组', '节点', '时长(h)', '计租卡数', '卡时', '金额', '生产线', '产品线', '配方', '关联依据', '分摊依据']}
            rows={resourceExportRows}
            testIdPrefix="p27-export-resource"
          />
          {resTab === 'segment' ? (
            <div className="an-filter-bar" style={{ marginTop: 6 }}>
              <label>
                节点
                <select className="an-filter-select" value={segmentNode} onChange={(e) => { setSegmentNode(e.target.value); setBasisTarget(null); }} data-testid="p27-seg-node">
                  <option value="">全部</option>
                  {state.nodes.map((n) => (
                    <option key={n.id} value={n.id}>{n.code}</option>
                  ))}
                </select>
              </label>
              <label>
                类别
                <select className="an-filter-select" value={segmentCategory} onChange={(e) => setSegmentCategory(e.target.value)} data-testid="p27-seg-category">
                  <option value="">全部</option>
                  {CAT_ORDER.map((k) => (
                    <option key={k} value={k}>{CAT_LABELS[k]}</option>
                  ))}
                </select>
              </label>
              {basisTarget ? (
                <Badge tone="blue">
                  归属依据定位：{basisTarget.kind === 'node' ? `节点 ${basisTarget.id}` : `生产线 ${basisTarget.id}`}{' '}
                  <button type="button" className="v4-link-btn" onClick={() => setBasisTarget(null)}>清除</button>
                </Badge>
              ) : null}
              <span className="v4-muted">整机计租；换卡不重复收租；节点租价变化/故障/维护/暂停按边界分段</span>
            </div>
          ) : null}
        </div>

        <div style={{ overflowX: 'auto' }}>
          {resTab === 'segment' ? (
            <table className="v4-table" data-testid="p27-resource-segment-table">
              <thead>
                <tr>
                  <th>明细</th>
                  <th>类别</th>
                  <th>节点 / 机型</th>
                  <th>集群 / 资源组</th>
                  <th>时段</th>
                  <th className="num">时长(h)</th>
                  <th className="num">计租卡</th>
                  <th className="num">卡时</th>
                  <th className="num">金额（元）</th>
                  <th>生产线 / 产品线 / 配方</th>
                  <th>归属依据（生产视角互查）</th>
                </tr>
              </thead>
              <tbody>
                {segments.map((r) => (
                  <tr key={r.id} data-testid={`p27-seg-${r.id}`}>
                    <td>{r.id}</td>
                    <td><Badge tone={r.category === 'production' ? 'blue' : r.category === 'idle' ? 'gray' : r.category === 'fault' ? 'red' : r.category === 'maintenance' ? 'amber' : r.category === 'qa' ? 'amber' : 'gray'}>{r.categoryLabel}</Badge></td>
                    <td>{state.nodes.find((n) => n.id === r.nodeId)?.code || r.nodeId}<div className="an-cell-sub">{r.nodeModel}</div></td>
                    <td>{r.clusterLabel}<div className="an-cell-sub">{r.groupLabel}</div></td>
                    <td>{r.basis.split(' · ')[0]}</td>
                    <td className="num">{r.hours.toFixed(2)}</td>
                    <td className="num">{r.cards}</td>
                    <td className="num">{r.cardHours.toFixed(2)}</td>
                    <td className="num">{r.amount.toFixed(2)}</td>
                    <td>{r.lineId || '—'}<div className="an-cell-sub">{r.productLineId || '未关联'} · {r.recipeVersionId || '—'}</div></td>
                    <td>
                      {r.bindingBasis || '未关联'}
                      <div className="an-cell-sub">{r.basis}</div>
                    </td>
                  </tr>
                ))}
                {segments.length === 0 ? (
                  <tr>
                    <td colSpan={11}><MissingCell reason="当前实时区间无费用明细段（窗口仅覆盖历史日或无在租节点）" /></td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          ) : null}

          {resTab === 'model' ? (
            <table className="v4-table" data-testid="p27-resource-model-table">
              <thead>
                <tr>
                  <th>机型</th>
                  <th className="num">维护</th>
                  <th className="num">故障</th>
                  <th className="num">评测</th>
                  <th className="num">生产</th>
                  <th className="num">闲置</th>
                  <th className="num">待核对</th>
                  <th className="num">合计（元）</th>
                  <th>互查</th>
                </tr>
              </thead>
              <tbody>
                {data.resourceByModel.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.label}</strong></td>
                    <td className="num">{formatMoney(r.maintenance)}</td>
                    <td className="num">{formatMoney(r.fault)}</td>
                    <td className="num">{formatMoney(r.qa)}</td>
                    <td className="num">{formatMoney(r.production)}</td>
                    <td className="num">{formatMoney(r.idle)}</td>
                    <td className="num">{formatMoney(r.unverified)}</td>
                    <td className="num"><strong>{formatMoney(r.total)}</strong></td>
                    <td><button type="button" className="v4-link-btn" onClick={() => { setResTab('node'); }}>查看节点 →</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          {resTab === 'cluster' ? (
            <table className="v4-table" data-testid="p27-resource-cluster-table">
              <thead>
                <tr>
                  <th>集群</th>
                  <th className="num">维护</th>
                  <th className="num">故障</th>
                  <th className="num">评测</th>
                  <th className="num">生产</th>
                  <th className="num">闲置</th>
                  <th className="num">待核对</th>
                  <th className="num">合计（元）</th>
                </tr>
              </thead>
              <tbody>
                {data.resourceByCluster.map((r) => (
                  <tr key={r.id}>
                    <td>{r.label}{r.id === 'NO_CLUSTER' ? <Badge tone="amber">未入集群</Badge> : null}</td>
                    <td className="num">{formatMoney(r.maintenance)}</td>
                    <td className="num">{formatMoney(r.fault)}</td>
                    <td className="num">{formatMoney(r.qa)}</td>
                    <td className="num">{formatMoney(r.production)}</td>
                    <td className="num">{formatMoney(r.idle)}</td>
                    <td className="num">{formatMoney(r.unverified)}</td>
                    <td className="num"><strong>{formatMoney(r.total)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          {resTab === 'group' ? (
            <table className="v4-table" data-testid="p27-resource-group-table">
              <thead>
                <tr>
                  <th>资源组</th>
                  <th className="num">维护</th>
                  <th className="num">故障</th>
                  <th className="num">评测</th>
                  <th className="num">生产</th>
                  <th className="num">闲置</th>
                  <th className="num">待核对</th>
                  <th className="num">合计（元）</th>
                </tr>
              </thead>
              <tbody>
                {data.resourceByGroup.map((r) => (
                  <tr key={r.id}>
                    <td>{r.label}{r.id === 'NO_GROUP' ? <Badge tone="amber">未分组</Badge> : null}</td>
                    <td className="num">{formatMoney(r.maintenance)}</td>
                    <td className="num">{formatMoney(r.fault)}</td>
                    <td className="num">{formatMoney(r.qa)}</td>
                    <td className="num">{formatMoney(r.production)}</td>
                    <td className="num">{formatMoney(r.idle)}</td>
                    <td className="num">{formatMoney(r.unverified)}</td>
                    <td className="num"><strong>{formatMoney(r.total)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          {resTab === 'node' ? (
            <table className="v4-table" data-testid="p27-resource-node-table">
              <thead>
                <tr>
                  <th>节点</th>
                  <th>机型 / 集群 / 资源组</th>
                  <th className="num">维护</th>
                  <th className="num">故障</th>
                  <th className="num">评测</th>
                  <th className="num">生产</th>
                  <th className="num">闲置</th>
                  <th className="num">待核对</th>
                  <th className="num">合计（元）</th>
                  <th>互查归属</th>
                </tr>
              </thead>
              <tbody>
                {data.resourceByNode.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.label}</strong><div className="an-cell-sub">{r.id}</div></td>
                    <td>{r.nodeModel}<div className="an-cell-sub">{r.cluster} · {r.group}</div></td>
                    <td className="num">{formatMoney(r.maintenance)}</td>
                    <td className="num">{formatMoney(r.fault)}</td>
                    <td className="num">{formatMoney(r.qa)}</td>
                    <td className="num">{formatMoney(r.production)}</td>
                    <td className="num">{formatMoney(r.idle)}</td>
                    <td className="num">{formatMoney(r.unverified)}</td>
                    <td className="num"><strong>{formatMoney(r.total)}</strong></td>
                    <td>
                      <button type="button" className="v4-link-btn" data-testid={`p27-node-basis-${r.id}`} onClick={() => { setBasisTarget({ kind: 'node', id: r.id }); setResTab('segment'); setSegmentNode(''); setSegmentCategory(''); }}>
                        查看明细段（归属依据）→
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      </Panel>

      <Panel
        title="生产视角（另列非生产费用）"
        description="按工厂 / 产品线 / 生产线 / 配方版本 / 实例查看；产品线成本 = 关联期间生产线生产成本之和；未关联产线成本计入生产成本未关联项；与资源视角引用同一明细，两条路径不可相加。"
        actions={
          <div className="an-inline-actions">
            <select className="an-filter-select" value={prodFilter} onChange={(e) => setProdFilter(e.target.value as typeof prodFilter)} data-testid="p27-prod-filter">
              <option value="all">全部</option>
              <option value="productLine">产品线</option>
              <option value="productionLine">生产线</option>
              <option value="unlinked">生产成本未关联项</option>
              <option value="nonProduction">非生产费用</option>
            </select>
          </div>
        }
        padded={false}
      >
        <div style={{ padding: '8px 12px 0' }}>
          <ExportControls
            filenameBase="p27-cost-production"
            role={role}
            filters={`生产视角=${prodFilter}`}
            unit="金额=元；卡时=卡·时"
            timeText={state.clock}
            coverage={`实时区间 ${shortTime(s.liveStartIso)}–${shortTime(s.liveEndIso)}；与资源视角同一明细`}
            headers={['类别', '对象', '生产成本', '非生产费用', '合计', '明细段数', '归属依据']}
            rows={prodExportRows}
            testIdPrefix="p27-export-production"
          />
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p27-production-table">
            <thead>
              <tr>
                <th>视角行</th>
                <th>对象</th>
                <th className="num">生产成本</th>
                <th className="num">非生产费用（另列）</th>
                <th className="num">合计（元）</th>
                <th className="num">明细段数</th>
                <th>归属依据 / 互查</th>
              </tr>
            </thead>
            <tbody>
              <tr data-testid="p27-production-summary">
                <td><Badge tone="blue">汇总</Badge></td>
                <td><span className="an-cell-main">生产成本合计（产品线层汇总）+ 非生产费用（另列）</span></td>
                <td className="num">{formatMoney(s.productionCost)}</td>
                <td className="num">{formatMoney(data.nonProductionTotal)}</td>
                <td className="num"><strong>{formatMoney(s.productionCost + data.nonProductionTotal)}</strong></td>
                <td className="num">{data.productionRows.filter((r) => r.kind === 'productLine').length} 产品线 + 非生产</td>
                <td>产品线行为汇总层；生产线行为其下钻明细（与产品线行引用同一明细，不重复求和）；总合计 = 总租金 {formatMoney(s.totalCost)}（与资源视角一致，不可相加）</td>
              </tr>
              {displayedProdRows.map((r) => (
                <tr key={r.id} data-testid={`p27-prod-row-${r.id}`}>
                  <td>
                    <Badge tone={r.kind === 'productLine' ? 'blue' : r.kind === 'productionLine' ? 'green' : r.kind === 'unlinked' ? 'amber' : 'gray'}>
                      {r.kind === 'productLine' ? '产品线' : r.kind === 'productionLine' ? '生产线' : r.kind === 'unlinked' ? '生产成本未关联项' : '非生产费用'}
                    </Badge>
                  </td>
                  <td><span className="an-cell-main">{r.label}</span></td>
                  <td className="num">{formatMoney(r.productionCost)}</td>
                  <td className="num">{formatMoney(r.otherCost)}</td>
                  <td className="num"><strong>{formatMoney(r.totalCost)}</strong></td>
                  <td className="num">{r.segments}</td>
                  <td>
                    {r.note}
                    {r.kind === 'productionLine' ? (
                      <button type="button" className="v4-link-btn" style={{ marginLeft: 6 }} onClick={() => { setBasisTarget({ kind: 'line', id: r.id.replace('LINE-', '') }); setResTab('segment'); setSegmentNode(''); setSegmentCategory(''); }}>
                        互查资源明细 →
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {displayedProdRows.length === 0 ? (
                <tr>
                  <td colSpan={7}><MissingCell reason="当前实时区间无生产/非生产费用明细" /></td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="an-hint" style={{ margin: '10px 12px' }}>
          生产视角合计（生产成本 {formatMoney(s.productionCost)} + 非生产费用 {formatMoney(data.nonProductionTotal)}）与资源视角合计（{formatMoney(s.totalCost)}）引用同一批最小明细段，是同一总租金的不同归属路径，禁止相加。未关联产线生产成本 {formatMoney(data.unlinkedProductionCost)} 已单列为生产成本未关联项。
        </div>
      </Panel>

      <Panel title="成本趋势与同比 / 环比" description="历史日趋势与比较；趋势变化 = (本期 − 对比期) ÷ 对比期，零基数展示绝对差额；单位成本零处理量保持空值。" padded={false}>
        <div className="an-grid-2" style={{ padding: '10px 12px' }}>
          <div>
            <div className="an-cell-sub" style={{ marginBottom: 4 }}>同比 / 环比（当前窗口总租金 vs 历史日）</div>
            <table className="v4-table" data-testid="p27-comparison-table">
              <thead>
                <tr>
                  <th>对比</th>
                  <th>基期日期</th>
                  <th className="num">基期总租金</th>
                  <th className="num">本期</th>
                  <th className="num">差额</th>
                  <th className="num">变化率</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>环比（昨日）</td>
                  <td>{data.comparisons.yesterday?.date || '—'}</td>
                  <td className="num">{data.comparisons.yesterday ? formatMoney(data.comparisons.yesterday.totalCost) : '—'}</td>
                  <td className="num">{formatMoney(data.comparisons.MoM.current)}</td>
                  <td className="num">{data.comparisons.MoM.diff != null ? formatMoney(data.comparisons.MoM.diff) : '—'}</td>
                  <td className="num">{data.comparisons.MoM.ratio != null ? formatPercent(data.comparisons.MoM.ratio) : <MissingCell reason={data.comparisons.MoM.note} />}</td>
                </tr>
                <tr>
                  <td>同比（上周同日）</td>
                  <td>{data.comparisons.sameDayLastWeek?.date || '—'}</td>
                  <td className="num">{data.comparisons.sameDayLastWeek ? formatMoney(data.comparisons.sameDayLastWeek.totalCost) : '—'}</td>
                  <td className="num">{formatMoney(data.comparisons.YoY.current)}</td>
                  <td className="num">{data.comparisons.YoY.diff != null ? formatMoney(data.comparisons.YoY.diff) : '—'}</td>
                  <td className="num">{data.comparisons.YoY.ratio != null ? formatPercent(data.comparisons.YoY.ratio) : <MissingCell reason={data.comparisons.YoY.note} />}</td>
                </tr>
                <tr>
                  <td>昨日单位成本（生产/综合）</td>
                  <td>{data.comparisons.yesterday?.date || '—'}</td>
                  <td className="num" colSpan={2}>
                    {data.comparisons.yesterday && data.comparisons.yesterday.productionUnitCost != null
                      ? `${formatUnitCost(data.comparisons.yesterday.productionUnitCost)} / ${formatUnitCost(data.comparisons.yesterday.totalUnitCost)}`
                      : <MissingCell reason="零处理量或历史缺失，单位成本为空" />}
                  </td>
                  <td className="num" colSpan={2}>
                    {data.comparisons.yesterday ? `处理量 ${formatInt(data.comparisons.yesterday.processed)}` : '—'}
                  </td>
                </tr>
              </tbody>
            </table>
            <div className="an-hint" style={{ marginTop: 8 }}>
              当前窗口标注：{windowUnitNote}；历史日按 history.daily 整日统计（昨日 {formatMoney(data.comparisons.yesterday?.totalCost ?? 0)} = 生产 {formatMoney(data.comparisons.yesterday?.productionCost ?? 0)} + 非生产）。本期与历史日窗口口径不同时仅作趋势参考。
            </div>
          </div>
          <div>
            <div className="an-cell-sub" style={{ marginBottom: 4 }}>近 14 日趋势</div>
            <div style={{ overflowX: 'auto', maxHeight: 300, overflowY: 'auto' }}>
              <table className="v4-table" data-testid="p27-trend-table">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th className="num">总租金</th>
                    <th className="num">生产成本</th>
                    <th className="num">处理量</th>
                    <th className="num">单位成本（生产/综合）</th>
                    <th className="num">卡时（总/生产/闲置）</th>
                  </tr>
                </thead>
                <tbody>
                  {data.trend.map((d) => (
                    <tr key={d.date}>
                      <td>{d.date}</td>
                      <td className="num">{formatMoney(d.totalCost)}</td>
                      <td className="num">{formatMoney(d.productionCost)}</td>
                      <td className="num">{formatInt(d.processed)}</td>
                      <td className="num">{formatUnitCost(d.productionUnitCost)} / {formatUnitCost(d.totalUnitCost)}</td>
                      <td className="num">{d.cardHours} / {d.prodCardHours} / {d.idleCardHours}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </Panel>

      <Panel title="口径、归属与历史分段说明">
        <ul className="an-note-list">
          {data.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
          {s.notes.map((n, i) => (
            <li key={`s-${i}`}>{n}</li>
          ))}
          <li>统一单位成本：生产单位成本 = 同范围生产成本 × 10⁶ ÷ 业务处理量；综合单位成本 = 工厂总租金 × 10⁶ ÷ 全厂业务 Token 处理量；零处理量保留费用、单位成本为空。</li>
          <li>整机计租：节点全部计租卡共享整机租金；换卡不增加同一槽位租金（换卡保留原卡历史，不重复收租）；租价变更/重关联/故障/维护/暂停按发生边界切段，历史段不被后续变更重写。</li>
          <li>客户、应用与请求均不分摊租金；销售金额不在本页展示。</li>
        </ul>
      </Panel>
    </div>
  );
}