import React, { useMemo, useRef, useState } from 'react';
import type { PageProps } from '../../contract';
import type { BaselineRecord, LineAssignment, NodeRecord, RecipeRecord, V3State } from '../../mock/types';
import { useV3Store } from '../../mock/store';
import { fmtInt, fmtPercentRaw, fmtRmbInt } from '../../format';
import { AlertBar, Drawer, EmptyState, KeyValue, LoadingButton, Tag } from '../../shell/ui';
import { Icon } from '../../components/Icon';
import { chipLabelOfLine, imageFrameworkText, imageRuntimeText, modelVersionLabel, recipeImageSnapshot, todayOf } from './shared';
import { parseMs } from '../../mock/time';

export interface CreateWizardProps {
  onClose: () => void;
  onCreated: (lineId: string, deployed: boolean, warning?: string) => void;
  notify: PageProps['notify'];
  navigate: PageProps['navigate'];
  initialGroupId?: string;
}

const STEPS = ['基本信息', '模型与配方', '集群与资源', '确认部署'];

function nextLineIdFor(state: V3State): string {
  const max = Math.max(
    state.seq.line || 0,
    ...state.lines.map((l) => { const n = parseInt(l.id.replace(/^L/, ''), 10); return Number.isFinite(n) ? n : 0; }),
  );
  return `L${String(max + 1).padStart(2, '0')}`;
}

function publishedBase(state: V3State, recipe: RecipeRecord): BaselineRecord | null {
  if (recipe.status !== 'published') return null;
  return state.baselines.find((b) => b.recipeId === recipe.id && b.recipeVersion === recipe.version && b.status === 'published') || null;
}

function createNodeReason(state: V3State, node: NodeRecord, recipe: RecipeRecord, clusterId: string): { ok: boolean; reason: string } {
  if (!state.factory || node.factoryId !== state.factory.id) return { ok: false, reason: '节点尚未分配给当前工厂' };
  if (node.clusterId !== clusterId) return { ok: false, reason: `属于集群 ${node.clusterId || '未入群'}（跨集群，不可选）` };
  if (!node.groupId) return { ok: false, reason: '尚未入资源组，请先到 P05 分组' };
  const active = state.occupancy.find((o) => o.nodeId === node.id && o.end === null);
  if (active) return { ok: false, reason: `已被产线 ${active.lineId || '—'} 占用（已占用）` };
  if (node.vendor !== recipe.vendor || node.model !== recipe.chipModel) {
    return { ok: false, reason: `型号 ${node.chipLabel} 与配方 ${recipe.chipModel} 不匹配` };
  }
  if (node.health !== 'healthy' || node.fault || node.isolated || node.maintenance) return { ok: false, reason: '健康异常/已隔离/维护中' };
  const now = parseMs(state.clock);
  if (parseMs(node.leaseStart) > now || parseMs(node.leaseEnd) < now) return { ok: false, reason: '租约不覆盖当前时间' };
  return { ok: true, reason: '' };
}

function unitSpec(recipe: RecipeRecord | null) {
  if (!recipe) return { perP: 1, perD: 1, perMixed: 1, kv: 1 };
  return {
    perMixed: Math.max(1, recipe.roleSpec.mixed?.nodesPerUnit ?? 1),
    perP: Math.max(1, recipe.roleSpec.pd?.prefill.nodesPerUnit ?? 1),
    perD: Math.max(1, recipe.roleSpec.pd?.decode.nodesPerUnit ?? 1),
    kv: recipe.roleSpec.pd?.kvSupportedUnits ?? 1,
  };
}

