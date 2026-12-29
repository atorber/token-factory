import { useEffect, useMemo, useState } from 'react';
import { PageHeader, Panel, Btn, Badge, StatusBadge, Field, EmptyState, Modal } from '../../components/ui';
import { schedulingActions, schedulingSelectors } from '../../mock/scheduling';
import type { PolicyStrategy, PolicyTarget } from '../../mock/types';
import { navigate, withQuery } from '../../router';
import { fmtClock, fmtMonthDayTime, formatInt, formatPercent, strategyLabel } from '../../format';
import {
  canWrite,
  ErrorList,
  KV,
  KVGrid,
  NoticeBanner,
  RiskBadge,
  useActionNotice,
  usePageState,
  useQuery,
  VecInline,
} from '../production/shared';
import '../production/prod.css';

interface EditorState {
  productLineId: string;
  strategy: PolicyStrategy;
  rows: Record<string, { selected: boolean; weight: string }>;
  note: string;
}

export default function P16Page() {
  const { state, role } = usePageState();
  const query = useQuery();
  const writable = canWrite(role);
  const { notice, setNotice, clear, run } = useActionNotice();
  const [editor, setEditor] = useState<EditorState | null>(null);
  const qPL = query.get('productLine') || '';

  const list = useMemo(() => schedulingSelectors.policyList(state), [state]);
  const candidatesOf = (plId: string) => schedulingSelectors.policyCandidates(state, plId);

  const openEditor = (plId: string) => {
    const active = schedulingSelectors.activePolicyOf(state, plId);
    const cands = candidatesOf(plId);
    const rows: Record<string, { selected: boolean; weight: string }> = {};
    cands.forEach((c) => {
      const t = active?.targets.find((x) => x.lineId === c.lineId);
      rows[c.lineId] = { selected: t ? true : false, weight: String(t?.weight ?? 1) };
    });
    const strategy: PolicyStrategy = active?.strategy || 'round_robin';
    if (!active && cands.length > 0) rows[cands[0].lineId] = { selected: true, weight: '1' };
    setEditor({ productLineId: plId, strategy, rows, note: active?.note || '' });
  };

  useEffect(() => {
    if (qPL && writable && state.productLines.some((p) => p.id === qPL || p.code === qPL)) {
      const pl = state.productLines.find((p) => p.id === qPL || p.code === qPL);
      if (pl) openEditor(pl.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qPL]);

  const editorCandidates = editor ? candidatesOf(editor.productLineId) : [];
  const editorPreview = useMemo(() => {
    if (!editor) return null;
    const targets: PolicyTarget[] = Object.entries(editor.rows)
      .filter(([, r]) => r.selected)
      .map(([lineId, r]) => ({ lineId, weight: Number(r.weight) || 0 }));
    return schedulingSelectors.policyPreview(state, { productLineId: editor.productLineId, strategy: editor.strategy, targets });
  }, [state, editor]);

  const publish = () => {
    if (!editor || !editorPreview?.ok) return;
    const targets: PolicyTarget[] = Object.entries(editor.rows)
      .filter(([, r]) => r.selected)
      .map(([lineId, r]) => ({ lineId, weight: Number(r.weight) || 1 }));
    const r = run(
      () =>
        schedulingActions.publishPolicy({
          productLineId: editor.productLineId,
          strategy: editor.strategy,
          targets,
          note: editor.note.trim() || undefined,
          reason: '配置并校验通过后发布',
        }),
      (p) => `已发布 ${strategyLabel(p.strategy)} v${p.version}（${p.targets.map((t) => `${t.lineId}${p.strategy === 'weighted' ? `×${t.weight ?? 1}` : ''}`).join('、')}）`,
    );
    if (r) setEditor(null);
  };

  const restore = (policyId: string) => {
    const r = run(
      () => schedulingActions.restorePolicyVersion(policyId),
      (p) => `已恢复历史配置并重验通过，发布为新版本 v${p.version}`,
    );
    if (r) setEditor(null);
  };

  return (
    <div className="v4-page" data-testid="page-P16">
      <PageHeader
        title="调度策略"
        subtitle="P16 · 生产调度"
        description="按产品线配置轮询、加权轮询或指定生产线；发布前预览目标与不可选原因、加权预期比例，校验至少一个可接流健康目标；保留生效版本与历史配置，恢复历史需重验。"
        actions={
          <div className="v4-row">
            <Btn onClick={() => navigate('/scheduling/gateway')}>推理网关（P15）</Btn>
            <Btn onClick={() => navigate('/scheduling/requests')}>请求记录（P17）</Btn>
          </div>
        }
      />
      <NoticeBanner notice={notice} onClose={clear} />

      <div className="v4-subtle-box" style={{ marginBottom: 12 }} data-testid="p16-rules">
        <strong>调度约束：</strong>策略只在本产品线关联的合格生产线内选择，<strong>不跨产品线</strong>；不按成本、客户、负载、语义或实时产能动态选线。
        健康检查异常自动摘除，复检通过后重新加入；<strong>指定生产线失效明确失败，不静默换线或换模型</strong>；发布与恢复历史配置前均按当前状态重新校验（至少一个可接流健康目标），生效版本保留、旧版本转历史。
      </div>

      {list.length === 0 ? (
        <Panel title="暂无产品线">
          <EmptyState
            title="没有可配置调度策略的产品线"
            description="请先在 P10 创建产品线并接入健康生产线，再到本页发布调度策略并启用产品线。"
            action={<Btn variant="primary" onClick={() => navigate('/production/products')}>前往产品线（P10）</Btn>}
          />
        </Panel>
      ) : (
        <div className="v4-stack">
          {list.map(({ productLine: pl, active, preview, history, candidates }) => (
            <Panel
              key={pl.id}
              title={
                <span>
                  {pl.code} · {pl.name}{' '}
                  <StatusBadge status={pl.status} />
                  {qPL === pl.id || qPL === pl.code ? <Badge tone="blue">当前定位</Badge> : null}
                </span>
              }
              description={active ? `生效策略：${strategyLabel(active.strategy)} v${active.version} · 修改 ${fmtMonthDayTime(active.updatedAt)}（${active.updatedBy}）` : '尚未发布生效策略；建议发布前先接入健康生产线。'}
              actions={
                writable ? (
                  <Btn variant="primary" size="sm" data-testid={`p16-edit-${pl.id}`} onClick={() => openEditor(pl.id)}>
                    {active ? '配置新版本策略' : '配置并发布策略'}
                  </Btn>
                ) : (
                  <Badge tone="gray">查看者只读</Badge>
                )
              }
              padded={false}
            >
              <div style={{ padding: '0 14px 14px' }}>
                <div className="v4-form-grid cols-3">
                  <div className="v4-subtle-box" data-testid={`p16-active-${pl.id}`}>
                    <strong>生效策略</strong>
                    {active ? (
                      <>
                        <div>
                          策略：{strategyLabel(active.strategy)} · 版本 v{active.version} · 状态 {active.status}
                        </div>
                        <div>
                          目标与权重：
                          {active.targets.map((t) => {
                            const ps = preview?.targets.find((x) => x.lineId === t.lineId);
                            return (
                              <span key={t.lineId} style={{ marginRight: 10 }}>
                                <Badge tone={ps?.available ? 'green' : 'red'} dot>{ps?.code || t.lineId}</Badge>
                                {active.strategy === 'weighted' ? ` ×${t.weight ?? 1}` : ''}
                                {ps && !ps.available ? `（${ps.reason || '不可用'}）` : ''}
                              </span>
                            );
                          })}
                        </div>
                        <div className="v4-muted v4-small">备注：{active.note || '—'}</div>
                        {preview && preview.availableRatios.length > 0 && active.strategy === 'weighted' ? (
                          <div className="v4-muted v4-small">
                            当前可用目标加权比例：{preview.availableRatios.map((r) => `${r.code || r.lineId} ${formatPercent(r.ratio)}`).join('、')}
                          </div>
                        ) : null}
                        {preview && !preview.ok ? (
                          <div className="v4-err-text v4-small" data-testid={`p16-active-invalid-${pl.id}`}>
                            当前状态校验：{preview.errors.join('；')}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <div className="v4-warn-box" style={{ marginTop: 6 }}>
                        未配置生效策略。产品线启用前必须先发布有效策略（至少一个可接流健康目标）。
                      </div>
                    )}
                  </div>
                  <div className="v4-subtle-box">
                    <strong>备选生产线（本产品线已关联）</strong>
                    {candidates.length === 0 ? (
                      <div className="v4-muted">暂无可选生产线：请先在 P10 接入健康生产线并通过准入。</div>
                    ) : (
                      candidates.map((c) => (
                        <div key={c.lineId} className="v4-small" style={{ marginTop: 4 }}>
                          <Badge tone={c.available ? 'green' : 'red'} dot>{c.code}</Badge> {c.name}
                          <span className="v4-muted"> · {c.nodeModel} · {c.status}/{c.health} · 有效 <VecInline v={c.effective} /></span>
                          {!c.available ? <div className="v4-err-text">不可选原因：{c.reason || '不可用'}</div> : null}
                        </div>
                      ))
                    )}
                  </div>
                  <div className="v4-subtle-box">
                    <strong>策略预览（生效版本）</strong>
                    {preview ? (
                      <>
                        <div>校验：{preview.ok ? <Badge tone="green">通过</Badge> : <Badge tone="red">不通过（{preview.errors[0]}）</Badge>}</div>
                        <div className="v4-small">可接流目标：{preview.eligible.length > 0 ? preview.eligible.map((id) => state.productionLines.find((l) => l.id === id)?.code || id).join('、') : '无'}</div>
                        {preview.expectedRatios.length > 0 ? (
                          <div className="v4-small">加权预期比例：{preview.expectedRatios.map((r) => `${r.code || r.lineId} ${formatPercent(r.ratio)}`).join('、')}</div>
                        ) : null}
                        {preview.unavailableReasons.length > 0 ? (
                          <div className="v4-small v4-err-text">
                            不可选：{preview.unavailableReasons.map((u) => `${u.code || u.lineId}（${u.reason}）`).join('；')}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <span className="v4-muted">未配置策略</span>
                    )}
                  </div>
                </div>

                <div style={{ marginTop: 10 }}>
                  <h3 className="v4-h3">版本历史（保留生效版本；恢复历史配置需重验）</h3>
                  {history.length === 0 ? (
                    <div className="v4-subtle-box">暂无历史策略版本。</div>
                  ) : (
                    <div className="v4-table-wrap">
                      <table className="v4-table" data-testid={`p16-history-${pl.id}`}>
                        <thead>
                          <tr>
                            <th className="th-left">版本</th>
                            <th>状态</th>
                            <th className="th-left">策略 / 目标 / 权重</th>
                            <th className="th-left">修改时间 / 人</th>
                            <th className="th-left">备注 / 来源</th>
                            <th>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {history.map((h) => (
                            <tr key={h.policy.id} className={h.isActive ? 'is-selected' : ''}>
                              <td className="td-left"><strong>v{h.policy.version}</strong></td>
                              <td>
                                <Badge tone={h.isActive ? 'green' : 'gray'} dot>{h.isActive ? '生效' : '历史'}</Badge>
                              </td>
                              <td className="td-left">
                                {strategyLabel(h.policy.strategy)} · {h.policy.targets.map((t) => `${t.lineId}${h.policy.strategy === 'weighted' ? `×${t.weight ?? 1}` : ''}`).join('、') || '无目标'}
                              </td>
                              <td className="td-left">{fmtClock(h.policy.updatedAt)} · {h.policy.updatedBy}</td>
                              <td className="td-left wrap">
                                {h.policy.note || '—'}
                                {h.restoredFrom != null ? <div className="v4-small v4-muted">恢复自 v{h.restoredFrom}</div> : null}
                              </td>
                              <td>
                                {writable && h.restorable ? (
                                  <Btn size="sm" data-testid={`p16-restore-${h.policy.id}`} onClick={() => restore(h.policy.id)}>
                                    恢复（重验后发布）
                                  </Btn>
                                ) : (
                                  <span className="v4-muted v4-small">{h.isActive ? '当前生效' : '—'}</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </Panel>
          ))}
        </div>
      )}

      <Modal
        open={!!editor}
        title={editor ? `配置调度策略 · ${state.productLines.find((p) => p.id === editor.productLineId)?.code || editor.productLineId}` : '配置调度策略'}
        width={820}
        onClose={() => setEditor(null)}
        testId="p16-editor"
        footer={
          <div className="v4-row" style={{ width: '100%', justifyContent: 'space-between' }}>
            <span className="v4-muted v4-small">
              发布前校验：{editorPreview?.ok ? '通过' : '未通过（至少一个可接流健康目标；不跨产品线；权重合法）'}
            </span>
            <div className="v4-row">
              <Btn onClick={() => setEditor(null)}>取消</Btn>
              <Btn variant="primary" data-testid="p16-publish" disabled={!writable || !editorPreview?.ok} onClick={publish}>
                校验并发布（新版本）
              </Btn>
            </div>
          </div>
        }
      >
        {editor && editorPreview ? (
          <>
            <div className="v4-form-grid cols-3">
              <Field label="策略类型" required>
                <select
                  className="v4-select"
                  value={editor.strategy}
                  onChange={(e) => {
                    const nextStrategy = e.target.value as PolicyStrategy;
                    let rows = editor.rows;
                    if (nextStrategy === 'pinned') {
                      const selected = Object.keys(rows).filter((k) => rows[k]?.selected);
                      const keep = selected[0] || editorCandidates[0]?.lineId;
                      const normalized: EditorState['rows'] = {};
                      Object.keys(rows).forEach((k) => { normalized[k] = { ...rows[k], selected: k === keep }; });
                      rows = normalized;
                    }
                    setEditor({ ...editor, strategy: nextStrategy, rows });
                  }}
                  data-testid="p16-strategy"
                >
                  <option value="round_robin">轮询（同一产品线可接流健康目标间轮转）</option>
                  <option value="weighted">加权轮询（仅可选产线按正权重分配）</option>
                  <option value="pinned">指定生产线（只选指定合格目标，失效明确失败）</option>
                </select>
              </Field>
              <Field label="备注" className="span-2">
                <input className="v4-input" value={editor.note} onChange={(e) => setEditor({ ...editor, note: e.target.value })} placeholder="策略说明（可选）" />
              </Field>
            </div>

            <div style={{ marginTop: 10 }}>
              <h3 className="v4-h3">备选生产线（仅本产品线关联）与目标配置</h3>
              <div className="v4-table-wrap" style={{ marginTop: 6 }}>
                <table className="v4-table" data-testid="p16-targets">
                  <thead>
                    <tr>
                      <th className="th-left">选择</th>
                      <th className="th-left">生产线</th>
                      <th className="th-left">当前可用性 / 不可选原因</th>
                      {editor.strategy === 'weighted' ? <th>权重</th> : null}
                      {editor.strategy === 'weighted' ? <th>预期比例（配置）</th> : null}
                      {editor.strategy === 'weighted' ? <th>可用目标比例</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {editorCandidates.map((c) => {
                      const row = editor.rows[c.lineId] || { selected: false, weight: '1' };
                      const previewRow = editorPreview.targets.find((t) => t.lineId === c.lineId);
                      return (
                        <tr key={c.lineId}>
                          <td className="td-left">
                            {editor.strategy === 'pinned' ? (
                              <input
                                type="radio"
                                name="pinned-target"
                                checked={row.selected}
                                onChange={() => {
                                  const rows: EditorState['rows'] = {};
                                  Object.keys(editor.rows).forEach((k) => { rows[k] = { ...editor.rows[k], selected: k === c.lineId }; });
                                  setEditor({ ...editor, rows });
                                }}
                                data-testid={`p16-target-${c.lineId}`}
                              />
                            ) : (
                              <input
                                type="checkbox"
                                checked={row.selected}
                                onChange={(e) => setEditor({ ...editor, rows: { ...editor.rows, [c.lineId]: { ...row, selected: e.target.checked } } })}
                                data-testid={`p16-target-${c.lineId}`}
                              />
                            )}
                          </td>
                          <td className="td-left">
                            <strong>{c.code}</strong> {c.name}
                            <div className="v4-muted v4-small">{c.nodeModel} · {c.status}/{c.health} · 有效 <VecInline v={c.effective} /></div>
                          </td>
                          <td className="td-left wrap">
                            {row.selected ? (
                              c.available ? (
                                <Badge tone="green" dot>可接流健康目标</Badge>
                              ) : (
                                <span className="v4-err-text"><Badge tone="red" dot>不可选</Badge> {c.reason || '不可用'}</span>
                              )
                            ) : (
                              <span className="v4-muted">未选为目标{c.available ? '' : `（${c.reason || '不可用'}）`}</span>
                            )}
                          </td>
                          {editor.strategy === 'weighted' ? (
                            <td>
                              <input
                                className="v4-input v4-inline-input"
                                value={row.weight}
                                disabled={!row.selected}
                                onChange={(e) => setEditor({ ...editor, rows: { ...editor.rows, [c.lineId]: { ...row, weight: e.target.value } } })}
                                data-testid={`p16-weight-${c.lineId}`}
                              />
                            </td>
                          ) : null}
                          {editor.strategy === 'weighted' ? (
                            <td className="num">{row.selected && previewRow?.ratio != null ? formatPercent(previewRow.ratio) : '—'}</td>
                          ) : null}
                          {editor.strategy === 'weighted' ? (
                            <td className="num">{row.selected && previewRow?.availableRatio != null ? formatPercent(previewRow.availableRatio) : '—'}</td>
                          ) : null}
                        </tr>
                      );
                    })}
                    {editorCandidates.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="td-left">
                          <span className="v4-muted">该产品线暂无已关联生产线；请先到 P10 接入健康生产线。</span>
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="v4-detail-panel" data-testid="p16-preview">
              <div className="v4-detail-title" style={{ fontSize: 13.5, marginBottom: 6 }}>发布前预览</div>
              {editorPreview.errors.length > 0 ? (
                <div className="v4-notice v4-notice-err" style={{ margin: '4px 0' }} data-testid="p16-errors">
                  <div>
                    <strong>校验未通过：</strong>
                    <ErrorList errors={editorPreview.errors} />
                  </div>
                </div>
              ) : (
                <div className="v4-ok-box">校验通过：至少一个可接流健康目标，可发布。</div>
              )}
              <KVGrid cols={3} style={{ marginTop: 6 }}>
                <KV label="策略与目标">
                  {strategyLabel(editorPreview.strategy)} · 目标 {editorPreview.targets.length} 条 · 可接流 {editorPreview.eligible.length} 条
                </KV>
                <KV label="加权预期比例（配置正权重）">
                  {editorPreview.expectedRatios.length > 0
                    ? editorPreview.expectedRatios.map((r) => `${r.code || r.lineId} ×${r.weight} → ${formatPercent(r.ratio)}`).join('；')
                    : '—'}
                </KV>
                <KV label="加权可用目标比例（当前）">
                  {editorPreview.availableRatios.length > 0
                    ? editorPreview.availableRatios.map((r) => `${r.code || r.lineId} ×${r.weight} → ${formatPercent(r.ratio)}`).join('；')
                    : '—'}
                </KV>
              </KVGrid>
              {editorPreview.unavailableReasons.length > 0 ? (
                <div className="v4-warn-box" style={{ marginTop: 6 }}>
                  <strong>不可选原因：</strong>
                  {editorPreview.unavailableReasons.map((u, i) => (
                    <div key={i}>· {u.code || u.lineId}：{u.reason}</div>
                  ))}
                </div>
              ) : null}
              <div className="v4-subtle-box" style={{ marginTop: 6 }}>
                {editorPreview.notes.join('；')}。指定生产线失效时调用明确失败并保留追踪，不静默换线或换模型。
              </div>
            </div>
          </>
        ) : null}
      </Modal>
    </div>
  );
}

void formatInt;
void KV; // no-op to keep import surface stable
void RiskBadge;
void withQuery;