import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, StatusBadge, Btn, EmptyState, Tabs, Modal, Field } from '../../components/ui';
import { useV4Store, getRole } from '../../mock/store';
import { can } from '../../permissions';
import {
  opsSelectors,
  opsActions,
  evaluateRuleState,
  alertMetricStatus,
  alertDurationSec,
} from '../../mock/ops';
import type { Alert, AlertLevel, AlertRule } from '../../mock/types';
import { formatDuration, fmtTime as formatTime } from '../../format';
import { go, monoTime } from './shared';

const LEVEL_TONE: Record<AlertLevel, 'red' | 'amber' | 'blue' | 'gray'> = {
  紧急: 'red',
  严重: 'red',
  警告: 'amber',
  提示: 'blue',
};

export default function P23Page() {
  const state = useV4Store();
  const role = getRole();
  const canWrite = can(role, 'write');
  const [tab, setTab] = useState<'current' | 'history' | 'rules'>('current');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [historyQuery, setHistoryQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(() => {
    const sp = new URLSearchParams(window.location.search);
    const focus = sp.get('focus') || '';
    if (focus) {
      const a = state.alerts.find((x) => x.id === focus);
      if (a && a.status === '已关闭') return focus;
      // 非关闭焦点默认显示在当前标签
    }
    return focus;
  });
  const [closeTarget, setCloseTarget] = useState<Alert | null>(null);
  const [closeReason, setCloseReason] = useState('');
  const [closeError, setCloseError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [ruleForm, setRuleForm] = useState({
    name: '',
    scope: '产品线',
    objectType: 'productLine',
    metric: '',
    unit: '%',
    window: '5 分钟',
    condition: '',
    durationSec: '300',
    recoverCondition: '',
    level: '警告' as AlertLevel,
  });

  const currentAlerts = useMemo(() => {
    const list = state.alerts.filter((a) => a.status !== '已关闭').filter((a) => statusFilter === 'all' || a.status === statusFilter);
    return [...list].sort((a, b) => {
      const order = opsSelectors.alertStatusOrder;
      return order(a) - order(b) || Date.parse(b.startedAt) - Date.parse(a.startedAt);
    });
  }, [state.alerts, statusFilter]);
  const historyAlerts = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return state.alerts
      .filter((a) => a.status === '已关闭')
      .filter((a) => !q || [a.title, a.id, a.resolution || '', a.assignee || ''].some((v) => v.toLowerCase().includes(q)))
      .sort((a, b) => Date.parse(b.closedAt || b.startedAt) - Date.parse(a.closedAt || a.startedAt));
  }, [state.alerts, historyQuery]);
  const activeAlerts = state.alerts.filter((a) => a.status === '待确认' || a.status === '处理中');
  const recoveredUnclosed = state.alerts.filter((a) => a.status === '已恢复');
  const selected = selectedId ? state.alerts.find((a) => a.id === selectedId) || null : null;
  const selectedStatus = selected ? alertMetricStatus(state, selected) : null;
  const selectedRule = selected?.ruleId ? state.alertRules.find((r) => r.id === selected.ruleId) || null : null;
  const relatedFaults = selected
    ? state.faults.filter((f) => f.targetId === selected.objectId || (selected.productLineId && state.productionLines.find((l) => l.productLineId === selected.productLineId && l.id === f.targetId)))
    : [];
  const relatedNodes = selected
    ? selected.objectType === 'card'
      ? [state.cards.find((c) => c.id === selected.objectId)?.nodeId].filter(Boolean) as string[]
      : selected.objectType === 'node'
        ? [selected.objectId]
        : selected.objectType === 'productionLine'
          ? state.productionLines.find((l) => l.id === selected.objectId)?.nodeIds || []
          : state.nodes.map((n) => n.id)
    : [];

  const flash = (tone: 'ok' | 'err', text: string) => setNotice({ tone, text });

  const handleAck = (id: string) => {
    if (!canWrite) {
      flash('err', '查看者只读，不能领取告警');
      return;
    }
    try {
      opsActions.ackAlert(id);
      flash('ok', `已领取告警 ${id}，状态进入处理中`);
    } catch (e) {
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  const openClose = (a: Alert) => {
    if (!canWrite) {
      flash('err', '查看者只读，不能关闭告警');
      return;
    }
    setCloseTarget(a);
    setCloseReason('');
    setCloseError(a.status !== '已恢复' ? '告警尚未恢复：恢复前不允许以关闭隐藏异常' : '');
  };

  const submitClose = () => {
    if (!closeTarget) return;
    if (!closeReason.trim()) {
      setCloseError('关闭告警必须填写处置结论/原因');
      return;
    }
    try {
      opsActions.closeAlert(closeTarget.id, closeReason.trim());
      setCloseTarget(null);
      setCloseReason('');
      setCloseError('');
      flash('ok', `告警 ${closeTarget.id} 已关闭并记录处置结论`);
    } catch (e) {
      setCloseError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleEvaluate = () => {
    if (!canWrite) {
      flash('err', '查看者只读，不能评估/生成告警');
      return;
    }
    try {
      const r = opsActions.evaluateAlerts();
      flash('ok', `规则评估完成：评估 ${r.evaluated} 条启用规则，新建/合并告警 ${r.created} 条，自动恢复 ${r.recovered} 条，缺测 ${r.missing} 条（缺测不清除告警）`);
    } catch (e) {
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  const handleToggleRule = (r: AlertRule) => {
    if (!canWrite) {
      flash('err', '查看者只读，不能启停规则');
      return;
    }
    try {
      opsActions.toggleAlertRule(r.id, !r.enabled);
      flash('ok', `规则 ${r.id} 已${r.enabled ? '停用' : '启用'}`);
    } catch (e) {
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  const submitCreateRule = () => {
    if (!canWrite) {
      setCloseError('查看者只读');
      return;
    }
    try {
      opsActions.createAlertRule({
        name: ruleForm.name,
        scope: ruleForm.scope,
        objectType: ruleForm.objectType,
        metric: ruleForm.metric,
        unit: ruleForm.unit,
        window: ruleForm.window,
        condition: ruleForm.condition,
        durationSec: Number(ruleForm.durationSec) || 0,
        recoverCondition: ruleForm.recoverCondition,
        level: ruleForm.level,
        enabled: true,
      });
      setCreateOpen(false);
      setRuleForm({ name: '', scope: '产品线', objectType: 'productLine', metric: '', unit: '%', window: '5 分钟', condition: '', durationSec: '300', recoverCondition: '', level: '警告' });
      flash('ok', '已新建自定义告警规则（默认启用）');
    } catch (e) {
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  const renderAlertTable = (list: Alert[], showResolution = false) => (
    <div style={{ overflowX: 'auto' }}>
      <table className="v4-table" data-testid={showResolution ? 'p23-history-table' : 'p23-current-table'}>
        <thead>
          <tr>
            <th>等级</th>
            <th>告警</th>
            <th>影响范围</th>
            <th>开始时间</th>
            <th className="num">次数</th>
            <th>处理人</th>
            <th className="num">持续时长</th>
            <th>状态</th>
            <th>数据状态</th>
            {showResolution ? <th>处置结论</th> : null}
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {list.map((a) => {
            const ms = alertMetricStatus(state, a);
            const pl = a.productLineId ? state.productLines.find((p) => p.id === a.productLineId) : null;
            const customers = (a.impactCustomers || []).map((id) => state.customers.find((c) => c.id === id)?.name || id);
            return (
              <tr key={a.id} className={selectedId === a.id ? 'ma-row-focus' : ''} data-testid={`p23-alert-row-${a.id}`}>
                <td><Badge tone={LEVEL_TONE[a.level]}>{a.level}</Badge></td>
                <td>
                  <span className="ma-cell-main">{a.title}</span>
                  <div className="ma-cell-sub">{a.id} · {a.objectType === 'card' ? '加速卡' : a.objectType === 'node' ? '节点' : a.objectType === 'productionLine' ? '生产线' : a.objectType === 'productLine' ? '产品线' : a.objectType === 'gateway' ? '网关' : '工厂'} {a.objectName || a.objectId}</div>
                </td>
                <td>
                  {pl ? `${pl.code} ${pl.name}` : a.productLineId || '—'}
                  <div className="ma-cell-sub">影响客户：{customers.join('、') || '—'}</div>
                </td>
                <td>{monoTime(a.startedAt)}</td>
                <td className="num">{a.count}</td>
                <td>{a.assignee || <span className="v4-muted">未领取</span>}</td>
                <td className="num">{formatDuration(alertDurationSec(a, state.clock))}</td>
                <td>
                  <StatusBadge status={a.status} />
                  {a.status === '已恢复' && !a.closedAt ? <div className="ma-cell-sub">已满足恢复条件，自动恢复</div> : null}
                </td>
                <td>
                  {ms.missing ? <Badge tone="amber">缺测</Badge> : <span className="v4-muted">正常</span>}
                  {ms.missing ? <div className="ma-cell-sub">{ms.note}</div> : null}
                </td>
                {showResolution ? <td>{a.resolution || '—'}<div className="ma-cell-sub">关闭 {a.closedAt ? monoTime(a.closedAt) : '—'}</div></td> : null}
                <td>
                  <div className="ma-inline-actions">
                    <button type="button" className="v4-link-btn" onClick={() => setSelectedId(a.id)} data-testid={`p23-view-${a.id}`}>详情</button>
                    {!showResolution && a.status === '待确认' ? (
                      <Btn size="sm" variant="primary" disabled={!canWrite} onClick={() => handleAck(a.id)} data-testid={`p23-ack-${a.id}`}>领取</Btn>
                    ) : null}
                    {!showResolution && a.status === '处理中' ? <span className="ma-cell-sub">处置中</span> : null}
                    {!showResolution && a.status === '已恢复' ? (
                      <Btn size="sm" variant="default" disabled={!canWrite} onClick={() => openClose(a)} data-testid={`p23-close-${a.id}`}>关闭</Btn>
                    ) : null}
                    {!showResolution && (a.status === '待确认' || a.status === '处理中') ? (
                      <Btn size="sm" variant="subtle" disabled title="恢复前不允许关闭隐藏异常" onClick={() => openClose(a)} data-testid={`p23-close-blocked-${a.id}`}>关闭</Btn>
                    ) : null}
                  </div>
                </td>
              </tr>
            );
          })}
          {list.length === 0 ? (
            <tr>
              <td colSpan={showResolution ? 11 : 10}>
                <EmptyState
                  title={showResolution ? '暂无历史关闭告警' : '暂无当前告警'}
                  description={showResolution ? '告警在恢复后填写处置结论关闭，会出现在历史标签中。' : '当前无待确认/处理中/已恢复未关闭的告警。'}
                />
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="v4-page" data-testid="page-P23">
      <PageHeader
        title="告警中心"
        subtitle={`P23 · 生产监控 · ${state.factory?.name || '—'}`}
        description="当前、历史、规则三个标签；等级、影响范围、开始时间、次数、处理人与持续时长；生命周期 待确认→处理中→已恢复→关闭；规则不执行重启/扩容。"
        actions={
          <>
            <Badge tone="blue" dot>实时快照 {formatTime(state.clock)}</Badge>
            <Badge tone={activeAlerts.length > 0 ? 'red' : 'green'}>活动告警 {activeAlerts.length}</Badge>
            <Badge tone={recoveredUnclosed.length > 0 ? 'amber' : 'gray'}>已恢复待关闭 {recoveredUnclosed.length}</Badge>
          </>
        }
      />

      {notice ? (
        <div className={`ma-${notice.tone === 'ok' ? 'hint' : 'danger'}`} data-testid="p23-notice">
          {notice.text}{' '}
          <button type="button" className="v4-link-btn" onClick={() => setNotice(null)}>关闭</button>
        </div>
      ) : null}

      <div className="v4-metric-grid">
        <Metric label="待确认" value={state.alerts.filter((a) => a.status === '待确认').length} unit="条" tone={state.alerts.some((a) => a.status === '待确认') ? 'red' : 'default'} sub="新触发告警等待领取；未领取也可按恢复条件自动恢复" />
        <Metric label="处理中" value={state.alerts.filter((a) => a.status === '处理中').length} unit="条" tone="amber" sub="已领取，处置人记录在案" />
        <Metric label="已恢复（待关闭）" value={recoveredUnclosed.length} unit="条" tone="green" sub="满足恢复条件自动恢复；需填写处置结论后关闭" />
        <Metric label="历史已关闭 / 规则" value={`${state.alerts.filter((a) => a.status === '已关闭').length} / ${state.alertRules.length}`} sub={`启用规则 ${state.alertRules.filter((r) => r.enabled).length} 条 · 缺测单独标记、不以零值清除告警`} />
      </div>

      <Tabs
        items={[
          { key: 'current', label: '当前告警', count: state.alerts.filter((a) => a.status !== '已关闭').length },
          { key: 'history', label: '历史告警', count: state.alerts.filter((a) => a.status === '已关闭').length },
          { key: 'rules', label: '告警规则', count: state.alertRules.length },
        ]}
        value={tab}
        onChange={(k) => setTab(k as typeof tab)}
      />

      {tab === 'current' ? (
        <Panel
          title="当前告警"
          description="相同规则 + 对象的持续/再次事件合并并累计次数；恢复前不允许关闭隐藏异常。"
          actions={
            <div className="ma-inline-actions">
              <select
                className="v4-select"
                style={{ height: 28, fontSize: 12 }}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                data-testid="p23-status-filter"
              >
                <option value="all">全部非关闭</option>
                <option value="待确认">待确认</option>
                <option value="处理中">处理中</option>
                <option value="已恢复">已恢复</option>
              </select>
              <Btn size="sm" disabled={!canWrite} onClick={handleEvaluate} data-testid="p23-evaluate-rules">
                按当前指标评估规则
              </Btn>
            </div>
          }
          padded={false}
        >
          {renderAlertTable(currentAlerts, false)}
        </Panel>
      ) : null}

      {tab === 'history' ? (
        <Panel
          title="历史告警"
          description="已关闭告警保留处置结论、处置人与故障时段；可按标题/ID/处置结论/处理人查询。"
          actions={
            <input
              className="v4-input"
              style={{ height: 28, width: 220, fontSize: 12 }}
              placeholder="搜索标题 / ID / 结论 / 处理人"
              value={historyQuery}
              onChange={(e) => setHistoryQuery(e.target.value)}
              data-testid="p23-history-search"
            />
          }
          padded={false}
        >
          {renderAlertTable(historyAlerts, true)}
        </Panel>
      ) : null}

      {tab === 'rules' ? (
        <Panel
          title="告警规则"
          description="预置规则覆盖节点失联、单卡故障、温度/显存异常、集群调度失败、实例异常、保障缺口、缓存命中偏差、长期闲置、时延、成功率、网关无目标；规则只生成/合并告警，不执行重启/扩容。"
          actions={
            <div className="ma-inline-actions">
              <Btn size="sm" disabled={!canWrite} onClick={handleEvaluate} data-testid="p23-evaluate-rules-2">按当前指标评估规则</Btn>
              <Btn size="sm" variant="primary" disabled={!canWrite} onClick={() => setCreateOpen(true)} data-testid="p23-new-rule">新建规则</Btn>
            </div>
          }
        >
          <div className="ma-hint">
            规则字段：对象范围、指标、单位、聚合窗口、比较条件、持续时间、恢复条件、等级、开关。示例：输出产能利用率连续 5 分钟 &gt; 90% 触发，连续 3 分钟 &lt; 80% 恢复。缺测单独标记为“缺测”，不得用零值清除告警；恢复前不允许关闭隐藏异常。
          </div>
          <div className="ma-grid-2" data-testid="p23-rules-grid">
            {state.alertRules.map((r) => {
              const ev = evaluateRuleState(state, r);
              return (
                <div key={r.id} className="ma-rule-card" data-testid={`p23-rule-${r.id}`}>
                  <div className="ma-rule-head">
                    <div>
                      <div className="ma-cell-main">{r.name}</div>
                      <div className="ma-cell-sub">
                        {r.id} · {r.builtin ? '预置' : '自定义'} · 对象范围：{r.scope}（{r.objectType}）
                      </div>
                    </div>
                    <div className="ma-inline-actions">
                      <Badge tone={LEVEL_TONE[r.level]}>{r.level}</Badge>
                      <label className="ma-switch">
                        <input
                          type="checkbox"
                          checked={r.enabled}
                          disabled={!canWrite}
                          onChange={() => handleToggleRule(r)}
                          data-testid={`p23-rule-toggle-${r.id}`}
                        />
                        {r.enabled ? '启用' : '停用'}
                      </label>
                    </div>
                  </div>
                  <table className="v4-table" style={{ marginTop: 6 }}>
                    <tbody>
                      <tr>
                        <td style={{ width: 96 }}>指标 / 单位</td>
                        <td>{r.metric}{r.unit ? `（${r.unit}）` : ''}</td>
                      </tr>
                      <tr>
                        <td>聚合窗口</td>
                        <td>{r.window || '—'}</td>
                      </tr>
                      <tr>
                        <td>比较条件</td>
                        <td>{r.condition}</td>
                      </tr>
                      <tr>
                        <td>持续时间</td>
                        <td>{r.durationSec != null ? `${r.durationSec} 秒` : '—'}</td>
                      </tr>
                      <tr>
                        <td>恢复条件</td>
                        <td>{r.recoverCondition || '—'}</td>
                      </tr>
                      <tr>
                        <td>当前评估</td>
                        <td>
                          {ev.missing ? (
                            <Badge tone="amber">缺测</Badge>
                          ) : ev.triggered ? (
                            <Badge tone="red">命中</Badge>
                          ) : (
                            <Badge tone="green">正常</Badge>
                          )}{' '}
                          {ev.observed}
                          {ev.missingReason ? <div className="ma-cell-sub">{ev.missingReason}</div> : null}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>
        </Panel>
      ) : null}

      {selected ? (
        <Panel
          title={`告警详情 · ${selected.title}`}
          description={`${selected.id} · ${selected.level} · ${selected.status} · 开始 ${monoTime(selected.startedAt)} · 持续 ${formatDuration(alertDurationSec(selected, state.clock))} · 累计 ${selected.count} 次`}
          actions={<Btn size="sm" variant="subtle" onClick={() => setSelectedId('')}>收起</Btn>}
        >
          <div className="ma-grid-2">
            <div>
              <dl className="ma-kv">
                <dt>对象 / 影响范围</dt>
                <dd>
                  {selected.objectType} · {selected.objectName || selected.objectId}
                  {selected.productLineId ? ` · 产品线 ${selected.productLineId}` : ''}
                  <div className="ma-cell-sub">{selected.impact || '—'}</div>
                </dd>
                <dt>影响客户</dt>
                <dd>{(selected.impactCustomers || []).map((id) => state.customers.find((c) => c.id === id)?.name || id).join('、') || '—'}</dd>
                <dt>关联设备</dt>
                <dd>{relatedNodes.length ? relatedNodes.join('、') : '—'}{selected.objectType === 'card' ? `（原卡 ${selected.objectId}）` : ''}</dd>
                <dt>处置人</dt>
                <dd>{selected.assignee || '未领取'}</dd>
                <dt>触发规则</dt>
                <dd>{selectedRule ? `${selectedRule.name}（${selectedRule.metric} ${selectedRule.condition}；恢复：${selectedRule.recoverCondition || '—'}）` : selected.ruleId || '演示故障事件'}</dd>
                <dt>数据状态</dt>
                <dd>
                  {selectedStatus?.missing ? <Badge tone="amber">缺测</Badge> : <Badge tone="green">证据完好</Badge>} {selectedStatus?.note || ''}
                </dd>
                <dt>恢复证据</dt>
                <dd>
                  {selected.recoveredAt ? `恢复时刻 ${monoTime(selected.recoveredAt)}；时间线记录 ${selected.timeline.filter((t) => t.action === '恢复').map((t) => t.note || '恢复').join('；') || '已恢复'}` : '尚未恢复（待满足恢复条件）'}
                </dd>
                <dt>关闭结论</dt>
                <dd>{selected.status === '已关闭' ? `${selected.resolution || '—'}（关闭于 ${monoTime(selected.closedAt)}）` : selected.status === '已恢复' ? '待填写处置结论关闭' : '恢复前不允许关闭'}</dd>
              </dl>
              <div className="ma-inline-actions" style={{ marginTop: 8 }}>
                {selected.status === '待确认' ? <Btn size="sm" variant="primary" disabled={!canWrite} onClick={() => handleAck(selected.id)} data-testid="p23-detail-ack">领取</Btn> : null}
                {selected.status === '已恢复' ? <Btn size="sm" variant="primary" disabled={!canWrite} onClick={() => openClose(selected)} data-testid="p23-detail-close">填写处置结论并关闭</Btn> : null}
                {selected.objectType === 'card' ? (
                  <Btn size="sm" onClick={() => go('/monitoring/compute', { alert: selected.id, card: selected.objectId, mrange: '15m' })} data-testid="p23-drill-card">下钻 P18 单卡 →</Btn>
                ) : null}
                {selected.objectType === 'node' ? (
                  <Btn size="sm" onClick={() => go('/monitoring/compute', { alert: selected.id, node: selected.objectId, mrange: '15m' })}>下钻 P18 节点 →</Btn>
                ) : null}
                {selected.objectType === 'productionLine' ? (
                  <Btn size="sm" onClick={() => go('/monitoring/lines', { line: selected.objectId, mrange: '24h' })}>下钻 P20 生产线 →</Btn>
                ) : null}
                {selected.productLineId ? (
                  <Btn size="sm" variant="ghost" onClick={() => go('/monitoring/products', { productLine: selected.productLineId, mrange: '24h' })}>下钻 P21 产品线 / 保障时窗 →</Btn>
                ) : null}
                {selected.productLineId ? (
                  <Btn size="sm" variant="ghost" onClick={() => go('/production/ledger', { productLine: selected.productLineId, window: selected.startedAt })}>P14 产能台账 →</Btn>
                ) : null}
              </div>
            </div>
            <div>
              <div className="ma-cell-sub" style={{ marginBottom: 4 }}>告警时间线</div>
              <ul className="ma-timeline" data-testid="p23-timeline">
                {selected.timeline.map((t, idx) => (
                  <li key={idx}>
                    <span className="v4-muted">{monoTime(t.at)}{t.actor ? ` · ${t.actor}` : ''}</span>
                    <span><strong>{t.action}</strong>{t.note ? ` — ${t.note}` : ''}</span>
                  </li>
                ))}
              </ul>
              {relatedFaults.length > 0 ? (
                <div className="ma-detail-box">
                  <strong>故障时段（可查，不因恢复/关闭改写）</strong>
                  <table className="v4-table" style={{ marginTop: 6 }}>
                    <thead>
                      <tr>
                        <th>故障</th>
                        <th>目标</th>
                        <th>开始</th>
                        <th>恢复</th>
                        <th>状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {relatedFaults.map((f) => (
                        <tr key={f.id}>
                          <td>{f.id}</td>
                          <td>{f.targetType === 'card' ? '单卡' : f.targetType === 'node' ? '节点' : '产线'} {f.targetId}</td>
                          <td>{monoTime(f.startedAt)}</td>
                          <td>{f.recoveredAt ? monoTime(f.recoveredAt) : '未恢复'}</td>
                          <td><StatusBadge status={f.status === 'active' ? '故障' : '已恢复'} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="ma-inline-actions" style={{ marginTop: 6 }}>
                    <button type="button" className="v4-link-btn" onClick={() => go('/monitoring/compute', { alert: selected.id, card: selected.objectType === 'card' ? selected.objectId : undefined, node: selected.objectType === 'node' ? selected.objectId : undefined, mrange: '24h' })}>
                      P18 故障/恢复时间线（保留时段）→
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </Panel>
      ) : null}

      <Modal
        open={!!closeTarget}
        title={closeTarget ? `关闭告警 · ${closeTarget.title}` : '关闭告警'}
        onClose={() => setCloseTarget(null)}
        testId="p23-close-modal"
        footer={
          <>
            <Btn variant="ghost" onClick={() => setCloseTarget(null)}>取消</Btn>
            <Btn variant="primary" onClick={submitClose} disabled={!closeTarget || closeTarget.status !== '已恢复'} data-testid="p23-close-submit">确认关闭</Btn>
          </>
        }
      >
        {closeTarget ? (
          <>
            {closeTarget.status !== '已恢复' ? (
              <div className="ma-danger">当前状态为「{closeTarget.status}」，恢复前不允许关闭隐藏异常，请先完成故障恢复/复验或等待恢复条件满足。</div>
            ) : (
              <div className="ma-hint">告警已恢复（恢复时刻 {closeTarget.recoveredAt ? monoTime(closeTarget.recoveredAt) : '—'}）。请填写处置结论/原因后关闭；关闭后进入历史标签，故障时段仍可查。</div>
            )}
            <Field label="处置结论 / 原因" required error={closeError}>
              <textarea
                className="v4-textarea"
                rows={4}
                value={closeReason}
                onChange={(e) => { setCloseReason(e.target.value); if (closeError && e.target.value.trim()) setCloseError(''); }}
                placeholder="例如：L02 故障排除并完成复验，已记录原因并恢复正常"
                data-testid="p23-close-reason"
              />
            </Field>
          </>
        ) : null}
      </Modal>

      <Modal
        open={createOpen}
        title="新建自定义告警规则"
        onClose={() => setCreateOpen(false)}
        testId="p23-create-rule-modal"
        width={620}
        footer={
          <>
            <Btn variant="ghost" onClick={() => setCreateOpen(false)}>取消</Btn>
            <Btn variant="primary" onClick={submitCreateRule} disabled={!canWrite} data-testid="p23-create-rule-submit">保存规则</Btn>
          </>
        }
      >
        <div className="ma-grid-2">
          <Field label="规则名称" required>
            <input className="v4-input" value={ruleForm.name} onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })} placeholder="例如：输出负载持续偏高" data-testid="p23-rule-name" />
          </Field>
          <Field label="对象范围" required>
            <select className="v4-select" value={ruleForm.objectType} onChange={(e) => setRuleForm({ ...ruleForm, objectType: e.target.value, scope: e.target.value === 'productLine' ? '产品线' : e.target.value === 'productionLine' ? '生产线' : e.target.value === 'card' ? '加速卡' : e.target.value === 'node' ? '节点' : e.target.value === 'gateway' ? '网关' : '工厂' })} data-testid="p23-rule-scope">
              <option value="productLine">产品线</option>
              <option value="productionLine">生产线</option>
              <option value="card">加速卡</option>
              <option value="node">节点</option>
              <option value="gateway">网关</option>
            </select>
          </Field>
          <Field label="指标" required>
            <input className="v4-input" value={ruleForm.metric} onChange={(e) => setRuleForm({ ...ruleForm, metric: e.target.value })} placeholder="例如：输出产能利用率" data-testid="p23-rule-metric" />
          </Field>
          <Field label="单位">
            <input className="v4-input" value={ruleForm.unit} onChange={(e) => setRuleForm({ ...ruleForm, unit: e.target.value })} placeholder="% / ℃ / ms / 秒" data-testid="p23-rule-unit" />
          </Field>
          <Field label="聚合窗口">
            <input className="v4-input" value={ruleForm.window} onChange={(e) => setRuleForm({ ...ruleForm, window: e.target.value })} placeholder="5 分钟 / 15 分钟 / 即时" data-testid="p23-rule-window" />
          </Field>
          <Field label="比较条件" required>
            <input className="v4-input" value={ruleForm.condition} onChange={(e) => setRuleForm({ ...ruleForm, condition: e.target.value })} placeholder="例如：连续 5 分钟 > 90%" data-testid="p23-rule-condition" />
          </Field>
          <Field label="持续时间（秒）">
            <input className="v4-input" type="number" min={0} value={ruleForm.durationSec} onChange={(e) => setRuleForm({ ...ruleForm, durationSec: e.target.value })} data-testid="p23-rule-duration" />
          </Field>
          <Field label="等级" required>
            <select className="v4-select" value={ruleForm.level} onChange={(e) => setRuleForm({ ...ruleForm, level: e.target.value as AlertLevel })} data-testid="p23-rule-level">
              <option value="紧急">紧急</option>
              <option value="严重">严重</option>
              <option value="警告">警告</option>
              <option value="提示">提示</option>
            </select>
          </Field>
          <Field label="恢复条件">
            <input className="v4-input" value={ruleForm.recoverCondition} onChange={(e) => setRuleForm({ ...ruleForm, recoverCondition: e.target.value })} placeholder="例如：连续 3 分钟 < 80%" data-testid="p23-rule-recover" />
          </Field>
          <Field label="范围说明">
            <input className="v4-input" value={ruleForm.scope} onChange={(e) => setRuleForm({ ...ruleForm, scope: e.target.value })} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}