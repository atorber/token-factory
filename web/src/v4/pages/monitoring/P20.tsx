import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, StatusBadge, Btn, EmptyState, Tabs } from '../../components/ui';
import { useV4Store } from '../../mock/store';
import {
  resolveMonitorWindow,
  lineMonitorRows,
  lineEvents,
  monitorCoverage,
} from '../../mock/ops';
import { formatDecimal, formatInt, formatPercent, fmtTime as formatTime } from '../../format';
import { RangeBar, MissingValue, MissingBanner, useMonitoringRange, go, monoTime } from './shared';

export default function P20Page() {
  const state = useV4Store();
  const { range, setRange, query } = useMonitoringRange('15m');
  const resolved = useMemo(() => resolveMonitorWindow(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const startIso = resolved.startIso;
  const endIso = resolved.endIso;
  const rows = useMemo(() => lineMonitorRows(state, startIso, endIso), [state, startIso, endIso]);
  const coverage = useMemo(() => monitorCoverage(state, startIso, endIso), [state, startIso, endIso]);
  const focusLine = query.get('line') || '';
  const [selectedId, setSelectedId] = useState(focusLine || rows[0]?.lineId || '');
  const [detailTab, setDetailTab] = useState<'instances' | 'events' | 'logs' | 'roles'>('instances');

  if (state.productionLines.length === 0) {
    return (
      <div className="v4-page" data-testid="page-P20">
        <PageHeader title="生产线监控" subtitle="P20 · 生产监控" description="各角色健康实例、吞吐、命中率、队列、并发与传输瓶颈。" />
        <EmptyState
          title="当前场景尚无生产线"
          description="从零建厂场景需先在 P07/P08/P09 完成配方与基线，再于 P11 建设生产线。"
          action={<Btn variant="primary" onClick={() => go('/production/lines')}>前往生产线</Btn>}
        />
      </div>
    );
  }

  const selected = rows.find((r) => r.lineId === selectedId) || rows[0];
  const selectedRaw = selected ? state.productionLines.find((l) => l.id === selected.lineId) : null;
  const events = selected ? lineEvents(state, selected.lineId, startIso, endIso) : [];
  const instances = selected ? state.instances.filter((i) => i.lineId === selected.lineId) : [];
  const nodes = selected && selectedRaw ? state.nodes.filter((n) => selectedRaw.nodeIds.includes(n.id)) : [];
  const healthyInstances = rows.reduce((a, r) => a + r.roleCounts.reduce((b, x) => b + x.healthy, 0), 0);
  const targetInstances = rows.reduce((a, r) => a + r.roleCounts.reduce((b, x) => b + x.target, 0), 0);
  const totalEffective = rows.reduce((acc, r) => ({ in: acc.in + r.effective.in, out: acc.out + r.effective.out }), { in: 0, out: 0 });
  const withUsage = rows.filter((r) => r.throughputIn != null);

  return (
    <div className="v4-page" data-testid="page-P20">
      <PageHeader
        title="生产线监控"
        subtitle={`P20 · 生产监控 · ${state.factory?.name || '—'}`}
        description="各角色健康实例、吞吐、命中率、队列、并发与传输瓶颈；状态与真实产能（预热/扩容/故障/暂停）一致；P/D 分离列示且不重复分摊联合产能。"
        actions={
          <>
            <Badge tone="blue" dot>实时快照 {formatTime(state.clock)}</Badge>
            <Badge tone={rows.some((r) => r.health.includes('故障') || r.paused || r.preheatOrScale) ? 'amber' : 'green'}>
              异常/预热/暂停 {rows.filter((r) => r.health.includes('故障') || r.paused || r.preheatOrScale).length} 条
            </Badge>
          </>
        }
      />
      <RangeBar range={range} onChange={setRange} resolved={resolved} clockIso={state.clock} />
      <MissingBanner coverage={coverage} />

      <div className="v4-metric-grid">
        <Metric label="生产线" value={formatInt(rows.length)} unit="条" sub={`生产中 ${rows.filter((r) => r.status === '生产中').length} · 预热/扩容 ${rows.filter((r) => r.preheatOrScale).length} · 暂停/停产 ${rows.filter((r) => r.paused).length}`} />
        <Metric label="健康实例" value={`${healthyInstances} / ${targetInstances}`} unit="个" tone={healthyInstances < targetInstances ? 'red' : 'green'} sub="按角色目标/部署/健康/异常分列；目标与待验收实例不贡献有效产能" hint={`快照 ${formatTime(state.clock)}`} />
        <Metric label="有效产能合计" value={`${formatInt(totalEffective.in)} / ${formatInt(totalEffective.out)}`} unit="Token/s" tone="blue" sub="按当前健康且通过验收的单元计算；预热/故障/暂停即时反映" />
        <Metric label="吞吐覆盖" value={`${withUsage.length} / ${rows.length}`} unit="条线" sub={withUsage.length ? `窗口内 ${withUsage.map((r) => r.code).join('、')} 有用量桶` : '窗口内无用线用量桶（吞吐/命中率显示 —）'} tone={withUsage.length === 0 ? 'amber' : 'default'} />
      </div>

      <Panel title="生产线状态与指标" description="点击行下钻实例、节点、运行事件与脱敏日志；状态与 core 产能选择器一致。" padded={false}>
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p20-line-table">
            <thead>
              <tr>
                <th>生产线</th>
                <th>机型 / 配方 / 拓扑</th>
                <th>状态 / 健康</th>
                <th className="num">规模（已验收/目标/待验）</th>
                <th>角色实例（目标/部署/健康/异常）</th>
                <th className="num">标准产能</th>
                <th className="num">有效产能</th>
                <th className="num">实际吞吐</th>
                <th className="num">命中率</th>
                <th className="num">队列</th>
                <th className="num">并发</th>
                <th>传输瓶颈</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.lineId}
                  className={`ma-row-clickable ${selected?.lineId === r.lineId ? 'ma-row-focus' : ''}`.trim()}
                  onClick={() => setSelectedId(r.lineId)}
                  data-testid={`p20-line-row-${r.lineId}`}
                >
                  <td>
                    <div className="ma-cell-main">{r.code}</div>
                    <div className="ma-cell-sub">{r.name} · 集群 {r.clusterId}</div>
                  </td>
                  <td>{r.nodeModel}<div className="ma-cell-sub">配方 {r.recipeCode} · {r.topology === '分离' ? 'P/D 分离' : '混合'}</div></td>
                  <td>
                    <StatusBadge status={r.status} />
                    {r.faulted ? <Badge tone="red">故障影响</Badge> : null}
                    {r.preheatOrScale ? <Badge tone="amber">预热/扩容</Badge> : null}
                    {r.health.includes('故障') ? <div className="ma-cell-sub">{r.faultNote}</div> : null}
                  </td>
                  <td className="num">{r.scale} / {r.targetScale} / {r.pendingScale}<div className="ma-cell-sub">{r.nodeCount} 节点</div></td>
                  <td>
                    {r.roleCounts.map((rc) => (
                      <span key={rc.role} className="ma-role-chip" style={{ marginRight: 4 }} data-testid={`p20-role-${r.lineId}-${rc.role}`}>
                        {rc.label}：{rc.target}/{rc.deployed}/{rc.healthy}/{rc.abnormal}
                      </span>
                    ))}
                  </td>
                  <td className="num">{formatInt(r.standard.in)} / {formatInt(r.standard.out)}</td>
                  <td className="num" data-testid={`p20-effective-${r.lineId}`}>
                    {formatInt(r.effective.in)} / {formatInt(r.effective.out)}
                  </td>
                  <td className="num">
                    {r.throughputIn != null && r.throughputOut != null ? (
                      `${formatInt(r.throughputIn)} / ${formatInt(r.throughputOut)}`
                    ) : (
                      <MissingValue reason={r.missingReason} />
                    )}
                  </td>
                  <td className="num">{r.hitRate != null ? formatPercent(r.hitRate) : <MissingValue reason={r.missingReason || '输入样本为 0'} />}</td>
                  <td className="num">
                    {r.queue != null ? r.queue : <MissingValue reason={r.queueNote} />}
                  </td>
                  <td className="num">
                    {r.concurrency != null ? `${r.concurrency} / ${r.concurrencyLimit ?? '—'}` : <MissingValue reason={`${r.concurrencyNote}；上限 ${r.concurrencyLimit ?? '—'}`} />}
                  </td>
                  <td>{r.transportBottleneck}</td>
                  <td>
                    <button type="button" className="v4-link-btn" onClick={(e) => { e.stopPropagation(); setSelectedId(r.lineId); }}>
                      下钻 →
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {selected ? (
        <Panel
          title={`生产线详情 · ${selected.code} ${selected.name}`}
          description={`${selected.nodeModel} · 配方 ${selected.recipeCode} · ${selected.topology === '分离' ? 'P/D 分离部署' : '混合部署'} · ${selected.faultNote || '运行状态正常'}`}
          actions={
            <Tabs
              items={[
                { key: 'instances', label: '实例与节点', count: instances.length },
                { key: 'roles', label: '角色效率 / 联合产能', count: selected.roleCounts.length + 1 },
                { key: 'events', label: '运行事件', count: events.length },
                { key: 'logs', label: '脱敏日志', count: events.filter((e) => e.kind === 'log').length },
              ]}
              value={detailTab}
              onChange={(k) => setDetailTab(k as typeof detailTab)}
            />
          }
        >
          {selected.faultNote ? <div className={selected.paused ? 'ma-warn' : selected.faulted ? 'ma-danger' : 'ma-hint'}>{selected.faultNote}</div> : null}
          <div className="ma-inline-actions" style={{ marginBottom: 8 }}>
            <Btn size="sm" onClick={() => go('/production/lines', { focus: selected.lineId })}>P11 生产线管理 →</Btn>
            <Btn size="sm" variant="ghost" onClick={() => go('/monitoring/compute', { node: selectedRaw?.nodeIds[0], mrange: range.kind })}>P18 节点/单卡监控 →</Btn>
            <Btn size="sm" variant="ghost" onClick={() => go('/monitoring/alerts', { line: selected.lineId })}>P23 相关告警 →</Btn>
          </div>

          {detailTab === 'instances' ? (
            <div>
              <table className="v4-table" data-testid="p20-instance-table">
                <thead>
                  <tr>
                    <th>实例</th>
                    <th>角色</th>
                    <th>节点</th>
                    <th>部署版本</th>
                    <th>状态</th>
                    <th>就绪时间</th>
                    <th>卡数</th>
                    <th>端点</th>
                  </tr>
                </thead>
                <tbody>
                  {instances.map((i) => (
                    <tr key={i.id}>
                      <td>{i.id}</td>
                      <td>{i.role}</td>
                      <td>{i.nodeId}</td>
                      <td>{i.deploymentVersion}</td>
                      <td><StatusBadge status={i.status} /></td>
                      <td>{i.readyAt ? monoTime(i.readyAt) : '—'}</td>
                      <td className="num">{i.cardIds.length}</td>
                      <td>{i.endpoint || '—'}</td>
                    </tr>
                  ))}
                  {instances.length === 0 ? (
                    <tr>
                      <td colSpan={8}><MissingValue reason="该生产线尚无已部署实例（预热/部署中）" /></td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
              <div className="ma-detail-box">
                <strong>节点占用与健康</strong>
                <table className="v4-table" style={{ marginTop: 6 }}>
                  <thead>
                    <tr>
                      <th>节点</th>
                      <th>机型</th>
                      <th>健康</th>
                      <th>使用状态</th>
                      <th>资源组</th>
                      <th>卡数</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {nodes.map((n) => {
                      const fault = state.faults.find((f) => f.status === 'active' && ((f.targetType === 'node' && f.targetId === n.id) || (f.targetType === 'card' && state.cards.find((c) => c.id === f.targetId)?.nodeId === n.id) || (f.targetType === 'line' && f.targetId === selected.lineId)));
                      return (
                        <tr key={n.id}>
                          <td>{n.code}</td>
                          <td>{n.nodeModel}</td>
                          <td><StatusBadge status={fault ? '故障' : n.health} /></td>
                          <td>{n.usage}</td>
                          <td>{n.groupId || '—'}</td>
                          <td className="num">{n.cards}</td>
                          <td>
                            <button type="button" className="v4-link-btn" onClick={() => go('/monitoring/compute', { node: n.id, mrange: range.kind })}>
                              P18 定位 →
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {detailTab === 'roles' ? (
            <div>
              <div className="ma-hint">
                分离线分别列示 P 输入效率、D 输出效率与联合产能，联合产能只计一次；混合线的输入/输出效率同列，禁止把同一份联合能力重复分摊后相加。
              </div>
              <table className="v4-table" data-testid="p20-role-table">
                <thead>
                  <tr>
                    <th>角色</th>
                    <th>实例（总数/健康）</th>
                    <th className="num">输入效率 Token/s（每单元/实时）</th>
                    <th className="num">输出效率 Token/s（每单元/实时）</th>
                    <th className="num">联合产能标准 / 有效</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.roleCounts.map((rc) => (
                    <tr key={rc.role}>
                      <td><Badge tone={rc.role === 'P' ? 'blue' : rc.role === 'D' ? 'green' : 'neutral'}>{rc.label}</Badge></td>
                      <td>{rc.deployed} / {rc.healthy}{rc.abnormal > 0 ? <span className="ma-cell-sub"> · 异常 {rc.abnormal}</span> : null}</td>
                      <td className="num">
                        {selected.topology === '分离'
                          ? rc.role === 'P'
                            ? selected.effective.in > 0 ? formatDecimal(selected.effective.in / Math.max(selected.scale, 1), 0) : <MissingValue reason="P 单元故障/暂停，有效输入为零" />
                            : '—（见 D 行）'
                          : formatDecimal(selected.effective.in / Math.max(selected.scale, 1), 0)}
                      </td>
                      <td className="num">
                        {selected.topology === '分离'
                          ? rc.role === 'D'
                            ? selected.effective.out > 0 ? formatDecimal(selected.effective.out / Math.max(selected.scale, 1), 0) : <MissingValue reason="D 单元故障/暂停，有效输出为零" />
                            : '—（见 P 行）'
                          : formatDecimal(selected.effective.out / Math.max(selected.scale, 1), 0)}
                      </td>
                      <td className="num">
                        {selected.topology === '分离' ? (
                          rc.role === 'P' ? '联合产线行列示一次' : '见联合产线行（不重复相加）'
                        ) : (
                          `${formatInt(selected.standard.in)}/${formatInt(selected.standard.out)} · ${formatInt(selected.effective.in)}/${formatInt(selected.effective.out)}`
                        )}
                      </td>
                      <td>{selected.topology === '分离' ? 'P/D 共享请求单元上限；P 输入与 D 输出分开计效率，联合产能取瓶颈最小值只列一次' : '混合部署：联合产能 = 标准/有效产能，不与 P/D 分摊相加'}</td>
                    </tr>
                  ))}
                  <tr data-testid="p20-joint-row">
                    <td><span className="ma-cell-main">联合产能（整线）</span></td>
                    <td>{selected.scale} 单元（{selected.nodeCount} 节点）</td>
                    <td className="num">{formatInt(selected.effective.in)}</td>
                    <td className="num">{formatInt(selected.effective.out)}</td>
                    <td className="num">{formatInt(selected.standard.in)}/{formatInt(selected.standard.out)} · {formatInt(selected.effective.in)}/{formatInt(selected.effective.out)}</td>
                    <td>整线联合产能由 core lineCapacityDetailAt 计算；{selected.faulted ? '当前受故障影响已按健康单元折算' : selected.preheatOrScale ? '预热新增节点尚未计入有效产能' : selected.paused ? '暂停有效产能为零' : '与标准产能一致'}</td>
                  </tr>
                </tbody>
              </table>
              <div className="ma-detail-box">
                <strong>并发与传输</strong>
                <p className="v4-muted" style={{ marginTop: 4 }}>
                  并发上限：{selected.roleCounts.length ? selected.concurrencyLimit ?? '—' : '—'}（配方最大并发 × 实例规模）；当前并发无实时采样，显示 — 及原因。
                  传输瓶颈：{selected.transportBottleneck}。
                </p>
              </div>
            </div>
          ) : null}

          {detailTab === 'events' ? (
            <div>
              {events.length === 0 ? (
                <EmptyState title="窗口内无运行事件" description="可切换至更大时间范围查看历史故障恢复、实例就绪与告警事件。" />
              ) : (
                <ul className="ma-timeline" data-testid="p20-event-timeline">
                  {events.map((e, idx) => (
                    <li key={idx}>
                      <span className="v4-muted">{monoTime(e.at)} · {e.kind === 'fault' ? '故障' : e.kind === 'recover' ? '恢复' : e.kind === 'instance' ? '实例' : e.kind === 'alert' ? '告警' : e.kind === 'scale' ? '规模' : '日志'}</span>
                      <span>
                        <strong>{e.title}</strong> — {e.detail}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          {detailTab === 'logs' ? (
            <div>
              <div className="ma-hint">脱敏日志：仅输出状态摘要与健康检查结果，不包含凭据、请求正文或敏感环境变量；样本来自窗口内监控采集。</div>
              <div className="ma-logs" data-testid="p20-logs">
                {events
                  .map((e) => `[${monoTime(e.at)}] [${e.kind}] ${e.title} :: ${e.detail}`)
                  .join('\n') || `[${monoTime(state.clock)}] 窗口内无日志样本（缺测）`}
              </div>
            </div>
          ) : null}
        </Panel>
      ) : null}
    </div>
  );
}