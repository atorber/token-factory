import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, StatusBadge, Btn, EmptyState, Tabs } from '../../components/ui';
import { useV4Store, getRole } from '../../mock/store';
import { can } from '../../permissions';
import {
  opsActions,
  resolveMonitorWindow,
  cardMonitorRows,
  nodeMonitorRows,
  deviceDetail,
  faultTimeline,
  monitorKpis,
} from '../../mock/ops';
import { lineCapacityDetailAt } from '../../mock/core';
import { formatDecimal, formatInt, fmtTime as formatTime } from '../../format';
import { RangeBar, MissingValue, MissingBanner, MiniChart, useMonitoringRange, queryParam, go, monoTime } from './shared';

export default function P18Page() {
  const state = useV4Store();
  const role = getRole();
  const canWrite = can(role, 'write');
  const { range, setRange, query } = useMonitoringRange('5m');
  const resolved = useMemo(() => resolveMonitorWindow(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const startIso = resolved.startIso;
  const endIso = resolved.endIso;

  const kpis = useMemo(() => monitorKpis(state, startIso, endIso), [state, startIso, endIso]);
  const nodes = useMemo(() => nodeMonitorRows(state, startIso, endIso), [state, startIso, endIso]);
  const cards = useMemo(() => cardMonitorRows(state, startIso, endIso), [state, startIso, endIso]);
  const timeline = useMemo(() => faultTimeline(state, startIso, endIso), [state, startIso, endIso]);

  const focusAlertId = queryParam(query, 'alert');
  const focusAlert = focusAlertId ? state.alerts.find((a) => a.id === focusAlertId) || null : null;
  const focusCardFromQuery = queryParam(query, 'card') || (focusAlert?.objectType === 'card' ? focusAlert.objectId : '');
  const focusNodeFromQuery = queryParam(query, 'node') || (focusAlert?.objectType === 'node' ? focusAlert.objectId : '');
  const [selectedNodeId, setSelectedNodeId] = useState<string>(focusNodeFromQuery || '');
  const [selectedCardId, setSelectedCardId] = useState<string>(focusCardFromQuery || '');
  const [missingOnly, setMissingOnly] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [tab, setTab] = useState<'nodes' | 'cards'>('nodes');

  const flash = (tone: 'ok' | 'err', text: string) => {
    setNotice({ tone, text });
  };

  const selectedCard = selectedCardId
    ? deviceDetail(state, selectedCardId, startIso, endIso)
    : null;
  const selectedNode = selectedNodeId ? nodes.find((n) => n.nodeId === selectedNodeId) || null : null;
  const nodeCards = selectedNodeId ? cards.filter((c) => c.nodeId === selectedNodeId) : [];
  const selectedNodeRaw = selectedNodeId ? state.nodes.find((n) => n.id === selectedNodeId) || null : null;
  const historicalCards = selectedNodeRaw
    ? state.cards.filter((c) => c.nodeId === selectedNodeRaw.id && !selectedNodeRaw.cardIds.includes(c.id))
    : [];

  const safeRun = (fn: () => void) => {
    try {
      fn();
      setNotice(null);
    } catch (e) {
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  const handleFault = (cardId: string) => {
    if (!canWrite) {
      flash('err', '当前角色为查看者，仅可查看，不能执行单卡故障模拟');
      return;
    }
    safeRun(() => {
      const r = opsActions.injectCardFault(cardId, '演示故障注入：单卡故障（P18 算力监控入口）');
      flash('ok', `已注入单卡故障：${cardId}，生成告警 ${r.alert.id} 并联动节点/实例状态`);
      setSelectedCardId(cardId);
    });
  };

  const handleReplace = (cardId: string) => {
    if (!canWrite) {
      flash('err', '当前角色为查看者，不能执行换卡');
      return;
    }
    safeRun(() => {
      const r = opsActions.replaceCard(cardId, '换卡：故障归原卡，原卡历史保留');
      flash('ok', `换卡完成：${cardId} → ${r.card.id}，告警自动恢复${r.recoveredAlerts.length ? `（${r.recoveredAlerts.join('、')}）` : ''}`);
      setSelectedCardId(r.card.id);
    });
  };

  const handleRecheck = (cardId: string) => {
    if (!canWrite) {
      flash('err', '当前角色为查看者，不能执行复检');
      return;
    }
    safeRun(() => {
      const r = opsActions.recheckCard(cardId, '复检通过');
      flash('ok', `复检通过：${cardId} 已恢复${r.recoveredAlerts.length ? `，告警自动恢复（${r.recoveredAlerts.join('、')}）` : ''}`);
    });
  };

  const keepFaultWindow = (f: typeof timeline[number]) => {
    const start = f.startedAt.slice(0, 16);
    const endMs = f.recoveredAt ? new Date(f.recoveredAt).getTime() : Date.now();
    void endMs;
    const end = (f.recoveredAt || state.clock).slice(0, 16);
    setRange({ kind: 'custom', startIso: start, endIso: end });
  };

  const filteredNodes = missingOnly ? nodes.filter((n) => n.missing || n.health !== '健康') : nodes;
  const filteredCards = missingOnly ? cards.filter((c) => c.missing || c.health !== '健康') : cards;

  if (state.nodes.length === 0) {
    return (
      <div className="v4-page" data-testid="page-P18">
        <PageHeader title="算力监控" subtitle="P18 · 生产监控" description="节点与单卡计算、显存、温度、功耗、健康与心跳。" />
        <EmptyState
          title="当前场景尚无算力节点"
          description="从零建厂场景需先在 P02 登记节点、P03 接管并加入集群，监控采样后才会有设备与单卡数据。"
          action={<Btn variant="primary" onClick={() => go('/compute/centers')}>前往算力中心</Btn>}
        />
      </div>
    );
  }

  return (
    <div className="v4-page" data-testid="page-P18">
      <PageHeader
        title="算力监控"
        subtitle={`P18 · 生产监控 · ${state.factory?.name || '—'}`}
        description="节点与单卡计算、显存、温度、功耗、健康与心跳；下钻定位占用实例与故障记录；支持单卡故障/换卡模拟。"
        actions={
          <>
            <Badge tone="blue" dot>实时快照 {formatTime(state.clock)}</Badge>
            <Badge tone={kpis.nodeFault > 0 || kpis.cardFault > 0 ? 'red' : 'green'}>
              故障节点 {kpis.nodeFault} · 故障卡 {kpis.cardFault}
            </Badge>
          </>
        }
      />

      <RangeBar
        range={range}
        onChange={setRange}
        resolved={resolved}
        clockIso={state.clock}
        extra={
          <label className="ma-switch">
            <input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} data-testid="monitor-missing-only" />
            仅看缺测/异常
          </label>
        }
      />

      {notice ? (
        <div className={`ma-${notice.tone === 'ok' ? 'hint' : 'danger'}`} data-testid="p18-notice">
          {notice.text}{' '}
          <button type="button" className="v4-link-btn" onClick={() => setNotice(null)}>
            关闭
          </button>
        </div>
      ) : null}

      {focusAlert ? (
        <div className="ma-hint" data-testid="p18-alert-focus">
          来自告警下钻：{focusAlert.title}（{focusAlert.level} · {focusAlert.status}）
          {focusCardFromQuery ? ` · 已定位单卡 ${focusCardFromQuery}` : ''}
          <button type="button" className="v4-link-btn" onClick={() => go('/monitoring/alerts', { focus: focusAlert.id })}>
            返回告警中心 →
          </button>
        </div>
      ) : null}

      <MissingBanner coverage={kpis.coverage} />

      <div className="v4-metric-grid">
        <Metric
          label="节点健康"
          value={`${kpis.nodeHealthy} / ${kpis.nodeCount}`}
          unit="台"
          sub={`故障/未知 ${kpis.nodeFault} 台`}
          tone={kpis.nodeFault > 0 ? 'red' : 'green'}
          hint={`快照 ${formatTime(state.clock)}`}
        />
        <Metric
          label="加速卡健康"
          value={`${kpis.cardHealthy} / ${kpis.cardCount}`}
          unit="卡"
          sub={`故障 ${kpis.cardFault} 卡`}
          tone={kpis.cardFault > 0 ? 'red' : 'green'}
          hint={`快照 ${formatTime(state.clock)}`}
        />
        <Metric
          label="平均计算利用率"
          value={kpis.avgComputeUtil != null ? `${(kpis.avgComputeUtil * 100).toFixed(1)}%` : '—'}
          sub={kpis.avgComputeUtil == null ? kpis.coverage.missingReason || '窗口内无样本' : `平均显存 ${kpis.avgMemUtil != null ? `${(kpis.avgMemUtil * 100).toFixed(1)}%` : '—'}`}
          tone="blue"
          hint={`快照 ${formatTime(state.clock)}`}
        />
        <Metric
          label="最高温度 / 总瞬时功率"
          value={kpis.maxTempC != null ? `${kpis.maxTempC.toFixed(1)} ℃` : '—'}
          sub={
            kpis.totalPowerW != null
              ? `节点瞬时功率合计 ${formatInt(kpis.totalPowerW)} W`
              : kpis.coverage.missingReason || '功率样本缺测'
          }
          tone={kpis.maxTempC != null && kpis.maxTempC > 85 ? 'red' : 'default'}
          hint={`快照 ${formatTime(state.clock)}`}
        />
      </div>

      <Panel
        title="设备与单卡"
        description="节点与单卡监控指标按所选时间窗聚合；点击节点或卡片下钻至占用实例与故障记录。"
        actions={
          <Tabs
            items={[
              { key: 'nodes', label: '节点列表', count: filteredNodes.length },
              { key: 'cards', label: '单卡列表', count: filteredCards.length },
            ]}
            value={tab}
            onChange={(k) => setTab(k as 'nodes' | 'cards')}
          />
        }
        padded={false}
      >
        {tab === 'nodes' ? (
          <div style={{ overflowX: 'auto' }}>
            <table className="v4-table" data-testid="p18-node-table">
              <thead>
                <tr>
                  <th>节点</th>
                  <th>机型</th>
                  <th>健康 / 占用</th>
                  <th>所属产线</th>
                  <th className="num">单卡计算利用率</th>
                  <th className="num">显存利用率</th>
                  <th className="num">最高温度 ℃</th>
                  <th className="num">瞬时功率 W</th>
                  <th>心跳 / Agent</th>
                  <th>占用实例</th>
                  <th>故障</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredNodes.map((n) => (
                  <tr
                    key={n.nodeId}
                    className={`ma-row-clickable ${selectedNodeId === n.nodeId ? 'ma-row-focus' : ''}`}
                    onClick={() => { setSelectedNodeId(n.nodeId); setSelectedCardId(''); }}
                    data-testid={`p18-node-row-${n.nodeId}`}
                  >
                    <td>
                      <div className="ma-cell-main">{n.code}</div>
                      <div className="ma-cell-sub">{n.nodeId} · {n.cards} 卡</div>
                    </td>
                    <td>{n.nodeModel}</td>
                    <td>
                      <StatusBadge status={n.health} />
                      <span className="ma-cell-sub"> {n.usage}</span>
                    </td>
                    <td>{n.lineCode || '未占用'}{n.productLineId ? <span className="ma-cell-sub"> · {n.productLineId}</span> : null}</td>
                    <td className="num">
                      {n.computeUtil != null ? `${(n.computeUtil * 100).toFixed(1)}%` : <MissingValue reason={n.missingReason} />}
                    </td>
                    <td className="num">
                      {n.memUtil != null ? `${(n.memUtil * 100).toFixed(1)}%` : <MissingValue reason={n.missingReason} />}
                    </td>
                    <td className="num">
                      {n.tempMaxC != null ? formatDecimal(n.tempMaxC, 1) : <MissingValue reason={n.missingReason} />}
                    </td>
                    <td className="num">
                      {n.powerW != null ? formatInt(n.powerW) : <MissingValue reason={n.missingReason} />}
                    </td>
                    <td>
                      <Badge tone={n.heartbeatOk ? 'green' : 'red'} dot>{n.heartbeatOk ? '正常' : '中断/过期'}</Badge>
                      <div className="ma-cell-sub">{monoTime(n.heartbeatAt)} · {n.agentStatus}</div>
                    </td>
                    <td>{n.instanceIds.length > 0 ? n.instanceIds.join('、') : '—'}</td>
                    <td>
                      {n.activeFault ? (
                        <Badge tone="red">{n.activeFault.targetType === 'card' ? '单卡故障' : '故障中'}</Badge>
                      ) : n.recentFaults.length > 0 ? (
                        <Badge tone="amber">历史 {n.recentFaults.length}</Badge>
                      ) : (
                        <span className="v4-muted">无</span>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="v4-link-btn"
                        onClick={(e) => { e.stopPropagation(); setSelectedNodeId(n.nodeId); setSelectedCardId(''); }}
                      >
                        下钻 →
                      </button>
                    </td>
                  </tr>
                ))}
                {filteredNodes.length === 0 ? (
                  <tr>
                    <td colSpan={12}>
                      <EmptyState title="无匹配节点" description="当前筛选下无缺测或异常节点。" />
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="v4-table" data-testid="p18-card-table">
              <thead>
                <tr>
                  <th>加速卡 / 资产 ID</th>
                  <th>节点 · 槽位</th>
                  <th>健康 / 状态</th>
                  <th>占用实例</th>
                  <th className="num">计算利用率</th>
                  <th className="num">显存利用率</th>
                  <th className="num">温度 ℃</th>
                  <th className="num">功耗 W</th>
                  <th>样本</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredCards.map((c) => (
                  <tr
                    key={c.cardId}
                    className={`ma-row-clickable ${selectedCardId === c.cardId ? 'ma-row-focus' : ''}`}
                    onClick={() => { setSelectedCardId(c.cardId); setSelectedNodeId(c.nodeId); }}
                    data-testid={`p18-card-row-${c.cardId}`}
                  >
                    <td>
                      <div className="ma-cell-main">{c.cardId}</div>
                      <div className="ma-cell-sub">{c.assetId} · {c.memoryGb}GB</div>
                    </td>
                    <td>{c.nodeCode} · 槽位 {c.slot}<div className="ma-cell-sub">{c.nodeModel} · {c.lineCode || '未占用'}</div></td>
                    <td><StatusBadge status={c.health} /><span className="ma-cell-sub"> {c.status}</span></td>
                    <td>{c.instanceIds.length ? c.instanceIds.join('、') : '—'}</td>
                    <td className="num">{c.computeUtil != null ? `${(c.computeUtil * 100).toFixed(1)}%` : <MissingValue reason={c.missingReason} />}</td>
                    <td className="num">{c.memUtil != null ? `${(c.memUtil * 100).toFixed(1)}%` : <MissingValue reason={c.missingReason} />}</td>
                    <td className="num">{c.tempC != null ? formatDecimal(c.tempC, 1) : <MissingValue reason={c.missingReason} />}</td>
                    <td className="num">{c.powerW != null ? formatInt(c.powerW) : <MissingValue reason={c.missingReason} />}</td>
                    <td>
                      {c.sampleCount > 0 ? (
                        <span>{c.sampleCount} 条<div className="ma-cell-sub">{monoTime(c.lastSampleAt)}</div></span>
                      ) : (
                        <MissingValue reason={c.missingReason} />
                      )}
                    </td>
                    <td>
                      <div className="ma-inline-actions">
                        {c.activeFault ? (
                          <>
                            <Btn size="sm" disabled={!canWrite} onClick={(e) => { e.stopPropagation(); handleReplace(c.cardId); }} data-testid={`p18-replace-${c.cardId}`}>换卡</Btn>
                            <Btn size="sm" variant="ghost" disabled={!canWrite} onClick={(e) => { e.stopPropagation(); handleRecheck(c.cardId); }} data-testid={`p18-recheck-${c.cardId}`}>复检</Btn>
                          </>
                        ) : (
                          <Btn size="sm" variant="danger" disabled={!canWrite} onClick={(e) => { e.stopPropagation(); handleFault(c.cardId); }} data-testid={`p18-fault-${c.cardId}`}>模拟单卡故障</Btn>
                        )}
                        <button
                          type="button"
                          className="v4-link-btn"
                          onClick={(e) => { e.stopPropagation(); setSelectedCardId(c.cardId); setSelectedNodeId(c.nodeId); }}
                        >
                          详情 →
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {selectedNode ? (
        <Panel
          title={`节点详情 · ${selectedNode.code}`}
          description={`${selectedNode.nodeModel} · ${selectedNode.cards} 卡 · ${selectedNode.vendor} · 占用状态 ${selectedNode.usage}`}
          actions={
            <Btn size="sm" variant="subtle" onClick={() => { setSelectedNodeId(''); setSelectedCardId(''); }}>
              收起
            </Btn>
          }
        >
          <dl className="ma-kv">
            <dt>心跳</dt>
            <dd>
              <Badge tone={selectedNode.heartbeatOk ? 'green' : 'red'} dot>
                {selectedNode.heartbeatOk ? '正常' : '中断/过期'}
              </Badge>{' '}
              最近心跳 {monoTime(selectedNode.heartbeatAt)} · {selectedNode.agentStatus}
            </dd>
            <dt>健康 / 占用</dt>
            <dd>{selectedNode.health} · {selectedNode.usage} · {selectedNode.lineCode ? `${selectedNode.lineCode}（${selectedNode.productLineId || '未关联'}）` : '未占用'}</dd>
            <dt>占用实例</dt>
            <dd>{selectedNode.instanceIds.length ? selectedNode.instanceIds.join('、') : '—'}</dd>
            <dt>节点利用率</dt>
            <dd>
              计算 {selectedNode.computeUtil != null ? `${(selectedNode.computeUtil * 100).toFixed(1)}%` : '—'} · 显存{' '}
              {selectedNode.memUtil != null ? `${(selectedNode.memUtil * 100).toFixed(1)}%` : '—'} · 最高温 {selectedNode.tempMaxC != null ? `${selectedNode.tempMaxC.toFixed(1)}℃` : '—'} · 功率 {selectedNode.powerW != null ? `${formatInt(selectedNode.powerW)}W` : '—'}
            </dd>
          </dl>
          <div className="ma-hint">
            单卡故障按配方最小完整单元判断整机资格：8 卡整机实例任一卡故障时，故障归原卡，节点与实例降级；换卡保留原卡历史记录，恢复后按恢复条件自动恢复告警。
          </div>
          <div className="ma-chip-grid" style={{ marginTop: 8 }}>
            {nodeCards.map((c) => {
              const alert = state.alerts.find((a) => a.ruleId === 'R-CARD-FAULT' && a.objectId === c.cardId && a.status !== '已关闭');
              return (
                <div key={c.cardId} className={`ma-card-tile ${c.health === '故障' ? 'is-fault' : ''}`.trim()} data-testid={`p18-card-tile-${c.cardId}`}>
                  <div className="ma-card-head">
                    <span>槽位 {c.slot} · {c.cardId}</span>
                    <StatusBadge status={c.health} />
                  </div>
                  <div className="ma-card-metrics">
                    <span>计算 {c.computeUtil != null ? `${(c.computeUtil * 100).toFixed(1)}%` : '—'}</span>
                    <span>显存 {c.memUtil != null ? `${(c.memUtil * 100).toFixed(1)}%` : '—'}</span>
                    <span>温度 {c.tempC != null ? `${c.tempC.toFixed(1)}℃` : '—'}</span>
                    <span>功耗 {c.powerW != null ? `${formatInt(c.powerW)}W` : '—'}</span>
                  </div>
                  {c.activeFault ? <div className="ma-cell-sub" style={{ marginTop: 4 }}>故障开始 {monoTime(c.activeFault.startedAt)} · 原始资产保留</div> : null}
                  <div className="ma-inline-actions" style={{ marginTop: 6 }}>
                    <button type="button" className="v4-link-btn" onClick={() => setSelectedCardId(c.cardId)}>单卡详情</button>
                    {c.activeFault ? (
                      <>
                        <button type="button" className="v4-link-btn" onClick={() => handleReplace(c.cardId)} disabled={!canWrite}>换卡</button>
                        <button type="button" className="v4-link-btn" onClick={() => handleRecheck(c.cardId)} disabled={!canWrite}>复检</button>
                      </>
                    ) : (
                      <button type="button" className="v4-link-btn" onClick={() => handleFault(c.cardId)} disabled={!canWrite}>模拟故障</button>
                    )}
                    {alert ? (
                      <button type="button" className="v4-link-btn" onClick={() => go('/monitoring/alerts', { focus: alert.id })}>
                        查看告警 →
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
          {historicalCards.length > 0 ? (
            <div className="ma-detail-box" data-testid="p18-historical-cards">
              <strong>历史卡记录（换卡保留原卡历史，不改写）</strong>
              <div className="ma-chip-grid" style={{ marginTop: 6 }}>
                {historicalCards.map((c) => (
                  <span key={c.id} className="ma-role-chip">
                    {c.id} · 槽位 {c.slot} · {c.health} · {c.replacedFrom ? `替换自 ${c.replacedFrom}` : '原卡已移出槽位'} · {c.note || ''}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          {selectedNode.recentFaults.length > 0 ? (
            <div className="ma-detail-box">
              <strong>节点相关故障记录</strong>
              <table className="v4-table" style={{ marginTop: 6 }}>
                <thead>
                  <tr>
                    <th>故障 ID</th>
                    <th>目标</th>
                    <th>开始</th>
                    <th>恢复</th>
                    <th>状态</th>
                    <th>原因</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedNode.recentFaults.map((f) => (
                    <tr key={f.id}>
                      <td>{f.id}</td>
                      <td>{f.targetType === 'card' ? `单卡 ${f.targetId}` : f.targetType === 'node' ? `节点 ${f.targetId}` : `产线 ${f.targetId}`}</td>
                      <td>{monoTime(f.startedAt)}</td>
                      <td>{f.recoveredAt ? monoTime(f.recoveredAt) : '未恢复'}</td>
                      <td><StatusBadge status={f.status === 'active' ? '故障' : '已恢复'} /></td>
                      <td>{f.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Panel>
      ) : null}

      {selectedCard ? (
        <Panel
          title={`单卡详情 · ${selectedCard.card?.cardId || selectedCardId}`}
          description={
            selectedCard.card
              ? `${selectedCard.card.nodeCode} · 槽位 ${selectedCard.card.slot} · ${selectedCard.card.nodeModel} · 显存 ${selectedCard.card.memoryGb}GB`
              : '原卡历史记录'
          }
          actions={
            <Btn size="sm" variant="subtle" onClick={() => setSelectedCardId('')}>
              收起
            </Btn>
          }
        >
          <div className="ma-grid-2">
            <div>
              <dl className="ma-kv">
                <dt>健康状态</dt>
                <dd><StatusBadge status={selectedCard.card?.health || '—'} /> {selectedCard.card?.status || ''}</dd>
                <dt>占用实例</dt>
                <dd>
                  {selectedCard.instances.length > 0
                    ? selectedCard.instances.map((i) => `${i.id}（${i.role} · ${i.status} · 节点 ${i.nodeId}）`).join('；')
                    : '无占用实例'}
                </dd>
                <dt>所属产线</dt>
                <dd>
                  {selectedCard.line
                    ? `${selectedCard.line.code} ${selectedCard.line.name} · ${selectedCard.productLine?.code || '未关联'} · 有效产能 ${formatInt(lineCapacityDetailAt(state, selectedCard.line, state.clock).effective.in)} / ${formatInt(lineCapacityDetailAt(state, selectedCard.line, state.clock).effective.out)} Token/s`
                    : '未分配产线'}
                </dd>
                <dt>占用记录</dt>
                <dd>
                  {selectedCard.occupancy
                    ? `${selectedCard.occupancy.lineId} · 自 ${monoTime(selectedCard.occupancy.startedAt)} · ${selectedCard.occupancy.reason || '占用'}`
                    : '无占用记录'}
                </dd>
                <dt>关联告警</dt>
                <dd>
                  {(() => {
                    const list = state.alerts.filter((a) => a.objectId === (selectedCard.card?.cardId || selectedCardId) && a.ruleId === 'R-CARD-FAULT');
                    if (list.length === 0) return '暂无';
                    return list.map((a) => (
                      <button key={a.id} type="button" className="v4-link-btn" style={{ marginRight: 8 }} onClick={() => go('/monitoring/alerts', { focus: a.id })}>
                        {a.title}（{a.status}）→
                      </button>
                    ));
                  })()}
                </dd>
              </dl>
              {selectedCard.card?.activeFault ? (
                <div className="ma-danger">
                  活动故障 {selectedCard.card.activeFault.id}：{selectedCard.card.activeFault.reason}（开始 {monoTime(selectedCard.card.activeFault.startedAt)}）。故障归原卡，历史不改写。
                  <div className="ma-inline-actions" style={{ marginTop: 6 }}>
                    <Btn size="sm" variant="primary" disabled={!canWrite} onClick={() => handleReplace(selectedCard.card!.cardId)} data-testid="p18-detail-replace">
                      换卡并复检
                    </Btn>
                    <Btn size="sm" variant="ghost" disabled={!canWrite} onClick={() => handleRecheck(selectedCard.card!.cardId)} data-testid="p18-detail-recheck">
                      复检通过
                    </Btn>
                  </div>
                </div>
              ) : (
                <div className="ma-inline-actions" style={{ marginTop: 6 }}>
                  <Btn size="sm" variant="danger" disabled={!canWrite} onClick={() => handleFault(selectedCard.card!.cardId)} data-testid="p18-detail-fault">
                    模拟该卡故障
                  </Btn>
                  {!canWrite ? <span className="v4-muted">查看者只读：故障/换卡入口已禁用</span> : null}
                </div>
              )}
            </div>
            <div>
              <div className="ma-cell-sub" style={{ marginBottom: 4 }}>
                样品时间序列（窗口内 {selectedCard.samples.length} 条）
              </div>
              {selectedCard.samples.length > 0 ? (
                <>
                  <MiniChart
                    points={selectedCard.samples.map((s) => ({ label: formatTime(s.at), value: s.computeUtil * 100 }))}
                    unit="计算利用率 %"
                    tone="blue"
                    testId="p18-card-chart-compute"
                  />
                  <div style={{ height: 6 }} />
                  <MiniChart
                    points={selectedCard.samples.map((s) => ({ label: formatTime(s.at), value: s.tempC }))}
                    unit="温度 ℃"
                    tone="amber"
                    height={90}
                    testId="p18-card-chart-temp"
                  />
                </>
              ) : (
                <EmptyState
                  title="窗口内无该卡样本"
                  description={`${selectedCard.card?.missingReason || '监控缺测'}；可切换至 5 分钟/15 分钟窗口查看 07:55–07:59 样本。`}
                />
              )}
            </div>
          </div>
          {selectedCard.faults.length > 0 ? (
            <div className="ma-detail-box">
              <strong>故障记录（保留原卡历史）</strong>
              <table className="v4-table" style={{ marginTop: 6 }}>
                <thead>
                  <tr>
                    <th>故障 ID</th>
                    <th>目标</th>
                    <th>开始</th>
                    <th>恢复</th>
                    <th>状态</th>
                    <th>恢复人</th>
                    <th>原因</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedCard.faults.map((f) => (
                    <tr key={f.id}>
                      <td>{f.id}</td>
                      <td>{f.targetType === 'card' ? `单卡 ${f.targetId}` : f.targetType === 'node' ? `节点 ${f.targetId}` : `产线 ${f.targetId}`}</td>
                      <td>{monoTime(f.startedAt)}</td>
                      <td>{f.recoveredAt ? monoTime(f.recoveredAt) : '未恢复'}</td>
                      <td><StatusBadge status={f.status === 'active' ? '故障' : '已恢复'} /></td>
                      <td>{f.recoveredBy || '—'}</td>
                      <td>{f.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Panel>
      ) : null}

      <Panel
        title="故障 / 恢复时间线"
        description="按时间列出故障与恢复事件；可一键保留故障时段到当前监控时间窗，便于复盘。"
        padded={false}
      >
        {timeline.length === 0 ? (
          <EmptyState title="暂无故障记录" description="当前场景尚未发生节点/单卡/产线故障；可从单卡列表或顶部故障注入入口模拟。" />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="v4-table" data-testid="p18-fault-timeline">
              <thead>
                <tr>
                  <th>故障 ID</th>
                  <th>对象</th>
                  <th>开始</th>
                  <th>恢复</th>
                  <th>持续</th>
                  <th>状态</th>
                  <th>窗口内</th>
                  <th>原因</th>
                  <th>保留时段</th>
                </tr>
              </thead>
              <tbody>
                {timeline.map((f) => (
                  <tr key={f.faultId} className={f.withinWindow ? 'ma-row-focus' : ''}>
                    <td>{f.faultId}</td>
                    <td>{f.targetType === 'line' ? '生产线' : f.targetType === 'node' ? '节点' : '加速卡'} {f.targetLabel}</td>
                    <td>{monoTime(f.startedAt)}</td>
                    <td>{f.recoveredAt ? monoTime(f.recoveredAt) : '未恢复'}</td>
                    <td className="num">{f.durationSec != null ? `${Math.round(f.durationSec)} 秒` : '—'}</td>
                    <td><StatusBadge status={f.status === 'active' ? '故障' : '已恢复'} /></td>
                    <td>{f.withinWindow ? <Badge tone="blue">是</Badge> : <span className="v4-muted">否</span>}</td>
                    <td>{f.reason}</td>
                    <td>
                      <button type="button" className="v4-link-btn" onClick={() => keepFaultWindow(f)} data-testid={`p18-keep-window-${f.faultId}`}>
                        保留时段 →
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}