function validateSelection(
  state: V3State, recipe: RecipeRecord | null, clusterId: string, selected: Record<string, 'mixed' | 'prefill' | 'decode'>,
): { errors: string[]; assignments: LineAssignment[]; units: number } {
  const errors: string[] = [];
  const assignments: LineAssignment[] = [];
  if (!recipe) {
    errors.push('请先选择已发布且有有效 QA 基线的配方');
    return { errors, assignments, units: 0 };
  }
  if (!clusterId) {
    errors.push('请选择同厂就绪集群');
    return { errors, assignments, units: 0 };
  }
  const cluster = state.clusters.find((c) => c.id === clusterId);
  if (!cluster || cluster.status !== 'ready') errors.push(`集群 ${clusterId || '—'} 未就绪`);
  else if (cluster.vendor !== recipe.vendor || cluster.model !== recipe.chipModel) {
    errors.push(`集群型号 ${cluster.chipLabel} 与配方机型 ${recipe.chipLabel} 不匹配`);
  }
  const entries = Object.entries(selected);
  if (entries.length === 0) errors.push('请选择空闲节点');
  for (const [nodeId, role] of entries) {
    const node = state.nodes.find((n) => n.id === nodeId);
    if (!node) { errors.push(`节点 ${nodeId} 不存在`); continue; }
    if (!node.groupId) { errors.push(`节点 ${node.name} 尚未入资源组`); continue; }
    const reason = createNodeReason(state, node, recipe, clusterId);
    if (!reason.ok) { errors.push(`节点 ${node.name}：${reason.reason}`); continue; }
    if (recipe.topology === 'mixed' && role !== 'mixed') { errors.push(`混合部署节点 ${node.name} 角色须为混合`); continue; }
    if (recipe.topology === 'pd' && role !== 'prefill' && role !== 'decode') { errors.push(`分离部署节点 ${node.name} 需指定 Prefill/Decode`); continue; }
    assignments.push({ nodeId: node.id, role, groupId: node.groupId });
  }
  const { perMixed, perP, perD } = unitSpec(recipe);
  let units = 0;
  if (recipe.topology === 'mixed') {
    const n = assignments.filter((a) => a.role === 'mixed').length;
    if (n > 0 && (n < perMixed || n % perMixed !== 0)) errors.push(`混合部署需要完整的 ${perMixed} 台/单元，当前选择 ${n} 台`);
    units = Math.floor(n / perMixed);
  } else {
    const p = assignments.filter((a) => a.role === 'prefill').length;
    const d = assignments.filter((a) => a.role === 'decode').length;
    if (p < perP) errors.push(`分离部署至少需要 ${perP} 台 Prefill，当前 ${p} 台`);
    if (d < perD) errors.push(`分离部署至少需要 ${perD} 台 Decode，当前 ${d} 台`);
    if (p % perP !== 0) errors.push(`Prefill 节点数须为 ${perP} 的整数倍`);
    if (d % perD !== 0) errors.push(`Decode 节点数须为 ${perD} 的整数倍`);
    units = Math.min(Math.floor(p / perP), Math.floor(d / perD));
  }
  return { errors, assignments, units };
}

function findSamplePlan(state: V3State): {
  modelId: string; versionId: string; recipeId: string; clusterId: string;
  selected: Record<string, 'mixed' | 'prefill' | 'decode'>;
} | null {
  const candidates: Array<{ recipe: RecipeRecord; baseline: BaselineRecord }> = [];
  for (const r of state.recipes) {
    const b = publishedBase(state, r);
    if (b) candidates.push({ recipe: r, baseline: b });
  }
  candidates.sort((a, b) => {
    const score = (x: { recipe: RecipeRecord }) => (x.recipe.modelId === 'M01' ? 0 : 10) + (x.recipe.versionId === 'V1' ? 0 : 1) + (x.recipe.id === 'R01' ? 0 : 1);
    return score(a) - score(b);
  });
  for (const { recipe } of candidates) {
    const clusters = state.clusters
      .filter((c) => c.factoryId === state.factory?.id && c.status === 'ready' && c.vendor === recipe.vendor && c.model === recipe.chipModel)
      .sort((a, b) => (a.id === 'K-NV' ? 0 : 1) - (b.id === 'K-NV' ? 0 : 1));
    for (const cluster of clusters) {
      const eligible = state.nodes
        .filter((n) => createNodeReason(state, n, recipe, cluster.id).ok)
        .sort((a, b) => (a.name === 'NV-01' || a.name === 'AS-03' ? 0 : 1) - (b.name === 'NV-01' || b.name === 'AS-03' ? 0 : 1));
      if (!eligible.length) continue;
      if (recipe.topology === 'mixed') {
        const { perMixed } = unitSpec(recipe);
        if (eligible.length < perMixed) continue;
        const selected: Record<string, 'mixed' | 'prefill' | 'decode'> = {};
        for (const n of eligible.slice(0, perMixed)) selected[n.id] = 'mixed';
        return { modelId: recipe.modelId, versionId: recipe.versionId, recipeId: recipe.id, clusterId: cluster.id, selected };
      }
      const { perP, perD } = unitSpec(recipe);
      if (eligible.length < perP + perD) continue;
      const selected: Record<string, 'mixed' | 'prefill' | 'decode'> = {};
      eligible.slice(0, perP).forEach((n) => { selected[n.id] = 'prefill'; });
      eligible.slice(perP, perP + perD).forEach((n) => { selected[n.id] = 'decode'; });
      return { modelId: recipe.modelId, versionId: recipe.versionId, recipeId: recipe.id, clusterId: cluster.id, selected };
    }
  }
  return null;
}

