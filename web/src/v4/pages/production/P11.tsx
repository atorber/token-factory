import { useEffect, useMemo, useState } from 'react';
import { PageHeader, Panel, Btn, Tabs, Badge, StatusBadge, EmptyState, Field, Modal, Metric } from '../../components/ui';
import { productionActions, productionSelectors, type LineActionPreview } from '../../mock/production';
import { recoverFault } from '../../mock/store';
import { navigate, withQuery } from '../../router';
import { fmtClock, fmtMonthDayTime, formatInt, formatMoney, formatPercent, formatVec, strategyLabel } from '../../format';
import {
  canWrite,
  ErrorList,
  KV,
  KVGrid,
  Muted,
  NoticeBanner,
  RiskBadge,
  useActionNotice,
  usePageState,
  useQuery,
  VecInline,
} from './shared';
import './prod.css';

type ActionKind = 'expand' | 'shrink' | 'pause' | 'resume' | 'release' | 'archive' | 'reject';

const ACTION_META: Record<ActionKind, { title: string; desc: string; danger?: boolean; confirm: string }> = {
  expand: { title: '扩容生产线', desc: '占用空闲整机节点进入预热：预热期间原有效产能保持不变，联验通过后才计入有效产能；支持 P/D 分开调整并重新联测（分离配方）。', confirm: '确认扩容（预热）' },
  shrink: { title: '缩容生产线', desc: '先预览保障，再排空释放；不强制中断。会新增或扩大已确认缺口时阻止操作。', danger: true, confirm: '确认缩容' },
  pause: { title: '暂停生产', desc: '保留占用、有效产能归零、继续计租；恢复需复核节点/租期/配方并重新预热。', danger: true, confirm: '确认暂停' },
  resume: { title: '恢复生产', desc: '复核原节点、租期、配方与基线后重新预热；预热期间有效产能为 0，联验通过后恢复。', confirm: '复核并开始预热' },
  release: { title: '停产释放', desc: '销毁实例、释放节点、保留配置；释放节点继续在租并改计闲置。停用/释放前逐窗复算保障。', danger: true, confirm: '确认停产释放' },
  archive: { title: '归档生产线', desc: '排空、解绑、释放后归档；只读保留配置与历史记录，禁止直接恢复。', danger: true, confirm: '确认归档' },
  reject: { title: '模拟预热/联验失败', desc: '失败只回收本次新增占用并保留诊断，原实例继续运行。', danger: true, confirm: '回收本次增量' },
};