export function CreateLineWizard({ onClose, onCreated, notify, navigate, initialGroupId }: CreateWizardProps) {
  const { state, actions, selectors, tx } = useV3Store();
  const today = todayOf(state);
  const initialGroup = initialGroupId ? state.groups.find((g) => g.id === initialGroupId) : null;
  const modelOpts = state.models.flatMap((m) => m.versions.map((v) => ({ modelId: m.id, versionId: v.id, label: `${m.name} ${v.version}（${m.id} ${v.id}）` })));
  const firstModel = state.models.find((m) => m.id === 'M01') || state.models[0];
  const firstVersion = firstModel?.versions[0];

  const [step, setStep] = useState(0);
  const [name, setName] = useState(() => nextLineIdFor(state));
  const [modelId, setModelId] = useState(firstModel?.id || '');
  const [versionId, setVersionId] = useState(firstVersion?.id || '');
  const [recipeId, setRecipeId] = useState('');
  const [clusterId, setClusterId] = useState(initialGroup?.clusterId || '');
  const [selected, setSelected] = useState<Record<string, 'mixed' | 'prefill' | 'decode'>>({});
  const [stepError, setStepError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const recipeCandidates = useMemo(() => state.recipes
    .filter((r) => r.modelId === modelId && r.versionId === versionId)
    .map((r) => ({ recipe: r, baseline: publishedBase(state, r) }))
    .filter((x) => !!x.baseline), [state, modelId, versionId]);
  const recipe = state.recipes.find((r) => r.id === recipeId) || null;
  const baseline = recipe ? publishedBase(state, recipe) : null;
  const cluster = state.clusters.find((c) => c.id === clusterId) || null;
  const validation = useMemo(() => validateSelection(state, recipe, clusterId, selected), [state, recipe, clusterId, selected]);
  const assignments = validation.assignments;
  const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));
  const totalCards = assignments.reduce((s, a) => s + (nodeMap.get(a.nodeId)?.cards || 0), 0);
  const hourlyRate = assignments.reduce((s, a) => s + (nodeMap.get(a.nodeId)?.hourlyRate || 0), 0);
  const cardHourRate = totalCards > 0 ? hourlyRate / totalCards : 0;
  const plannedInput = baseline ? baseline.inputThroughput * validation.units * state.config.extensionEfficiency : 0;
  const plannedOutput = baseline ? baseline.outputThroughput * validation.units * state.config.extensionEfficiency : 0;

  const bumpLineSeq = () => {
    const max = Math.max(state.seq.line || 0, ...state.lines.map((l) => {
      const n = parseInt(l.id.replace(/^L/, ''), 10); return Number.isFinite(n) ? n : 0;
    }));
    if ((state.seq.line || 0) < max) {
      tx((draft) => { if ((draft.seq.line || 0) < max) draft.seq.line = max; }, {});
    }
  };

  const applySample = () => {
    const plan = findSamplePlan(state);
    if (!plan) {
      notify('当前场景暂无可投放的“模型版本 + 已发布配方/有效基线 + 就绪集群 + 空闲节点”；请先完成模型、配方、基线与集群建设（P06–P08 / P04–P05）', 'warn');
      return;
    }
    setModelId(plan.modelId);
    setVersionId(plan.versionId);
    setRecipeId(plan.recipeId);
    setClusterId(plan.clusterId);
    setSelected(plan.selected);
    setStep(3);
    setStepError('');
    notify(`已填入样例：${modelVersionLabel(state, plan.modelId, plan.versionId)} · 配方 ${plan.recipeId} · 集群 ${plan.clusterId} · ${Object.keys(plan.selected).join('、')}`, 'ok');
  };

  const gotoNext = () => {
    setStepError('');
    if (step === 0) {
      if (!name.trim()) { setStepError('请填写产线名称'); return; }
      if (!modelId || !versionId) { setStepError('请选择模型版本'); return; }
      setStep(1);
      return;
    }
    if (step === 1) {
      if (!recipe || !baseline) { setStepError('请选择已发布且有有效 QA 基线的配方'); return; }
      setStep(2);
      return;
    }
    if (step === 2) {
      if (!clusterId) { setStepError('请选择集群'); return; }
      if (Object.keys(selected).length === 0) { setStepError('请选择空闲节点'); return; }
      const quick = validateSelection(state, recipe, clusterId, selected);
      if (quick.errors.length) { setStepError(quick.errors[0]); return; }
      setStep(3);
    }
  };

  const submitCreate = (deploy: boolean) => {
    if (busyRef.current) return;
    setStepError('');
    if (!recipe || !baseline) { setStepError('配方未发布或无有效基线'); return; }
    if (validation.errors.length) {
      setStepError(validation.errors[0]);
      notify(validation.errors[0], 'err');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    bumpLineSeq();
    const payload = {
      name: name.trim() || nextLineIdFor(state),
      modelId, versionId, recipeId, clusterId, topology: recipe.topology,
      assignments: assignments.map((a) => ({ nodeId: a.nodeId, role: a.role })),
      autoDeploy: deploy,
    };
    const res = actions.createLine(payload);
    if (!res.ok) {
      busyRef.current = false;
      setBusy(false);
      setStepError(res.error || '创建产线失败');
      notify(res.error || '创建产线失败', 'err');
      return;
    }
    const data = res.data as { line: { id: string; status: string }; task: { id: string } | null; warning?: string };
    const lineId = data.line.id;
    if (!deploy) {
      // 底座 createLine(autoDeploy:false) 返回的草稿未保存节点分配，用 tx 补写草稿分配（否则后续 deployLine 会报未选择节点）
      const patch = tx((draft) => {
        const l = draft.lines.find((x) => x.id === lineId);
        if (!l) return { ok: false as const, error: '新建草稿产线不存在' };
        l.assignments = assignments.map((a) => ({ nodeId: a.nodeId, role: a.role, groupId: a.groupId }));
        l.scaleHistory = [...(l.scaleHistory || []), { at: draft.clock, action: '保存草稿节点分配', nodeIds: assignments.map((a) => a.nodeId), detail: `已选 ${assignments.length} 台 / ${totalCards} 卡，未占用资源` }];
        return { ok: true as const };
      }, { action: 'line.draft.assign', actionLabel: '保存产线草稿节点分配', objectType: 'line', objectId: lineId, objectName: name, after: { assignments: assignments.map((a) => ({ nodeId: a.nodeId, role: a.role })) } });
      busyRef.current = false;
      setBusy(false);
      if (!patch.ok) {
        notify(patch.error || '草稿分配保存失败', 'err');
        return;
      }
      notify(`已保存草稿 ${lineId}（未占用节点、不计费）；可在产线详情点击“部署”`, 'ok');
      onCreated(lineId, false);
      return;
    }
    busyRef.current = false;
    setBusy(false);
    const failed = !!data.warning || data.line.status === 'failed';
    if (failed) {
      notify(`部署失败：${data.warning || '预热失败'}；新增节点占用中，请先“清理失败占用”后重试`, 'err');
      onCreated(lineId, false, data.warning);
    } else {
      notify(`部署成功：${lineId} 已运行，占用 ${assignments.length} 台 / ${totalCards} 卡，预计 ${fmtRmbInt(hourlyRate)}/h；请接入模型服务`, 'ok');
      onCreated(lineId, true);
    }
  };

  const clusters = state.clusters.filter((c) => !state.factory || c.factoryId === state.factory.id);
  const clusterGroups = clusterId ? Array.from(new Set(state.nodes.filter((n) => n.clusterId === clusterId && (n.factoryId === state.factory?.id || !state.factory)).map((n) => n.groupId || '未分组'))) : [];
  const clusterNodes = state.nodes.filter((n) => n.clusterId === clusterId && (!state.factory || n.factoryId === state.factory.id));
  const allFactoryNodes = state.nodes.filter((n) => !state.factory || n.factoryId === state.factory.id);
  const unselectable = allFactoryNodes.filter((n) => n.clusterId !== clusterId || !createNodeReason(state, n, recipe || ({} as RecipeRecord), clusterId).ok);

  const toggleNode = (nodeId: string, role: 'mixed' | 'prefill' | 'decode') => {
    setSelected((prev) => {
      const next = { ...prev };
      if (prev[nodeId] === role) delete next[nodeId];
      else if (recipe?.topology === 'pd') {
        if (role === 'prefill' && prev[nodeId] === 'decode') delete next[nodeId];
        else if (role === 'decode' && prev[nodeId] === 'prefill') delete next[nodeId];
        else next[nodeId] = role;
      } else next[nodeId] = role;
      return next;
    });
  };

  const footer = (
    <>
      <button className="v3-btn ghost" onClick={applySample} disabled={busy} data-testid="btn-wizard-sample">一键填入样例</button>
      <div className="v3-spacer" />
      {step > 0 && <button className="v3-btn ghost" onClick={() => { setStepError(''); setStep((s) => s - 1); }} disabled={busy} data-testid="btn-wizard-prev">上一步</button>}
      {step < 3 && <button className="v3-btn primary" onClick={gotoNext} disabled={busy} data-testid="btn-wizard-next">下一步</button>}
      {step === 3 && (
        <>
          <button className="v3-btn ghost" onClick={() => submitCreate(false)} disabled={busy} data-testid="btn-save-draft-line">保存草稿</button>
          <LoadingButton busy={busy} onClick={() => submitCreate(true)} data-testid="btn-deploy-line">确认部署</LoadingButton>
        </>
      )}
    </>
  );

  return (
    <Drawer
      open
      title="创建生产线"
      subtitle={`向导 4 步：基本信息 → 模型与配方 → 集群与资源 → 确认部署 · 当前模拟时间 ${state.clock.replace('T', ' ').replace('+08:00', '')}`}
      onClose={() => { if (!busy) onClose(); }}
      width={780}
      testId="create-line-drawer"
      footer={footer}
    >
      {!state.factory && (
        <AlertBar tone="warn">
          当前场景尚未建厂，无法创建产线。请先到 <button className="v3-link" onClick={() => navigate('/compute/centers')}>算力中心 P02</button> 建厂并分配节点、创建集群与资源组。
        </AlertBar>
      )}
      <div className="v3-tabs" style={{ marginBottom: 14 }}>
        {STEPS.map((s, i) => (
          <button key={s} type="button" className={`v3-tab ${i === step ? 'active' : ''}`} onClick={() => { if (i < step) { setStep(i); setStepError(''); } }} style={{ cursor: i < step ? 'pointer' : 'default' }} data-testid={`wizard-step-${i}`}>
            {i + 1}. {s}
          </button>
        ))}
      </div>
      {stepError && <div data-testid="wizard-error"><AlertBar tone="err" >{stepError}</AlertBar></div>}
      {initialGroup && step === 2 && (
        <AlertBar tone="info">来自资源组 <strong>{initialGroup.id}</strong>（集群 {initialGroup.clusterId}）；已优先定位该集群的可用节点。</AlertBar>
      )}

      {/* Step 1 基本信息 */}
      {step === 0 && (
        <div>
          <div className="v3-form-grid">
            <div className="v3-field">
              <label className="v3-label">产线名称<span className="req">*</span></label>
              <input className="v3-input" data-testid="wizard-name" value={name} disabled={busy} onChange={(e) => setName(e.target.value)} placeholder="默认按产线号命名" />
              <span className="v3-help">同一时刻一条产线固定一个模型版本、一版配方、一个集群；一条产线同一时刻至多归属一个模型服务。</span>
            </div>
            <div className="v3-field">
              <label className="v3-label">模型版本<span className="req">*</span></label>
              <select
                className="v3-select"
                data-testid="wizard-model-version"
                value={modelId && versionId ? `${modelId}|${versionId}` : ''}
                disabled={busy}
                onChange={(e) => {
                  const [mid, vid] = e.target.value.split('|');
                  setModelId(mid || ''); setVersionId(vid || '');
                  setRecipeId(''); setSelected({}); setStepError('');
                }}
              >
                <option value="">请选择模型版本</option>
                {modelOpts.map((o) => <option key={`${o.modelId}|${o.versionId}`} value={`${o.modelId}|${o.versionId}`}>{o.label}</option>)}
              </select>
              {modelOpts.length === 0 && <span className="v3-help">当前场景尚无模型版本；请先在 P06 模型仓库登记模型与版本并校验可用。</span>}
            </div>
          </div>
          <AlertBar tone="info">
            部署确认后依次执行：占用节点 → 加载权重 → 预热 → 健康检查 → 投产；失败时显示具体步骤与失败节点，清理新增占用后方可重试。保存草稿不占用节点、不计费。
          </AlertBar>
        </div>
      )}

      {/* Step 2 模型与配方 */}
      {step === 1 && (
        <div>
          {recipeCandidates.length === 0 ? (
            <EmptyState
              icon="layers"
              title="没有可用的已发布配方"
              desc={<span>模型 {modelVersionLabel(state, modelId, versionId)} 下没有“已发布 + 有效 QA 基线”的配方。请先到 P07 生产配方发布配方并在 P08 发布对应基线。<br />配方草稿、待评测、停用或无有效基线的配方不可用于投产。</span>}
              action={<div className="v3-btn-row"><button className="v3-btn ghost" onClick={() => navigate('/models/recipes')}>前往生产配方</button><button className="v3-btn ghost" onClick={() => navigate('/models/baselines')}>前往 QA 基线</button></div>}
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="wizard-recipes">
              {recipeCandidates.map(({ recipe: r, baseline: b }) => {
                const snap = recipeImageSnapshot(state, r);
                const imgCheck = selectors.validateRecipeImage(state, r);
                return (
                  <button
                    key={r.id}
                    type="button"
                    className="v3-card"
                    style={{ marginBottom: 0, textAlign: 'left', cursor: 'pointer', borderColor: recipeId === r.id ? 'var(--v3-brand)' : undefined, background: recipeId === r.id ? '#f7faff' : '#fff' }}
                    data-testid={`wizard-recipe-option-${r.id}`}
                    onClick={() => {
                      setRecipeId(r.id); setStepError(''); setSelected({});
                      const c = state.clusters.find((x) => x.id === clusterId);
                      if (c && (c.vendor !== r.vendor || c.model !== r.chipModel)) setClusterId('');
                    }}
                  >
                    <div className="v3-card-b">
                      <div className="v3-flex-between">
                        <div>
                          <span className="v3-strong">{r.name}</span>{' '}
                          <Tag tone={recipeId === r.id ? 'brand' : 'info'}>{r.id} · {r.source === 'preset' ? '预置' : '自定义'}</Tag>{' '}
                          <Tag tone={r.topology === 'pd' ? 'warn' : 'ghost'}>{r.topology === 'pd' ? 'PD 分离' : '混合'}</Tag>
                        </div>
                        <span className="v3-muted v3-small">基线 {b!.code}（v{b!.recipeVersion}）</span>
                      </div>
                      <div style={{ height: 8 }} />
                      <div data-testid={`wizard-recipe-image-${r.id}`}>
                        <KeyValue
                          items={[
                            { label: '机型', value: r.chipLabel },
                            { label: '推理镜像版本 / tag', value: snap.image ? `${snap.imageId} · ${snap.image.name} · tag ${snap.imageTag}（镜像版本 ${snap.imageVersion}）` : `${snap.imageId} · ${snap.imageRef}` },
                            { label: '推理框架（名称 + 版本）', value: imageFrameworkText(snap) },
                            { label: '运行环境', value: imageRuntimeText(snap) },
                            { label: 'QA 基线吞吐', value: `${fmtInt(b!.inputThroughput)} / ${fmtInt(b!.outputThroughput)} Token/s（命中率 ${fmtPercentRaw(b!.hitRatePct)}）` },
                            { label: '单元规格', value: r.topology === 'mixed' ? `混合 ${r.roleSpec.mixed?.nodesPerUnit ?? 1} 台/单元` : `分离 ${r.roleSpec.pd?.prefill.nodesPerUnit ?? 1}P + ${r.roleSpec.pd?.decode.nodesPerUnit ?? 1}D / 单元，KV 上限 ${r.roleSpec.pd?.kvSupportedUnits ?? 1} 单元` },
                            { label: '基线测试规模', value: `${b!.testScale.label}（${b!.testScale.nodes} 台 / ${b!.testScale.cards} 卡）` },
                          ]}
                        />
                      </div>
                      {!imgCheck.ok && (
                        <div style={{ marginTop: 8 }} data-testid={`wizard-recipe-image-warning-${r.id}`}>
                          <AlertBar tone="warn"><strong>镜像复核未通过：</strong>{imgCheck.reason}。选择该配方新建/部署将被底座拒绝并给出原因；请改选其他配方或先启用/改选镜像。</AlertBar>
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
          <div className="v3-help" style={{ marginTop: 10 }}>仅列出当前模型版本下“已发布且有有效基线”的配方；显示基线 QA 编号以便追溯。</div>
        </div>
      )}

      {/* Step 3 集群与资源 */}
      {step === 2 && (
        <div>
          <div className="v3-field" style={{ marginBottom: 12 }}>
            <label className="v3-label">集群（同厂就绪）<span className="req">*</span></label>
            <select
              className="v3-select"
              data-testid="wizard-cluster"
              value={clusterId}
              disabled={busy}
              onChange={(e) => { setClusterId(e.target.value); setSelected({}); setStepError(''); }}
            >
              <option value="">请选择集群</option>
              {clusters.map((c) => {
                const compat = recipe ? (c.vendor === recipe.vendor && c.model === recipe.chipModel) : true;
                const ready = c.status === 'ready';
                return (
                  <option key={c.id} value={c.id} disabled={!ready || !compat}>
                    {c.id} · {c.chipLabel} · {ready ? '就绪' : c.status}{!compat && recipe ? ` · 型号不匹配（配方需 ${recipe.chipLabel}）` : ''}
                  </option>
                );
              })}
            </select>
            {clusters.length === 0 && <span className="v3-help">当前工厂尚无集群，请先到 P04 计算集群创建并初始化就绪。</span>}
            {recipe && <span className="v3-help">配方机型 {recipe.chipLabel}；仅同集群、空闲、健康、租期覆盖且型号匹配的节点可选。已占用/跨集群/型号不匹配均给出原因并禁用。</span>}
          </div>

          {clusterId && recipe && (
            <>
              {recipe.topology === 'mixed' ? (
                <div data-testid="wizard-node-list-mixed">
                  <div className="v3-section-title">选择空闲节点（混合：一组节点）</div>
                  {clusterGroups.map((gid) => {
                    const nodes = clusterNodes.filter((n) => (n.groupId || '未分组') === gid);
                    if (!nodes.length) return null;
                    return (
                      <div key={gid} className="v3-card" style={{ marginBottom: 10 }}>
                        <div className="v3-card-h"><div className="v3-card-title">{gid}</div><div className="v3-card-desc">资源组 {gid} · {nodes.length} 台</div></div>
                        <div className="v3-card-b" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {nodes.map((n) => {
                            const elig = createNodeReason(state, n, recipe, clusterId);
                            const checked = selected[n.id] === 'mixed';
                            return (
                              <label key={n.id} className="v3-checkbox-row" style={{ opacity: elig.ok ? 1 : 0.62, cursor: elig.ok && !busy ? 'pointer' : 'not-allowed' }} data-testid={`create-node-${n.id}`}>
                                <input type="checkbox" checked={checked} disabled={!elig.ok || busy} onChange={() => toggleNode(n.id, 'mixed')} />
                                <span className="v3-strong">{n.name}</span>
                                <span className="v3-muted">{n.chipLabel} · {n.cards} 卡 · {fmtRmbInt(n.hourlyRate)}/h</span>
                                {elig.ok ? <Tag tone={checked ? 'brand' : 'ghost'}>{checked ? '已选' : '空闲可选'}</Tag> : <Tag tone="warn">{elig.reason}</Tag>}
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div data-testid="wizard-node-list-pd">
                  {(['prefill', 'decode'] as const).map((role) => (
                    <div key={role} className="v3-card" style={{ marginBottom: 10 }}>
                      <div className="v3-card-h">
                        <div className="v3-card-title">{role === 'prefill' ? 'Prefill 节点' : 'Decode 节点'}</div>
                        <div className="v3-card-desc">共享可选清单；已选节点立即从另一角色区排除</div>
                      </div>
                      <div className="v3-card-b" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {clusterNodes.map((n) => {
                          const elig = createNodeReason(state, n, recipe, clusterId);
                          const selRole = selected[n.id];
                          const other = selRole && selRole !== role ? selRole : null;
                          const checked = selRole === role;
                          const disabled = !elig.ok || !!other || busy;
                          return (
                            <label key={n.id} className="v3-checkbox-row" style={{ opacity: disabled ? 0.62 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }} data-testid={`create-node-${role}-${n.id}`}>
                              <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggleNode(n.id, role)} />
                              <span className="v3-strong">{n.name}</span>
                              <span className="v3-muted">{n.groupId || '未分组'} · {n.cards} 卡 · {fmtRmbInt(n.hourlyRate)}/h</span>
                              {other ? <Tag tone="ghost">已选为 {other === 'prefill' ? 'Prefill' : 'Decode'}，从本区排除</Tag> : elig.ok ? <Tag tone={checked ? 'brand' : 'ghost'}>{checked ? '已选' : '空闲可选'}</Tag> : <Tag tone="warn">{elig.reason}</Tag>}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="v3-section-title" style={{ marginTop: 14 }}>不可选节点与原因</div>
              <div className="v3-table-wrap" data-testid="wizard-unselectable">
                <table className="v3-table">
                  <thead><tr><th>节点</th><th>集群 / 资源组</th><th>原因</th></tr></thead>
                  <tbody>
                    {unselectable.map((n) => {
                      const reason = n.clusterId !== clusterId
                        ? `属于集群 ${n.clusterId || '未入群'}（跨集群，不可选）`
                        : (recipe ? createNodeReason(state, n, recipe, clusterId).reason : '—');
                      return (
                        <tr key={n.id}>
                          <td>{n.name} · {n.chipLabel}</td>
                          <td>{n.clusterId || '—'} / {n.groupId || '未分组'}</td>
                          <td><Tag tone="warn">{reason}</Tag></td>
                        </tr>
                      );
                    })}
                    {unselectable.length === 0 && <tr><td colSpan={3}><span className="v3-muted">全部节点可选。</span></td></tr>}
                  </tbody>
                </table>
              </div>
              <AlertBar tone="info">
                已选 {Object.keys(selected).length} 台：{Object.entries(selected).map(([id, role]) => `${nodeMap.get(id)?.name || id}(${role === 'mixed' ? '混合' : role === 'prefill' ? 'Prefill' : 'Decode'})`).join('、') || '—'}
                {recipe.topology === 'pd' && <span> · 需 {recipe.roleSpec.pd?.prefill.nodesPerUnit ?? 1} 台 P + {recipe.roleSpec.pd?.decode.nodesPerUnit ?? 1} 台 D 的完整单元；可单调 P 或 D，联合校验。</span>}
              </AlertBar>
            </>
          )}
        </div>
      )}

      {/* Step 4 确认部署 */}
      {step === 3 && (() => {
        const snap = recipeImageSnapshot(state, recipe);
        const imgCheck = selectors.validateRecipeImage(state, recipe);
        return (
        <div data-testid="wizard-summary">
          {validation.errors.length > 0 && (
            <AlertBar tone="err">
              <strong>尚不能部署：</strong>{validation.errors.join('；')}
            </AlertBar>
          )}
          {!imgCheck.ok && (
            <div data-testid="wizard-image-warning">
              <AlertBar tone="err">
                <strong>镜像复核未通过：</strong>{imgCheck.reason}。确认创建/部署将被底座拒绝并保持原供给不变；请改选其他配方，或先在 P22 推理镜像启用/改选匹配镜像。
              </AlertBar>
            </div>
          )}
          <div className="v3-section-title">部署前汇总</div>
          <KeyValue
            items={[
              { label: '产线名称', value: name.trim() || nextLineIdFor(state) },
              { label: '模型版本', value: modelVersionLabel(state, modelId, versionId) },
              { label: '配方 / 基线', value: recipe ? `${recipe.id} ${recipe.name} · 基线 ${baseline?.code || '—'}` : '—' },
              { label: '机型', value: snap.chipLabel },
              { label: '推理镜像版本 / tag', value: snap.image ? `${snap.imageId} · ${snap.image.name} · tag ${snap.imageTag}（镜像版本 ${snap.imageVersion}）` : `${snap.imageId} · ${snap.imageRef}` },
              { label: '推理框架（名称 + 版本）', value: imageFrameworkText(snap) },
              { label: '运行环境', value: imageRuntimeText(snap) },
              { label: '镜像状态 / 复核', value: <Tag tone={imgCheck.ok ? 'ok' : 'err'}>{imgCheck.ok ? `${snap.statusLabel} · 匹配` : imgCheck.reason}</Tag> },
              { label: '集群 / 拓扑', value: cluster ? `${cluster.id} ${cluster.chipLabel} · ${recipe?.topology === 'pd' ? 'PD 分离' : '混合'}` : '—' },
              { label: '总节点 / 加速卡', value: `${validation.assignments.length} 台 / ${totalCards} 卡` },
              { label: '预计占用', value: `${fmtRmbInt(hourlyRate)}/h（卡时单价 ${cardHourRate.toFixed(2)} 元/卡时）` },
              { label: '规划输入 Token/s', value: fmtInt(plannedInput) },
              { label: '规划输出 Token/s', value: fmtInt(plannedOutput) },
            ]}
          />
          <div style={{ height: 12 }} />
          <div className="v3-table-wrap">
            <table className="v3-table" data-testid="wizard-summary-nodes">
              <thead><tr><th>角色</th><th>资源组</th><th>节点</th><th>型号</th><th className="num">加速卡</th><th className="num">小时租金</th></tr></thead>
              <tbody>
                {validation.assignments.map((a) => {
                  const n = nodeMap.get(a.nodeId);
                  return (
                    <tr key={a.nodeId}>
                      <td>{a.role === 'mixed' ? '混合' : a.role === 'prefill' ? 'Prefill' : 'Decode'}</td>
                      <td>{a.groupId}</td>
                      <td className="v3-strong">{n?.name || a.nodeId}</td>
                      <td>{n?.chipLabel || '—'}</td>
                      <td className="num">{n?.cards ?? '—'}</td>
                      <td className="num">{n ? `${fmtRmbInt(n.hourlyRate)}/h` : '—'}</td>
                    </tr>
                  );
                })}
                {validation.assignments.length === 0 && <tr><td colSpan={6}><span className="v3-muted">尚未选择节点。</span></td></tr>}
              </tbody>
            </table>
          </div>
          <AlertBar tone="info">
            规划吞吐按有效基线双维吞吐 × 完整单元数 × 扩展效率（{state.config.extensionEfficiency}，模拟假设）计算。确认部署将占用所选整机并开始计费；失败时新增占用需清理后重试。
          </AlertBar>
        </div>
        );
      })()}
    </Drawer>
  );
}