export default function P11Page() {
  const { state, role } = usePageState();
  const query = useQuery();
  const writable = canWrite(role);
  const { notice, setNotice, clear, run } = useActionNotice();
  const [selectedId, setSelectedId] = useState<string>(query.get('line') || query.get('focus') || '');
  const [tab, setTab] = useState('instances');
  const [actionModal, setActionModal] = useState<{ kind: ActionKind; lineId: string; nodeId?: string; units?: number; role?: '混合' | 'P' | 'D'; reason?: string } | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardPL, setWizardPL] = useState('');

  const views = useMemo(() => productionSelectors.lineViews(state), [state]);
  const selected = selectedId ? productionSelectors.lineView(state, selectedId) : null;
  const paramLine = query.get('line') || query.get('focus') || '';
  const paramDeployment = query.get('deployment') || '';
  const paramProductLine = query.get('productLine') || '';
  const queryKey = query.toString();

  useEffect(() => {
    if (paramLine) setSelectedId(paramLine);
  }, [paramLine]);

  useEffect(() => {
    if (paramDeployment) setTab('deployments');
  }, [paramDeployment]);

  useEffect(() => {
    if (query.get('new') === '1' && writable) {
      setWizardPL(paramProductLine);
      setWizardOpen(true);
      navigate(withQuery('/production/lines', { productLine: paramProductLine || undefined }), { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  useEffect(() => {
    if (query.get('expand') !== '1' || !writable) return;
    let lid = paramLine;
    let nodeId = query.get('node') || '';
    if (!lid && paramProductLine) {
      const pv = productionSelectors.productLineView(state, paramProductLine);
      const gap = pv ? pv.risk.demandGap : { in: 0, out: 0 };
      const need = gap.in + gap.out > 0 ? gap : { in: 1, out: 1 };
      const sug = productionSelectors.suggestExpansion(state, paramProductLine, need);
      if (sug) {
        lid = sug.lineId;
        if (!nodeId) nodeId = sug.nodeId;
      }
    }
    if (lid) {
      setSelectedId(lid);
      setActionModal({ kind: 'expand', lineId: lid, nodeId, units: 1 });
      navigate(withQuery('/production/lines', { line: lid }), { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  const openAction = (kind: ActionKind, lineId: string, extra?: { nodeId?: string; units?: number }) => {
    setActionModal({ kind, lineId, nodeId: extra?.nodeId || '', units: extra?.units || 1, reason: '' });
  };

  return (
    <div className="v4-page" data-testid="page-P11">
      <PageHeader
        title="生产线"
        subtitle="P11 · 生产管理"
        description="按「集群与配方 → 资源组与角色 → 目标实例数与选机 → 影响预览 → 部署」建线；扩缩、预热/验收、暂停、恢复、停产释放与归档。生命周期与健康分列；未验收不贡献有效产能。"
        actions={
          <div className="v4-row">
            <Badge tone="blue">生产线 {views.length}</Badge>
            {writable ? (
              <Btn variant="primary" data-testid="p11-new" onClick={() => { setWizardPL(paramProductLine); setWizardOpen(true); }}>
                新建生产线
              </Btn>
            ) : (
              <Badge tone="gray">查看者只读</Badge>
            )}
          </div>
        }
      />
      <NoticeBanner notice={notice} onClose={clear} />

      {views.length === 0 ? (
        <Panel title="暂无生产线">
          <EmptyState
            title="还没有生产线"
            description="先完成集群/资源组/配方与标准基线发布，再从空闲整机中选机建线。fresh 场景可先完成 P02–P09 投建步骤，或直接新建生产线查看向导校验提示。"
            action={
              writable ? (
                <Btn variant="primary" onClick={() => setWizardOpen(true)}>
                  新建生产线
                </Btn>
              ) : undefined
            }
          />
        </Panel>
      ) : (
        <Panel title="生产线列表" description="实例数为「目标 / 已部署 / 运行 / 健康 / 异常 / 待部署」；待部署 = max(目标 − 已部署, 0)；成本为当前小时租金（暂停仍计生产，故障按故障，释放改闲置）。" padded={false}>
          <div className="v4-table-wrap" style={{ border: 0 }}>
            <table className="v4-table" data-testid="p11-table">
              <thead>
                <tr>
                  <th className="th-left">生产线</th>
                  <th className="th-left">集群 / 资源组</th>
                  <th className="th-left">配方</th>
                  <th className="th-left">所属产品线</th>
                  <th>目标 / 已部署 / 运行 / 健康 / 异常 / 待部署</th>
                  <th>状态</th>
                  <th>健康</th>
                  <th>标准产能</th>
                  <th>有效产能</th>
                  <th>当前小时成本</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {views.map((v) => (
                  <tr
                    key={v.line.id}
                    className={`is-clickable ${selectedId === v.line.id ? 'is-selected' : ''}`}
                    data-testid={`p11-row-${v.line.id}`}
                    onClick={() => {
                      setSelectedId(v.line.id);
                      setTab('instances');
                      navigate(withQuery('/production/lines', { line: v.line.id }), { replace: true });
                    }}
                  >
                    <td className="td-left">
                      <strong>{v.line.code}</strong> {v.line.name}
                      <div className="v4-muted v4-small">{v.line.nodeModel}</div>
                    </td>
                    <td className="td-left">
                      {v.cluster?.code || v.line.clusterId}
                      <div className="v4-muted v4-small">{v.groups.map((g) => g.code).join('、') || v.line.groupIds.join('、')}</div>
                    </td>
                    <td className="td-left">
                      {v.recipe ? `${v.recipe.code} ${v.recipe.version}` : v.line.recipeVersionId}
                      <div className="v4-muted v4-small">{v.recipe?.instanceSpec.role || '—'} · 单节点 {formatVec(v.line.unitCapacity, false)}</div>
                    </td>
                    <td className="td-left">
                      {v.productLine ? (
                        <span>
                          <strong>{v.productLine.code}</strong> {v.productLine.name}
                        </span>
                      ) : (
                        <Badge tone="gray">未关联</Badge>
                      )}
                    </td>
                    <td className="num">
                      <span title="目标 / 已部署 / 运行 / 健康 / 异常 / 待部署">
                        {v.counts.target} / {v.counts.deployed} / {v.counts.running} / {v.counts.healthy} / {v.counts.abnormal} / {v.counts.pendingDeploy}
                      </span>
                      {v.counts.pendingAcceptance > 0 ? <div className="v4-small v4-err-text">预热待联验 {v.counts.pendingAcceptance}</div> : null}
                    </td>
                    <td>
                      <StatusBadge status={v.line.status} />
                    </td>
                    <td>
                      <RiskBadge label={v.derivedHealth.label} />
                    </td>
                    <td className="num">
                      <VecInline v={v.standard} />
                    </td>
                    <td className="num">
                      <VecInline v={v.effective} />
                    </td>
                    <td className="num">{formatMoney(v.cost.total)}</td>
                    <td>
                      <div className="cell-actions">
                        <Btn size="sm" data-testid={`p11-detail-${v.line.id}`} onClick={(e) => { e.stopPropagation(); setSelectedId(v.line.id); setTab('instances'); }}>
                          详情
                        </Btn>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {selected ? (
        <div className="v4-detail-panel" data-testid="p11-detail">
          <div className="v4-detail-head">
            <div>
              <div className="v4-detail-title">
                {selected.line.code} · {selected.line.name}{' '}
                <StatusBadge status={selected.line.status} />
                <RiskBadge label={selected.derivedHealth.label} />
                {selected.recipe ? <Badge tone="blue">{selected.recipe.code} {selected.recipe.version} · {selected.recipe.instanceSpec.role}</Badge> : null}
              </div>
              <div className="v4-muted v4-small">
                集群 {selected.cluster?.code || selected.line.clusterId} · 资源组 {selected.groups.map((g) => `${g.code}(${g.allowedRoles.join('/')})`).join('、') || selected.line.groupIds.join('、')} · 当前部署版本 {selected.deployment.currentVersion}
                {selected.productLine ? ` · 关联 ${selected.productLine.code} ${selected.productLine.name}` : ' · 未关联产品线'}
              </div>
            </div>
            <div className="v4-row">
              {writable ? (
                <>
                  {selected.canValidate ? (
                    <>
                      <Btn variant="primary" data-testid="p11-validate" onClick={() => run(() => productionActions.validateLine(selected.line.id), (l) => `${l.code} 预热/联验通过，有效产能 ${formatVec({ in: l.unitCapacity.in * l.scale, out: l.unitCapacity.out * l.scale })}`)}>
                        预热/联验通过
                      </Btn>
                      <Btn variant="danger" data-testid="p11-reject" onClick={() => openAction('reject', selected.line.id)}>
                        模拟联验失败
                      </Btn>
                    </>
                  ) : null}
                  {selected.canExpand ? (
                    <Btn variant="primary" data-testid="p11-expand" onClick={() => openAction('expand', selected.line.id)}>
                      扩容
                    </Btn>
                  ) : null}
                  {selected.canShrink ? (
                    <Btn data-testid="p11-shrink" onClick={() => openAction('shrink', selected.line.id)}>
                      缩容
                    </Btn>
                  ) : null}
                  {selected.canPause ? (
                    <Btn data-testid="p11-pause" onClick={() => openAction('pause', selected.line.id)}>
                      暂停
                    </Btn>
                  ) : null}
                  {selected.canResume ? (
                    <Btn variant="primary" data-testid="p11-resume" onClick={() => openAction('resume', selected.line.id)}>
                      恢复
                    </Btn>
                  ) : null}
                  {selected.faulted || selected.line.health === '故障' ? (
                    <Btn variant="primary" data-testid="p11-recover" onClick={() => run(() => recoverFault(selected.line.id), '故障已恢复并自动恢复告警；请复验产能')}>
                      恢复故障并复检
                    </Btn>
                  ) : null}
                  {selected.canRelease ? (
                    <Btn variant="danger" data-testid="p11-release" onClick={() => openAction('release', selected.line.id)}>
                      停产释放
                    </Btn>
                  ) : null}
                  {selected.canArchive ? (
                    <Btn variant="danger" data-testid="p11-archive" onClick={() => openAction('archive', selected.line.id)}>
                      归档
                    </Btn>
                  ) : null}
                  {selected.line.status === '已停产' && writable ? (
                    <Btn data-testid="p11-redeploy" onClick={() => run(() => productionActions.redeployLine(selected.line.id, { autoAccept: false, reason: '停产产线重新选机部署' }), (l) => `${l.code} 已重新选机进入预热`)}>
                      重新部署
                    </Btn>
                  ) : null}
                </>
              ) : (
                <Badge tone="gray">查看者只读</Badge>
              )}
            </div>
          </div>

          {selected.line.status === '预热中' || selected.counts.pendingAcceptance > 0 ? (
            <div className="v4-warn-box" data-testid="p11-warming" style={{ marginBottom: 8 }}>
              <strong>{selected.line.status === '预热中' ? '预热中' : '扩容预热中'}：</strong>
              新增 {selected.counts.pendingAcceptance} 台尚未通过联验，不贡献有效产能（当前有效仍为 <VecInline v={selected.effective} />）；节点已占用并计租。请完成预热/联验或回收本次增量。
            </div>
          ) : null}
          {selected.failureReason ? (
            <div className="v4-warn-box" style={{ marginBottom: 8 }}>
              <strong>最近失败原因：</strong>
              {selected.failureReason}（已回收本次增量并保留诊断）
            </div>
          ) : null}
          {selected.line.status === '已归档' ? (
            <div className="v4-subtle-box" style={{ marginBottom: 8 }}>
              已归档（{selected.archivedAt ? fmtMonthDayTime(selected.archivedAt) : '—'}）：只读保留配置与历史记录，禁止直接恢复。
            </div>
          ) : null}

          <KVGrid cols={4}>
            <KV label="实例计数（目标/已部署/运行/健康/异常/待部署）">
              {selected.counts.target} / {selected.counts.deployed} / {selected.counts.running} / {selected.counts.healthy} / {selected.counts.abnormal} / {selected.counts.pendingDeploy}
              {selected.counts.pendingAcceptance > 0 ? <span className="v4-err-text"> · 待联验 {selected.counts.pendingAcceptance}</span> : null}
            </KV>
            <KV label="标准 / 有效产能（输入 / 输出）">
              标准 <VecInline v={selected.standard} /> · 有效 <VecInline v={selected.effective} />
            </KV>
            <KV label="当前小时成本">
              生产 {formatMoney(selected.cost.production)} · 故障 {formatMoney(selected.cost.fault)} · 闲置 {formatMoney(selected.cost.idle)} · 合计 {formatMoney(selected.cost.total)}
              <div className="v4-muted v4-small">节点小时租金 {formatMoney(selected.cost.hourlyRent)} · {selected.cost.cardHours.toFixed(1)} 卡时</div>
            </KV>
            <KV label="角色 / 拓扑">
              {selected.roleDetail?.topology === '分离' ? (
                selected.roleDetail.p || selected.roleDetail.d ? (
                  <>
                    P {selected.roleDetail.p ? `${selected.roleDetail.p.accepted}/${selected.roleDetail.p.target}` : '—'} · D {selected.roleDetail.d ? `${selected.roleDetail.d.accepted}/${selected.roleDetail.d.target}` : '—'} · 传输上限 {selected.roleDetail.transportLimit ?? '—'}
                  </>
                ) : (
                  '分离部署（P / D 可分别扩缩并重新联测）'
                )
              ) : (
                '混合部署（整机独占，不可分别调整 P/D）'
              )}
            </KV>
          </KVGrid>

          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { key: 'instances', label: '实例与节点', count: selected.instances.length },
              { key: 'deployments', label: '部署记录', count: selected.deployment.entries.length },
              { key: 'diagnostics', label: '预热诊断与监控' },
              { key: 'cost', label: '成本' },
            ]}
          />

          {tab === 'instances' ? (
            <div className="v4-stack" data-testid="p11-tab-instances">
              {selected.instances.length === 0 ? (
                <div className="v4-subtle-box">暂无活动实例（待部署/已停产释放/已归档）。</div>
              ) : (
                <div className="v4-table-wrap">
                  <table className="v4-table">
                    <thead>
                      <tr>
                        <th className="th-left">实例</th>
                        <th>角色</th>
                        <th className="th-left">节点 / 卡</th>
                        <th>状态</th>
                        <th>部署版本</th>
                        <th className="th-left">端点 / 就绪时间</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selected.instances.map((inst) => (
                        <tr key={inst.id}>
                          <td className="td-left">
                            <strong>{inst.id}</strong>
                          </td>
                          <td>{inst.roleLabel}</td>
                          <td className="td-left">
                            {inst.nodeCode} · {inst.cardIds.length} 卡
                          </td>
                          <td>
                            <StatusBadge status={inst.status} />
                          </td>
                          <td>
                            <Badge tone="blue">{inst.deploymentVersion}</Badge>
                          </td>
                          <td className="td-left">
                            <span className="v4-mono">{inst.endpoint || '—'}</span>
                            <div className="v4-muted v4-small">{inst.readyAt ? fmtMonthDayTime(inst.readyAt) : '—'}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div>
                <h3 className="v4-h3">占用节点（整机独占）</h3>
                {selected.nodes.length === 0 ? (
                  <div className="v4-subtle-box">当前无占用节点（释放后节点改为空闲并计闲置）。</div>
                ) : (
                  <div className="v4-table-wrap">
                    <table className="v4-table">
                      <thead>
                        <tr>
                          <th className="th-left">节点</th>
                          <th className="th-left">机型</th>
                          <th>卡数</th>
                          <th>节点小时租金</th>
                          <th className="th-left">集群 / 资源组</th>
                          <th>使用 / 健康</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selected.nodes.map((n) => (
                          <tr key={n.id}>
                            <td className="td-left">
                              <strong>{n.code}</strong>
                            </td>
                            <td className="td-left">{n.nodeModel}</td>
                            <td className="num">{n.cards} 卡</td>
                            <td className="num">{formatMoney(n.hourlyPrice)}</td>
                            <td className="td-left">
                              {n.clusterId || '—'} / {n.groupId || '—'}
                            </td>
                            <td>
                              {n.usage || '—'} / {n.health || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {tab === 'deployments' ? (
            <div className="v4-stack" data-testid="p11-tab-deployments">
              <div className="v4-subtle-box">
                部署版本记录：请求记录（P17）保留尝试当时的部署版本，可跳转核对历史部署；新版本通过扩产/重新部署生成，旧版本转为历史。
                {paramDeployment ? (
                  <div style={{ marginTop: 4 }}>
                    <strong>当前定位部署版本：</strong>
                    <Badge tone="blue">v{paramDeployment.replace(/^v/, '')}</Badge>
                    {selected.deployment.entries.find((e) => e.version === paramDeployment) ? (
                      <span>（{selected.deployment.entries.find((e) => e.version === paramDeployment)?.reason}；{selected.deployment.entries.find((e) => e.version === paramDeployment)?.status}）</span>
                    ) : (
                      <span className="v4-err-text">未找到该部署版本记录（可能为历史样例；当前版本 {selected.deployment.currentVersion}）</span>
                    )}
                  </div>
                ) : null}
              </div>
              <div className="v4-table-wrap">
                <table className="v4-table">
                  <thead>
                    <tr>
                      <th className="th-left">部署版本</th>
                      <th>状态</th>
                      <th className="th-left">原因</th>
                      <th className="th-left">时间</th>
                      <th className="th-left">节点</th>
                      <th className="th-left">实例</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.deployment.entries.map((d) => (
                      <tr key={d.version} className={paramDeployment === d.version ? 'is-selected' : ''}>
                        <td className="td-left">
                          <strong>{d.version}</strong>
                        </td>
                        <td>
                          <Badge tone={d.status === '当前' ? 'green' : 'gray'} dot>
                            {d.status}
                          </Badge>
                        </td>
                        <td className="td-left">{d.reason}</td>
                        <td className="td-left">{fmtClock(d.at)}</td>
                        <td className="td-left">{d.nodeIds.join('、') || '—'}</td>
                        <td className="td-left">{d.instanceIds.join('、') || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {tab === 'diagnostics' ? (
            <div className="v4-stack" data-testid="p11-tab-diagnostics">
              <div>
                <h3 className="v4-h3">部署、预热与运维诊断</h3>
                {selected.diagnostics.length === 0 ? (
                  <div className="v4-subtle-box">暂无诊断记录。</div>
                ) : (
                  <ul className="v4-timeline">
                    {selected.diagnostics.map((d, i) => (
                      <li key={i}>
                        <strong>{d.step}</strong> <Badge tone={d.status === '成功' ? 'green' : d.status === '失败' ? 'red' : 'amber'}>{d.status}</Badge>{' '}
                        <Muted>{fmtMonthDayTime(d.at)}</Muted>
                        <div>{d.message}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="v4-row">
                <Btn onClick={() => navigate(withQuery('/monitoring/lines', { line: selected.line.id }))}>生产线监控（P20）</Btn>
                <Btn onClick={() => navigate(withQuery('/production/ledger', { productLine: selected.productLine?.id || paramProductLine || undefined }))}>产能台账（P14）</Btn>
                {selected.productLine ? <Btn onClick={() => navigate(withQuery('/production/products', { line: selected.productLine?.id || '' }))}>所属产品线（P10）</Btn> : null}
              </div>
            </div>
          ) : null}

          {tab === 'cost' ? (
            <div className="v4-stack" data-testid="p11-tab-cost">
              <div className="v4-subtle-box">{selected.cost.note}</div>
              <KVGrid cols={4}>
                <KV label="当前小时合计">{formatMoney(selected.cost.total)}</KV>
                <KV label="生产成本（含预热/暂停未释放）">{formatMoney(selected.cost.production)}</KV>
                <KV label="故障成本">{formatMoney(selected.cost.fault)}</KV>
                <KV label="闲置 / 维护 / 评测">{formatMoney(selected.cost.idle + selected.cost.maintenance + selected.cost.qa)}</KV>
              </KVGrid>
              <div className="v4-muted v4-small">
                计费窗口 {fmtClock(selected.cost.windowStart)} – {fmtClock(selected.cost.windowEnd)} · 卡时 {selected.cost.cardHours.toFixed(1)} · 节点小时租金 {formatMoney(selected.cost.hourlyRent)}
              </div>
              <FeasiblePointsControl state={state} lineId={selected.line.id} writable={writable} />
            </div>
          ) : null}
        </div>
      ) : null}

      <LineActionModal
        state={state}
        modal={actionModal}
        writable={writable}
        onClose={() => setActionModal(null)}
        onChange={(m) => setActionModal(m)}
        onDone={(msg) => {
          setNotice({ tone: 'ok', text: msg });
          setActionModal(null);
        }}
        onError={(msg) => setNotice({ tone: 'err', text: msg })}
      />

      <LineWizard
        open={wizardOpen}
        state={state}
        initialProductLine={wizardPL}
        onClose={() => setWizardOpen(false)}
        onCreated={(lineId) => {
          setWizardOpen(false);
          setSelectedId(lineId);
          setNotice({ tone: 'ok', text: `生产线 ${lineId} 已部署并完成预热/联验` });
          navigate(withQuery('/production/lines', { line: lineId }));
        }}
      />
    </div>
  );
}

function FeasiblePointsControl({
  state,
  lineId,
  writable,
}: {
  state: ReturnType<typeof usePageState>['state'];
  lineId: string;
  writable: boolean;
}) {
  const prodExt = (state.ext?.production || {}) as {
    lineFeasiblePoints?: Record<string, Array<{ in: number; out: number }>>;
  };
  const custom = prodExt.lineFeasiblePoints?.[lineId] || null;
  const [draftText, setDraftText] = useState(
    custom ? custom.map((p) => `${p.in},${p.out}`).join('; ') : '',
  );
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const savePoints = () => {
    const raw = draftText.trim();
    if (!raw) {
      productionActions.setLineFeasiblePoints(lineId, null);
      setMsg({ tone: 'ok', text: '已恢复默认线性可行点（按单元数倍增）' });
      return;
    }
    const pts: Array<{ in: number; out: number }> = [];
    for (const part of raw.split(/[;；\n]+/)) {
      const t = part.trim();
      if (!t) continue;
      const [iStr, oStr] = t.split(/[,，/]/).map((s) => s.trim());
      const i = Number(iStr);
      const o = Number(oStr);
      if (!Number.isFinite(i) || !Number.isFinite(o) || i < 0 || o < 0 || i + o <= 0) {
        setMsg({ tone: 'err', text: `无法解析可行点「${t}」，格式如 50000,6000; 30000,10000` });
        return;
      }
      pts.push({ in: i, out: o });
    }
    productionActions.setLineFeasiblePoints(lineId, pts);
    setMsg({ tone: 'ok', text: `已保存 ${pts.length} 个联合可行点（禁止跨点拼峰）` });
  };

  return (
    <div className="v4-detail-panel" data-testid="p11-feasible-points">
      <div className="v4-small" style={{ marginBottom: 6 }}>
        <strong>联合可行点（04 规则 · 防拼峰）</strong>：
        {custom && custom.length > 0
          ? custom.map((p) => `(${p.in.toLocaleString('en-US')}, ${p.out.toLocaleString('en-US')})`).join(' / ')
          : '默认按单节点标准产能线性倍增'}
      </div>
      {writable ? (
        <div className="v4-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input
            className="v4-input"
            style={{ flex: '1 1 240px', maxWidth: 420 }}
            placeholder="输入,输出; 输入,输出（如 50000,6000; 30000,10000）"
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            data-testid="p11-feasible-input"
          />
          <Btn size="sm" variant="primary" data-testid="p11-feasible-save" onClick={savePoints}>
            保存可行点
          </Btn>
          <Btn
            size="sm"
            variant="ghost"
            data-testid="p11-feasible-reset"
            onClick={() => {
              productionActions.setLineFeasiblePoints(lineId, null);
              setDraftText('');
              setMsg({ tone: 'ok', text: '已恢复默认线性可行点' });
            }}
          >
            恢复默认
          </Btn>
        </div>
      ) : null}
      {msg ? (
        <div className={msg.tone === 'ok' ? 'v4-ok-box' : 'v4-notice v4-notice-err'} style={{ padding: '4px 10px', marginTop: 6 }}>
          {msg.text}
        </div>
      ) : null}
    </div>
  );
}

/* ---------------- 行动预览与执行 Modal ---------------- */

function LineActionModal({
  state,
  modal,
  writable,
  onClose,
  onChange,
  onDone,
  onError,
}: {
  state: ReturnType<typeof usePageState>['state'];
  modal: { kind: ActionKind; lineId: string; nodeId?: string; units?: number; role?: '混合' | 'P' | 'D'; reason?: string } | null;
  writable: boolean;
  onClose: () => void;
  onChange: (m: { kind: ActionKind; lineId: string; nodeId?: string; units?: number; role?: '混合' | 'P' | 'D'; reason?: string }) => void;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  if (!modal) return null;
  const lineView = productionSelectors.lineView(state, modal.lineId);
  const meta = ACTION_META[modal.kind];
  const candidates = useMemo(() => productionSelectors.candidateNodes(state, modal.lineId), [state, modal.lineId]);
  const params = { nodeId: modal.nodeId || undefined, units: modal.units || 1, role: modal.role, reason: modal.reason };
  const preview: LineActionPreview = productionSelectors.actionPreview(state, modal.lineId, modal.kind, params);
  const lines = lineView?.line.nodeIds || [];
  const execute = () => {
    try {
      let msg = '操作成功';
      if (modal.kind === 'expand') {
        const l = productionActions.expandLine(modal.lineId, { nodeId: modal.nodeId || undefined, units: modal.units || 1, role: modal.role });
        msg = `${l.code} 已扩容占用节点并进入预热（有效产能暂不变，等待联验）`;
      } else if (modal.kind === 'shrink') {
        const l = productionActions.shrinkLine(modal.lineId, { units: modal.units || 1, reason: modal.reason });
        msg = `${l.code} 已缩容释放节点（保障预览通过）`;
      } else if (modal.kind === 'pause') {
        const l = productionActions.pauseLine(modal.lineId, modal.reason);
        msg = `${l.code} 已暂停：保留占用、有效产能 0、继续计租`;
      } else if (modal.kind === 'resume') {
        const l = productionActions.resumeLine(modal.lineId, modal.reason);
        msg = `${l.code} 复核通过，进入重新预热（有效产能 0，等待联验）`;
      } else if (modal.kind === 'release') {
        const l = productionActions.releaseLine(modal.lineId, modal.reason);
        msg = `${l.code} 已停产释放：节点释放、配置保留，改计闲置`;
      } else if (modal.kind === 'archive') {
        const l = productionActions.archiveLine(modal.lineId, modal.reason);
        msg = `${l.code} 已归档（只读保留历史）`;
      } else if (modal.kind === 'reject') {
        const l = productionActions.rejectLinePending(modal.lineId, modal.reason);
        msg = `${l.code} 预热失败：已只回收本次新增占用并保留诊断`;
      }
      onDone(msg);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };
  const showNodePick = modal.kind === 'expand';
  const showShrinkNodes = modal.kind === 'shrink';
  return (
    <Modal
      open
      title={`${meta.title} · ${lineView?.line.code || modal.lineId}`}
      width={720}
      onClose={onClose}
      testId={`p11-action-${modal.kind}`}
      footer={
        <div className="v4-row">
          <Btn onClick={onClose}>取消</Btn>
          <Btn variant={meta.danger ? 'danger' : 'primary'} disabled={!writable || !preview.ok} data-testid="p11-action-confirm" onClick={execute}>
            {meta.confirm}
          </Btn>
        </div>
      }
    >
      <div className="v4-subtle-box" style={{ marginBottom: 10 }}>{meta.desc}</div>
      <div className="v4-form-grid">
        {showNodePick ? (
          <>
            <Field label="扩容节点" hint={candidates.length === 0 ? '无可用空闲节点' : '默认自动推荐；可手动指定整机空闲节点'}>
              <select className="v4-select" value={modal.nodeId || ''} onChange={(e) => onChange({ ...modal, nodeId: e.target.value })} data-testid="p11-action-node">
                <option value="">自动选机（推荐）</option>
                {candidates.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.code} · {n.nodeModel} · {n.cards} 卡 · ¥{n.hourlyPrice}/时
                  </option>
                ))}
              </select>
            </Field>
            <Field label="扩容量（节点/实例数）">
              <input className="v4-input" type="number" min={1} value={modal.units || 1} onChange={(e) => onChange({ ...modal, units: Math.max(1, Number(e.target.value) || 1) })} data-testid="p11-action-units" />
            </Field>
            <Field label="角色">
              <select className="v4-select" value={modal.role || '混合'} onChange={(e) => onChange({ ...modal, role: e.target.value as '混合' | 'P' | 'D' })}>
                <option value="混合">混合</option>
                <option value="P">P（预填充）</option>
                <option value="D">D（解码）</option>
              </select>
            </Field>
          </>
        ) : null}
        {showShrinkNodes ? (
          <>
            <Field label="缩容量（节点/实例数）">
              <input className="v4-input" type="number" min={1} max={lineView?.line.scale || 1} value={modal.units || 1} onChange={(e) => onChange({ ...modal, units: Math.max(1, Number(e.target.value) || 1) })} data-testid="p11-action-units" />
            </Field>
            <Field label="待释放节点（默认末尾 N 台；不强制中断）" hint={`当前节点：${lines.join('、') || '—'}`}>
              <div className="v4-chip-row">
                {lines.map((nid) => (
                  <span key={nid} className="v4-chip">{nid}</span>
                ))}
              </div>
            </Field>
          </>
        ) : null}
        <Field label={modal.kind === 'reject' ? '失败原因' : '原因 / 备注'} className={showNodePick || showShrinkNodes ? 'span-2' : undefined}>
          <input className="v4-input" value={modal.reason || ''} onChange={(e) => onChange({ ...modal, reason: e.target.value })} placeholder={modal.kind === 'reject' ? '如：D 侧传输瓶颈，联验不通过' : '操作原因（写入审计）'} data-testid="p11-action-reason" />
        </Field>
      </div>

      <div className="v4-detail-panel" data-testid="p11-action-preview">
        <div className="v4-detail-title" style={{ fontSize: 13.5, marginBottom: 6 }}>操作前预览</div>
        <KVGrid cols={4}>
          <KV label="节点 / 卡数">
            {preview.nodes.length > 0 ? preview.nodes.map((n) => n.code).join('、') : '—'}
            <div className="v4-muted v4-small">{preview.nodes.length} 台 · {preview.cards} 卡</div>
          </KV>
          <KV label="估计卡时租金 / 小时">
            {formatMoney(preview.hourlyRentDelta)}（后 {formatMoney(preview.hourlyRentAfter)}）
            <div className="v4-muted v4-small">{preview.cards} 卡时/小时</div>
          </KV>
          <KV label="有效产能变化">
            <VecInline v={preview.effectiveBefore} /> → <VecInline v={preview.effectiveAfter} />
            <div className="v4-small">标准 <VecInline v={preview.standardBefore} /> → <VecInline v={preview.standardAfter} /></div>
          </KV>
          <KV label="产能变化量（输入 / 输出）">
            <VecInline v={preview.capacityDelta} />
          </KV>
        </KVGrid>
        {preview.notes.length > 0 ? (
          <div className="v4-subtle-box" style={{ marginTop: 6 }}>
            {preview.notes.map((n, i) => (
              <div key={i}>· {n}</div>
            ))}
          </div>
        ) : null}
        {preview.errors.length > 0 ? <ErrorList errors={preview.errors} /> : null}
        {preview.insufficientReasons.length > 0 ? (
          <div className="v4-warn-box" style={{ marginTop: 6 }}>
            <strong>不足原因：</strong>
            {preview.insufficientReasons.map((r, i) => (
              <div key={i}>· {r}</div>
            ))}
          </div>
        ) : null}
        <div className={`${preview.guaranteeImpact.blocked ? 'v4-warn-box' : 'v4-subtle-box'}`} style={{ marginTop: 6 }} data-testid="p11-guarantee-impact">
          <strong>保障影响（逐窗复算）：</strong>
          {preview.guaranteeImpact.blocked ? `已阻止 — ${preview.guaranteeImpact.note}` : preview.guaranteeImpact.note}
          {preview.guaranteeImpact.window ? (
            <span>
              {' '}窗口 {preview.guaranteeImpact.window}：缺口 <VecInline v={preview.guaranteeImpact.beforeGap} /> → <VecInline v={preview.guaranteeImpact.afterGap} />；受影响客户 {preview.guaranteeImpact.affectedCustomers.join('、') || '—'}
            </span>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

/* ---------------- 建线向导（5 步） ---------------- */

function LineWizard({
  open,
  state,
  initialProductLine,
  onClose,
  onCreated,
}: {
  open: boolean;
  state: ReturnType<typeof usePageState>['state'];
  initialProductLine?: string;
  onClose: () => void;
  onCreated: (lineId: string) => void;
}) {
  const [step, setStep] = useState(0);
  const [clusterId, setClusterId] = useState('');
  const [recipeVersionId, setRecipeVersionId] = useState('');
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [role, setRole] = useState<'混合' | 'P' | 'D'>('混合');
  const [target, setTarget] = useState(1);
  const [manual, setManual] = useState(false);
  const [nodeIds, setNodeIds] = useState<string[]>([]);
  const [autoAccept, setAutoAccept] = useState(true);
  const [name, setName] = useState('');
  const [localError, setLocalError] = useState('');
  const [created, setCreated] = useState('');

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setManual(false);
    setNodeIds([]);
    setAutoAccept(true);
    setName('');
    setLocalError('');
    setCreated('');
    const firstCluster = state.clusters.find((c) => c.status === '运行中') || state.clusters[0];
    setClusterId(firstCluster?.id || '');
    const rec = firstCluster ? state.recipes.find((r) => r.nodeModel === firstCluster.nodeModel && r.status === '已发布') : undefined;
    setRecipeVersionId(rec?.id || state.recipes[0]?.id || '');
    const grp = firstCluster ? state.groups.find((g) => g.clusterId === firstCluster.id) : undefined;
    setGroupIds(grp ? [grp.id] : []);
    setRole('混合');
    setTarget(1);
    void initialProductLine;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const cluster = state.clusters.find((c) => c.id === clusterId) || null;
  const clusterGroups = state.groups.filter((g) => g.clusterId === clusterId);
  const clusterRecipes = state.recipes.filter((r) => r.nodeModel === cluster?.nodeModel);
  const freeCandidates = useMemo(
    () => (cluster ? state.nodes.filter((n) => n.clusterId === cluster.id && n.nodeModel === cluster.nodeModel && n.usage === '空闲' && n.health === '健康' && n.takeoverStatus === '已接管' && !!n.groupId && groupIds.includes(n.groupId) && !state.occupancies.some((o) => o.nodeId === n.id && (!o.endedAt || new Date(o.endedAt).getTime() > new Date(state.clock).getTime()))) : []),
    [state, cluster, groupIds],
  );
  const preview = useMemo(
    () =>
      productionSelectors.linePreview(state, {
        clusterId,
        recipeVersionId,
        groupIds,
        target,
        role,
        nodeIds: manual ? nodeIds : undefined,
      }),
    [state, clusterId, recipeVersionId, groupIds, target, role, manual, nodeIds],
  );
  if (!open) return null;

  const steps = ['集群与配方', '组与角色', '目标实例数与选机', '影响预览', '部署'];
  const canNext = (() => {
    if (step === 0) return !!clusterId && !!recipeVersionId && preview.errors.filter((e) => !e.includes('不足')).length === 0;
    if (step === 1) return groupIds.length > 0 && !preview.errors.some((e) => e.includes('资源组'));
    if (step === 2) return target >= 1 && (manual ? nodeIds.length === target : true) && preview.errors.length === 0 && preview.insufficientReasons.length === 0;
    return true;
  })();
  const deploy = () => {
    try {
      const line = productionActions.createProductionLine({
        name: name.trim() || undefined,
        clusterId,
        recipeVersionId,
        groupIds,
        target,
        role,
        nodeIds: manual ? nodeIds : undefined,
        autoAccept,
      });
      setCreated(line.id);
      onCreated(line.id);
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Modal
      open
      title="新建生产线向导"
      width={820}
      onClose={onClose}
      testId="p11-wizard"
      footer={
        <div className="v4-row" style={{ width: '100%', justifyContent: 'space-between' }}>
          <div className="v4-muted v4-small">
            步骤 {step + 1}/5 · {steps[step]}
            {initialProductLine ? ` · 目标产品线 ${initialProductLine}（创建后需在 P10 接入并准入）` : ''}
          </div>
          <div className="v4-row">
            {step > 0 ? <Btn onClick={() => setStep(step - 1)}>上一步</Btn> : null}
            <Btn onClick={onClose}>取消</Btn>
            {step < 4 ? (
              <Btn variant="primary" disabled={!canNext} data-testid="p11-wizard-next" onClick={() => setStep(step + 1)}>
                下一步
              </Btn>
            ) : (
              <Btn variant="primary" data-testid="p11-wizard-deploy" disabled={!preview.ok || !!created} onClick={deploy}>
                部署{autoAccept ? '（自动预热与联验）' : ''}
              </Btn>
            )}
          </div>
        </div>
      }
    >
      <div className="v4-step-list">
        {steps.map((s, i) => (
          <div key={s} className={`v4-step ${i === step ? 'is-current' : i < step ? 'is-done' : ''}`}>
            <b>步骤 {i + 1}</b>
            {s}
          </div>
        ))}
      </div>
      {localError ? <div className="v4-notice v4-notice-err">{localError}</div> : null}
      {state.clusters.length === 0 || state.recipes.length === 0 ? (
        <div className="v4-warn-box">
          当前场景缺少集群或配方（fresh 请先完成 P02–P09 投建步骤：接管节点→建集群→划组→模型/镜像/配方→QA 标准基线发布）。下方下拉为空时无法部署。
        </div>
      ) : null}

      {step === 0 ? (
        <div className="v4-form-grid" data-testid="p11-wizard-step0">
          <Field label="计算集群" hint="仅同机型集群可建线；整机独占">
            <select className="v4-select" value={clusterId} onChange={(e) => {
              const cid = e.target.value;
              setClusterId(cid);
              const c = state.clusters.find((x) => x.id === cid);
              const rec = state.recipes.find((r) => r.nodeModel === c?.nodeModel);
              setRecipeVersionId(rec?.id || '');
              const g = state.groups.find((x) => x.clusterId === cid);
              setGroupIds(g ? [g.id] : []);
              setNodeIds([]);
            }} data-testid="p11-wizard-cluster">
              <option value="">请选择集群</option>
              {state.clusters.map((c) => (
                <option key={c.id} value={c.id}>{c.code} · {c.name}（{c.nodeModel}，{c.nodeIds.length} 台）</option>
              ))}
            </select>
          </Field>
          <Field label="生产配方" hint="需已发布且匹配集群机型">
            <select className="v4-select" value={recipeVersionId} onChange={(e) => setRecipeVersionId(e.target.value)} data-testid="p11-wizard-recipe">
              <option value="">请选择配方</option>
              {clusterRecipes.map((r) => (
                <option key={r.id} value={r.id}>{r.code} · {r.name}（{r.version}，{r.status}，{r.instanceSpec.topology}）</option>
              ))}
            </select>
          </Field>
          <div className="span-2 v4-subtle-box">
            {recipeVersionId ? (
              (() => {
                const r = state.recipes.find((x) => x.id === recipeVersionId);
                if (!r) return '配方不存在';
                const img = state.images.find((i) => i.id === r.imageId);
                const w = state.weights.find((x) => x.id === r.weightId);
                return (
                  <>
                    配方 {r.code} {r.version}：模型版本 {r.modelVersionId} · 权重 {w?.code || r.weightId}（{w?.precision || '—'}）· 镜像 {img ? `${img.framework} ${img.frameworkVersion} / ${img.runtime}（${img.status}）` : r.imageId} · 实例规格 {r.instanceSpec.role} × {r.instanceSpec.nodesPerInstance} 节点 × {r.instanceSpec.cardsPerNode} 卡/节点 · 最大上下文 {formatInt(r.inference.maxContext)}
                    <div style={{ marginTop: 4 }}>
                      单节点标准产能：<VecInline v={preview.unitCapacity} /> Token/s · 基线依据：{preview.baselineText}
                    </div>
                    {r.instanceSpec.topology === '分离' ? <div>分离部署：P / D 可分别部署与扩缩，并按同一负载比例重新联测联合上限。</div> : <div>混合部署：整机独占，单实例占 1 台节点（{r.instanceSpec.cardsPerNode} 卡）。</div>}
                  </>
                );
              })()
            ) : (
              '请选择配方'
            )}
          </div>
          <ErrorList errors={preview.errors} />
        </div>
      ) : null}

      {step === 1 ? (
        <div className="v4-form-grid" data-testid="p11-wizard-step1">
          <div className="span-2">
            <Field label="资源组（整机划组；同组节点整机独占）" hint="仅可选所选集群下的资源组；节点最多一组">
              <div className="v4-chip-row">
                {clusterGroups.length === 0 ? <span className="v4-muted">该集群暂无资源组（请先到 P05 划组）</span> : null}
                {clusterGroups.map((g) => (
                  <label key={g.id} className="v4-check">
                    <input
                      type="checkbox"
                      checked={groupIds.includes(g.id)}
                      onChange={(e) => {
                        setGroupIds(e.target.checked ? [...groupIds, g.id] : groupIds.filter((x) => x !== g.id));
                        setNodeIds([]);
                      }}
                      data-testid={`p11-wizard-group-${g.id}`}
                    />
                    {g.code} · {g.name}（节点 {g.nodeIds.join('、')}；角色 {g.allowedRoles.join('/')}）
                  </label>
                ))}
              </div>
            </Field>
          </div>
          <Field label="实例角色" hint="混合 / P（预填充） / D（解码）">
            <select className="v4-select" value={role} onChange={(e) => setRole(e.target.value as '混合' | 'P' | 'D')} data-testid="p11-wizard-role">
              <option value="混合">混合</option>
              <option value="P">P（预填充）</option>
              <option value="D">D（解码）</option>
            </select>
          </Field>
          <div className="v4-subtle-box" style={{ alignSelf: 'end' }}>
            资源组隔离与调度条件：同机型整机独占，每节点最多一组；未分组节点不可调度。
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="v4-stack" data-testid="p11-wizard-step2">
          <div className="v4-form-grid">
            <Field label="目标实例数（节点数，整机独占）">
              <input className="v4-input" type="number" min={1} value={target} onChange={(e) => { setTarget(Math.max(1, Number(e.target.value) || 1)); setNodeIds([]); }} data-testid="p11-wizard-target" />
            </Field>
            <Field label="选机方式">
              <label className="v4-check">
                <input type="checkbox" checked={manual} onChange={(e) => { setManual(e.target.checked); setNodeIds([]); }} data-testid="p11-wizard-manual" />
                手动指定节点（不勾选则由系统自动推荐）
              </label>
            </Field>
          </div>
          {manual ? (
            <div className="v4-subtle-box">
              <div className="v4-chip-row">
                {freeCandidates.length === 0 ? <span className="v4-muted">当前允许资源组内无空闲健康整机</span> : null}
                {freeCandidates.map((n) => (
                  <label key={n.id} className="v4-check">
                    <input
                      type="checkbox"
                      checked={nodeIds.includes(n.id)}
                      onChange={(e) => {
                        if (e.target.checked) setNodeIds([...nodeIds, n.id]);
                        else setNodeIds(nodeIds.filter((x) => x !== n.id));
                      }}
                    />
                    {n.code}（{n.cards} 卡 · ¥{n.hourlyPrice}/时）
                  </label>
                ))}
              </div>
            </div>
          ) : null}
          <KVGrid cols={4}>
            <KV label="选中节点（{preview.selectedNodes.length}/{target}）">
              {preview.selectedNodes.map((n) => `${n.code}(${n.nodeModel},${n.cards}卡,¥${n.hourlyPrice}/时)`).join('、') || '—'}
            </KV>
            <KV label="卡数 / 估计卡时租金">
              {preview.cards} 卡 · {preview.cards} 卡时/小时
              <div className="v4-muted v4-small">小时租金 {formatMoney(preview.hourlyRent)}</div>
            </KV>
            <KV label="预计标准产能（联验后）">
              <VecInline v={preview.standardCapacity} /> Token/s
            </KV>
            <KV label="产能变化 / 不足原因">
              {preview.standardCapacity.in > 0 ? '联验通过后生效' : '—'}
              {preview.insufficientReasons.length > 0 ? <div className="v4-err-text v4-small">{preview.insufficientReasons[0]}</div> : null}
            </KV>
          </KVGrid>
          <ErrorList errors={[...preview.errors, ...preview.insufficientReasons]} />
        </div>
      ) : null}

      {step === 3 ? (
        <div className="v4-stack" data-testid="p11-wizard-step3">
          <div className="v4-form-grid">
            <Field label="生产线名称（可选）">
              <input className="v4-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="留空自动命名" />
            </Field>
            <Field label="部署完成后的处理">
              <label className="v4-check">
                <input type="checkbox" checked={autoAccept} onChange={(e) => setAutoAccept(e.target.checked)} data-testid="p11-wizard-autoaccept" />
                部署完成后自动预热并联验通过（否则停留在预热中，需在详情点击「预热/联验通过」）
              </label>
            </Field>
          </div>
          <div className="v4-detail-panel">
            <div className="v4-detail-title" style={{ fontSize: 13.5, marginBottom: 6 }}>影响预览</div>
            <KVGrid cols={4}>
              <KV label="集群 / 资源组">{cluster?.code || '—'} / {groupIds.join('、') || '—'}</KV>
              <KV label="配方 / 角色">{recipeVersionId} · {role}</KV>
              <KV label="占用节点 / 卡数">{preview.selectedNodes.map((n) => n.code).join('、') || '—'} · {preview.cards} 卡</KV>
              <KV label="估计卡时租金 / 标准产能">{formatMoney(preview.hourlyRent)}/时 · <VecInline v={preview.standardCapacity} /></KV>
            </KVGrid>
            <div className="v4-subtle-box" style={{ marginTop: 6 }}>
              {preview.capacityNote}；{autoAccept ? '将自动完成部署→预热→联验，节点占用并计入标准/有效产能（需在 P10 关联产品线后才贡献产品线产能）。' : '仅占用节点进入预热（有效产能仍为 0），等待操作员联验通过。'}
              {initialProductLine ? ` 目标产品线 ${initialProductLine}：创建后请到 P10 接入并通过准入。` : ''}
            </div>
          </div>
        </div>
      ) : null}

      {step === 4 ? (
        <div className="v4-stack" data-testid="p11-wizard-step4">
          <div className="v4-detail-panel">
            <div className="v4-detail-title" style={{ fontSize: 13.5, marginBottom: 6 }}>确认部署</div>
            <KVGrid cols={3}>
              <KV label="集群 / 资源组 / 配方">{cluster?.code} / {groupIds.join('、')} / {recipeVersionId}</KV>
              <KV label="节点 / 卡 / 租金">{preview.selectedNodes.map((n) => n.code).join('、')} · {preview.cards} 卡 · {formatMoney(preview.hourlyRent)}/时</KV>
              <KV label="标准产能 / 成本联动">联验后 <VecInline v={preview.standardCapacity} />；节点小时租金 {formatMoney(preview.hourlyRent)} 计入生产/闲置分类</KV>
              <KV label="部署方式">{autoAccept ? '部署 → 预热 → 自动联验通过' : '部署 → 预热（等待联验）'}</KV>
              <KV label="产品线关联">创建后未关联产品线（不贡献产品线有效产能），请到 P10 接入准入</KV>
              <KV label="失败处理">失败只回收本次新增占用并保留诊断步骤；回执不明转待核对</KV>
            </KVGrid>
            {created ? <div className="v4-ok-box" style={{ marginTop: 8 }}>部署成功：{created}</div> : null}
          </div>
          <ErrorList errors={[...preview.errors, ...preview.insufficientReasons]} />
        </div>
      ) : null}
    </Modal>
  );
}