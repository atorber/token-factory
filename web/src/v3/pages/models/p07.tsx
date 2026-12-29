import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import { useV3Store } from '../../mock';
import type { ModelVersion, RecipeRecord, V3State } from '../../mock/types';
import {
  AlertBar, ConfirmDialog, Drawer, EmptyState, FilterBar, KeyValue, LoadingButton, Modal, PageHeader, Tag,
} from '../../shell/ui';
import { Icon } from '../../components/Icon';
import { fmtInt, fmtPercentRaw } from '../../format';
import {
  DrawerSection, NoteBar, RecipeStatusTag, QualityTag, baselinesForRecipe,
  effectiveBaselineFor, fmtScale, fmtSnapshot, linesForRecipe, modelVersionStatusLabel, recipeModelLabel,
  recipeSourceLabel, topologyLabel, useLockedAction, validVersions, type Note,
} from './shared';

interface RoleFields {
  nodesPerUnit: string;
  cardsPerNode: string;
  tp: string;
  pp: string;
  dp: string;
  replicas: string;
}

interface RecipeFormState {
  name: string;
  modelId: string;
  versionId: string;
  description: string;
  vendor: string;
  chipModel: string;
  engine: string;
  engineVersion: string;
  imageRef: string;
  topology: 'mixed' | 'pd';
  mixed: RoleFields;
  pd: {
    prefill: RoleFields;
    decode: RoleFields;
    kvSupportedUnits: string;
    interconnect: string;
  };
  precision: string;
  maxConcurrency: string;
  maxContext: string;
  kvCache: string;
  gpuMemUtil: string;
}

interface DiffRow {
  field: string;
  label: string;
  a: string;
  b: string;
  diff: boolean;
}

interface CopyDiffState {
  newId: string;
  mode: 'template' | 'recipe';
  recipeId?: string;
  templateId?: string;
}

const ROLE_FIELD_META: Array<{ key: keyof RoleFields; label: string }> = [
  { key: 'nodesPerUnit', label: '每组节点数' },
  { key: 'cardsPerNode', label: '每台卡数' },
  { key: 'tp', label: 'TP' },
  { key: 'pp', label: 'PP' },
  { key: 'dp', label: 'DP' },
  { key: 'replicas', label: '副本数' },
];

function defaultRoleFields(cards: number): RoleFields {
  return { nodesPerUnit: '1', cardsPerNode: String(cards || 8), tp: String(cards || 8), pp: '1', dp: '1', replicas: '1' };
}

function parseIntField(v: string, min = 1): number | null {
  if (v.trim() === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) return null;
  return n;
}

function buildRecipeForm(state: V3State, prefillModelId?: string, prefillVersionId?: string): RecipeFormState {
  const device = state.deviceCatalog[0] || {
    vendor: 'NVIDIA', model: 'H800', chipLabel: 'NVIDIA H800', cards: 8, hourlyRate: 80, engines: ['vLLM'],
  };
  const model = state.models.find((m) => m.id === prefillModelId) || state.models[0];
  let version: ModelVersion | undefined;
  if (model) {
    version = model.versions.find((v) => v.id === prefillVersionId)
      || model.versions.find((v) => v.status === 'valid')
      || model.versions[0];
  }
  const maxContext = Math.min(32768, model?.maxContext ?? 32768);
  const cards = device.cards || 8;
  const engine = device.engines[0] || 'vLLM';
  return {
    name: '',
    modelId: model?.id || '',
    versionId: version?.id || '',
    description: '',
    vendor: device.vendor,
    chipModel: device.model,
    engine,
    engineVersion: '0.6.3',
    imageRef: `mock://images/${engine.toLowerCase()}-demo`,
    topology: 'mixed',
    mixed: defaultRoleFields(cards),
    pd: {
      prefill: defaultRoleFields(cards),
      decode: defaultRoleFields(cards),
      kvSupportedUnits: '1',
      interconnect: 'RoCE 200Gb/s（示例，规划参考）',
    },
    precision: 'BF16',
    maxConcurrency: '256',
    maxContext: String(maxContext),
    kvCache: 'paged',
    gpuMemUtil: '0.9',
  };
}

function buildTemplateDiffRows(state: V3State, tplId: string | undefined, newR: RecipeRecord): DiffRow[] {
  const tpl = state.recipeTemplates.find((t) => t.id === tplId);
  if (!tpl) return [];
  const raw: Array<[string, string, string, string]> = [
    ['source', '来源', '预置模板', '自定义（复制自模板）'],
    ['model', '模型版本', '—（模板未绑定模型）', `${newR.modelId} ${newR.versionId}`],
    ['chip', '机型', `${tpl.chipLabel} ${tpl.vendor}`, `${newR.chipLabel} ${newR.vendor}`],
    ['engine', '引擎', `${tpl.engine} ${tpl.engineVersion}`, `${newR.engine} ${newR.engineVersion}`],
    ['image', '镜像引用', tpl.imageRef, newR.imageRef],
    ['topology', '拓扑', tpl.topology === 'pd' ? 'PD 分离' : 'PD 混合', newR.topology === 'pd' ? 'PD 分离' : 'PD 混合'],
    ['roleSpec', '角色规格', JSON.stringify(tpl.roleSpec), JSON.stringify(newR.roleSpec)],
    ['precision', '精度', tpl.inference.precision, newR.inference.precision],
    ['concurrency', '最大并发', String(tpl.inference.maxConcurrency), String(newR.inference.maxConcurrency)],
    ['context', '最大上下文', String(tpl.inference.maxContext), String(newR.inference.maxContext)],
    ['kv', 'KV 缓存策略', tpl.inference.kvCache, newR.inference.kvCache],
    ['gpu', '显存使用比例', String(tpl.inference.gpuMemUtil), String(newR.inference.gpuMemUtil)],
    ['status', '状态', '预置模板（需先复制）', newR.status === 'pending_eval' ? '待评测（无基线）' : '草稿（无基线）'],
    ['baseline', '有效基线', '—', newR.baselineId || '—（需独立录入并发布 QA 基线）'],
  ];
  return raw.map(([field, label, a, b]) => ({ field, label, a, b, diff: a !== b }));
}

function RoleSpecView({ recipe }: { recipe: RecipeRecord }) {
  if (recipe.topology === 'mixed') {
    const m = recipe.roleSpec.mixed;
    const nodes = (m?.nodesPerUnit || 0) * (m?.replicas || 0);
    const cards = nodes * (m?.cardsPerNode || 0);
    return (
      <KeyValue
        cols={2}
        items={[
          { label: '拓扑', value: '混合部署（完整测试单元）' },
          { label: '整机总数（1 组）', value: `${nodes} 台 / ${cards} 卡` },
          { label: '每组节点数', value: m ? `${m.nodesPerUnit} 台` : '—' },
          { label: '每节点卡数', value: m ? `${m.cardsPerNode} 卡` : '—' },
          { label: 'TP / PP / DP', value: m ? `${m.tp} / ${m.pp} / ${m.dp}` : '—' },
          { label: '副本数', value: m ? String(m.replicas) : '—' },
        ]}
      />
    );
  }
  const pd = recipe.roleSpec.pd;
  const p = pd?.prefill;
  const d = pd?.decode;
  const pNodes = (p?.nodesPerUnit || 0) * (p?.replicas || 0);
  const dNodes = (d?.nodesPerUnit || 0) * (d?.replicas || 0);
  const cards = pNodes * (p?.cardsPerNode || 0) + dNodes * (d?.cardsPerNode || 0);
  return (
    <KeyValue
      cols={2}
      items={[
        { label: '拓扑', value: 'PD 分离' },
        { label: '整机总数（1 组）', value: `P ${pNodes} 台 + D ${dNodes} 台 = ${pNodes + dNodes} 台 / ${cards} 卡` },
        { label: 'Prefill 规格', value: p ? `${p.nodesPerUnit} 台 × ${p.cardsPerNode} 卡 · TP${p.tp} / PP${p.pp} / DP${p.dp} · 副本 ${p.replicas}` : '—' },
        { label: 'Decode 规格', value: d ? `${d.nodesPerUnit} 台 × ${d.cardsPerNode} 卡 · TP${d.tp} / PP${d.pp} / DP${d.dp} · 副本 ${d.replicas}` : '—' },
        { label: 'KV 可支撑组数', value: pd ? `${pd.kvSupportedUnits} 组` : '—' },
        { label: '互联要求', value: '见配方说明（规划参考）' },
      ]}
    />
  );
}

export default function RecipesPage({ navigate, notify, query }: PageProps) {
  const { state, actions, selectors, tx } = useV3Store();
  const { busyKey, run } = useLockedAction();

  /**
   * 底座 workaround：seed 的 seq.recipe/seq.baseline/seq.model 从 0 起，但 ops 场景预置了 R01–R05 等对象，
   * 导致内置的创建、复制、改版动作调用 nextId 时可能与已有 ID 冲突（如复制 R01 又生成 R01）。
   * 这里在调用内置动作前用受控 tx 把序号推进到已有最大编号，不改动 mock 底座文件。
   */
  function ensureModelSeq() {
    const res = tx((draft) => {
      const maxRecipe = draft.recipes.reduce((mx, r) => {
        const m = /^R(\d+)$/.exec(r.id);
        return m ? Math.max(mx, Number(m[1])) : mx;
      }, 0);
      if ((draft.seq.recipe || 0) < maxRecipe) draft.seq.recipe = maxRecipe;
      const maxBaseline = draft.baselines.reduce((mx, b) => {
        const m = /^QA-(\d+)$/.exec(b.id);
        return m ? Math.max(mx, Number(m[1])) : mx;
      }, 0);
      if ((draft.seq.baseline || 0) < maxBaseline) draft.seq.baseline = maxBaseline;
      const maxModel = draft.models.reduce((mx, m) => {
        const mm = /^M(\d+)$/.exec(m.id);
        return mm ? Math.max(mx, Number(mm[1])) : mx;
      }, 0);
      if ((draft.seq.model || 0) < maxModel) draft.seq.model = maxModel;
      return { ok: true };
    }, { audit: false, reconcile: false });
    if (!res.ok) throw new Error(res.error || '无法同步编号序列');
  }

  const [q, setQ] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [modelFilter, setModelFilter] = useState('');
  const [chipFilter, setChipFilter] = useState('');
  const [engineFilter, setEngineFilter] = useState('');
  const [topoFilter, setTopoFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(() => query.get('id'));
  const [detailNote, setDetailNote] = useState<Note>(null);

  const [newRecipeOpen, setNewRecipeOpen] = useState(false);
  const [recipeForm, setRecipeForm] = useState<RecipeFormState>(() => buildRecipeForm(state));
  const [formError, setFormError] = useState('');
  const [envNotice, setEnvNotice] = useState('');

  const [compareOpen, setCompareOpen] = useState(false);
  const [compareA, setCompareA] = useState('');
  const [compareB, setCompareB] = useState('');

  const [copyTarget, setCopyTarget] = useState<{ mode: 'template'; templateId: string } | { mode: 'recipe'; recipeId: string } | null>(null);
  const [copyModelId, setCopyModelId] = useState('');
  const [copyVersionId, setCopyVersionId] = useState('');
  const [copyName, setCopyName] = useState('');
  const [copyError, setCopyError] = useState('');
  const [copyDiff, setCopyDiff] = useState<CopyDiffState | null>(null);

  const [confirmDisableRecipeId, setConfirmDisableRecipeId] = useState<string | null>(null);
  const [confirmReviseRecipeId, setConfirmReviseRecipeId] = useState<string | null>(null);

  function clearQueryKeys(keys: string[]) {
    const next = new URLSearchParams(query.toString());
    let changed = false;
    for (const k of keys) {
      if (next.has(k)) { next.delete(k); changed = true; }
    }
    if (changed) {
      const qs = next.toString();
      navigate(`/models/recipes${qs ? `?${qs}` : ''}`, { replace: true });
    }
  }

  function openNewRecipe(prefillModelId?: string, prefillVersionId?: string) {
    setRecipeForm(buildRecipeForm(state, prefillModelId, prefillVersionId));
    setFormError('');
    setEnvNotice('');
    setNewRecipeOpen(true);
  }

  function closeNewRecipe() {
    setNewRecipeOpen(false);
    setFormError('');
    setEnvNotice('');
    clearQueryKeys(['action', 'modelId', 'versionId']);
  }

  useEffect(() => {
    const id = query.get('id');
    if (id) {
      setSelectedRecipeId(id);
      setDetailNote(null);
    }
    const mid = query.get('modelId');
    const vid = query.get('versionId');
    if (mid && !id) {
      setRecipeForm(buildRecipeForm(state, mid, vid || undefined));
      setFormError('');
      setEnvNotice('');
      setNewRecipeOpen(true);
    }
    // 仅在 query 变化时同步；state 读取为当时最新值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.toString()]);

  const chips = useMemo(
    () => Array.from(new Set([...state.deviceCatalog.map((d) => d.model), ...state.recipes.map((r) => r.chipModel)])),
    [state.deviceCatalog, state.recipes],
  );
  const engines = useMemo(
    () => Array.from(new Set([...state.deviceCatalog.flatMap((d) => d.engines), ...state.recipes.map((r) => r.engine)])),
    [state.deviceCatalog, state.recipes],
  );

  const filteredRecipes = useMemo(() => {
    const key = q.trim().toLowerCase();
    return state.recipes.filter((r) => {
      if (sourceFilter && r.source !== sourceFilter) return false;
      if (modelFilter && r.modelId !== modelFilter) return false;
      if (chipFilter && r.chipModel !== chipFilter) return false;
      if (engineFilter && r.engine !== engineFilter) return false;
      if (topoFilter && r.topology !== topoFilter) return false;
      if (statusFilter && r.status !== statusFilter) return false;
      if (!key) return true;
      return [r.id, r.name, r.modelId, r.versionId, r.chipLabel, r.engine, r.description || ''].join(' ').toLowerCase().includes(key);
    });
  }, [state.recipes, q, sourceFilter, modelFilter, chipFilter, engineFilter, topoFilter, statusFilter]);

  const clearFilters = () => {
    setQ(''); setSourceFilter(''); setModelFilter(''); setChipFilter(''); setEngineFilter(''); setTopoFilter(''); setStatusFilter('');
  };
  const hasFilters = !!(q || sourceFilter || modelFilter || chipFilter || engineFilter || topoFilter || statusFilter);

  function openRecipe(id: string) {
    setSelectedRecipeId(id);
    setDetailNote(null);
  }

  function closeDetail() {
    setSelectedRecipeId(null);
    setDetailNote(null);
    clearQueryKeys(['id']);
  }

  const selectedRecipe = selectedRecipeId ? state.recipes.find((r) => r.id === selectedRecipeId) || null : null;
  const selectedModel = selectedRecipe ? state.models.find((m) => m.id === selectedRecipe.modelId) : undefined;
  const selectedVersion = selectedModel && selectedRecipe
    ? selectedModel.versions.find((v) => v.id === selectedRecipe.versionId)
    : undefined;
  const selectedSpec = selectedRecipe
    ? state.deviceCatalog.find((d) => d.vendor === selectedRecipe.vendor && d.model === selectedRecipe.chipModel)
    : undefined;
  const selectedEngineOk = !!(selectedRecipe && selectedSpec && selectedSpec.engines.includes(selectedRecipe.engine));
  const selectedTemplate = selectedRecipe?.templateId
    ? state.recipeTemplates.find((t) => t.id === selectedRecipe.templateId)
    : undefined;
  const selectedEffective = selectedRecipe
    ? effectiveBaselineFor(state, selectedRecipe.id, selectedRecipe.version)
    : undefined;
  const selectedBaselines = selectedRecipe ? baselinesForRecipe(state, selectedRecipe.id) : [];
  const selectedLines = selectedRecipe ? linesForRecipe(state, selectedRecipe.id) : [];

  /* ---------- 新建自定义配方（草稿） ---------- */

  const formModel = state.models.find((m) => m.id === recipeForm.modelId) || null;
  const formVersion = formModel ? formModel.versions.find((v) => v.id === recipeForm.versionId) || null : null;
  const formDevice = state.deviceCatalog.find((d) => d.vendor === recipeForm.vendor && d.model === recipeForm.chipModel) || null;
  const formEngineOk = !!(formDevice && formDevice.engines.includes(recipeForm.engine));

  const mixedNodeTotal = (parseIntField(recipeForm.mixed.nodesPerUnit) ?? 0) * (parseIntField(recipeForm.mixed.replicas) ?? 0);
  const mixedCardTotal = mixedNodeTotal * (parseIntField(recipeForm.mixed.cardsPerNode) ?? 0);
  const pdPTotal = (parseIntField(recipeForm.pd.prefill.nodesPerUnit) ?? 0) * (parseIntField(recipeForm.pd.prefill.replicas) ?? 0);
  const pdDTotal = (parseIntField(recipeForm.pd.decode.nodesPerUnit) ?? 0) * (parseIntField(recipeForm.pd.decode.replicas) ?? 0);
  const pdCardTotal = pdPTotal * (parseIntField(recipeForm.pd.prefill.cardsPerNode) ?? 0)
    + pdDTotal * (parseIntField(recipeForm.pd.decode.cardsPerNode) ?? 0);

  const formContextNum = Number(recipeForm.maxContext);
  let formContextError = '';
  if (recipeForm.maxContext.trim() === '' || !Number.isInteger(formContextNum) || formContextNum <= 0) {
    formContextError = '最大上下文须为正整数';
  } else if (formModel && formContextNum > formModel.maxContext) {
    formContextError = `最大上下文 ${fmtInt(formContextNum)} 超出模型「${formModel.name}」上限 ${fmtInt(formModel.maxContext)} Token`;
  }
  const formGpuNum = Number(recipeForm.gpuMemUtil);
  const formGpuError = recipeForm.gpuMemUtil.trim() === '' || !Number.isFinite(formGpuNum) || formGpuNum <= 0 || formGpuNum > 1
    ? '显存使用比例须在 0–1 之间（如 0.9 表示 90%）'
    : '';

  function updateRole(kind: 'mixed' | 'prefill' | 'decode', field: keyof RoleFields, value: string) {
    setRecipeForm((prev) => {
      if (kind === 'mixed') return { ...prev, mixed: { ...prev.mixed, [field]: value } };
      return { ...prev, pd: { ...prev.pd, [kind]: { ...prev.pd[kind], [field]: value } } };
    });
  }

  function changeModel(modelId: string) {
    const model = state.models.find((m) => m.id === modelId);
    setRecipeForm((prev) => {
      let versionId = '';
      if (model) {
        const keep = model.versions.find((v) => v.id === prev.versionId);
        const picked = keep || model.versions.find((v) => v.status === 'valid') || model.versions[0];
        versionId = picked?.id || '';
      }
      let maxContext = prev.maxContext;
      if (model) {
        const n = Number(prev.maxContext);
        if (Number.isFinite(n) && n > model.maxContext) maxContext = String(model.maxContext);
      }
      return { ...prev, modelId, versionId, maxContext };
    });
  }

  function changeDevice(value: string) {
    const [vendor, chipModel] = value.split('|');
    const spec = state.deviceCatalog.find((d) => d.vendor === vendor && d.model === chipModel);
    if (!spec) return;
    const engineOkNow = spec.engines.includes(recipeForm.engine);
    setRecipeForm((prev) => {
      const engineOk = spec.engines.includes(prev.engine);
      const nextEngine = engineOk ? prev.engine : spec.engines[0];
      return {
        ...prev,
        vendor: spec.vendor,
        chipModel: spec.model,
        engine: nextEngine,
        imageRef: engineOk ? prev.imageRef : `mock://images/${nextEngine.toLowerCase()}-demo`,
      };
    });
    if (engineOkNow) {
      setEnvNotice(`已切换机型为 ${spec.chipLabel}，当前引擎 ${recipeForm.engine} 仍兼容；请确认镜像引用与引擎版本适配。`);
    } else {
      setEnvNotice(`已切换机型为 ${spec.chipLabel}，原引擎 ${recipeForm.engine} 不兼容，已重置为 ${spec.engines[0]}；请重选兼容环境与镜像。`);
    }
  }

  function fillRecipeSample() {
    const ex = state.formExamples.recipe as Record<string, unknown>;
    const tplId = String(ex.templateId || 'TPL-R01');
    const tpl = state.recipeTemplates.find((t) => t.id === tplId) || state.recipeTemplates[0];
    setRecipeForm((prev) => {
      const model = state.models.find((m) => m.id === prev.modelId) || state.models[0] || null;
      let versionId = prev.versionId;
      if (model && !model.versions.some((v) => v.id === versionId)) {
        versionId = (model.versions.find((v) => v.status === 'valid') || model.versions[0])?.id || '';
      }
      const cards = tpl?.roleSpec.mixed?.cardsPerNode || 8;
      const maxCtx = Math.min(Number(ex.maxContext ?? tpl?.inference.maxContext ?? 32768) || 32768, model?.maxContext ?? 32768);
      return {
        ...prev,
        name: String(ex.name ?? 'Qwen3-32B H800 混合 v1'),
        modelId: model?.id || prev.modelId,
        versionId,
        description: tpl?.description || '示例配方（预置模板参数适配）',
        vendor: tpl?.vendor || prev.vendor,
        chipModel: tpl?.chipModel || prev.chipModel,
        engine: String(ex.engine || tpl?.engine || prev.engine),
        engineVersion: tpl?.engineVersion || prev.engineVersion,
        imageRef: tpl?.imageRef || prev.imageRef,
        topology: tpl?.topology || 'mixed',
        mixed: tpl?.roleSpec.mixed ? {
          nodesPerUnit: String(tpl.roleSpec.mixed.nodesPerUnit),
          cardsPerNode: String(tpl.roleSpec.mixed.cardsPerNode),
          tp: String(tpl.roleSpec.mixed.tp),
          pp: String(tpl.roleSpec.mixed.pp),
          dp: String(tpl.roleSpec.mixed.dp),
          replicas: String(tpl.roleSpec.mixed.replicas),
        } : defaultRoleFields(cards),
        pd: tpl?.roleSpec.pd ? {
          prefill: {
            nodesPerUnit: String(tpl.roleSpec.pd.prefill.nodesPerUnit),
            cardsPerNode: String(tpl.roleSpec.pd.prefill.cardsPerNode),
            tp: String(tpl.roleSpec.pd.prefill.tp),
            pp: String(tpl.roleSpec.pd.prefill.pp),
            dp: String(tpl.roleSpec.pd.prefill.dp),
            replicas: String(tpl.roleSpec.pd.prefill.replicas),
          },
          decode: {
            nodesPerUnit: String(tpl.roleSpec.pd.decode.nodesPerUnit),
            cardsPerNode: String(tpl.roleSpec.pd.decode.cardsPerNode),
            tp: String(tpl.roleSpec.pd.decode.tp),
            pp: String(tpl.roleSpec.pd.decode.pp),
            dp: String(tpl.roleSpec.pd.decode.dp),
            replicas: String(tpl.roleSpec.pd.decode.replicas),
          },
          kvSupportedUnits: String(tpl.roleSpec.pd.kvSupportedUnits),
          interconnect: prev.pd.interconnect,
        } : prev.pd,
        precision: String(ex.precision || tpl?.inference.precision || 'BF16'),
        maxConcurrency: String(ex.maxConcurrency ?? tpl?.inference.maxConcurrency ?? 256),
        maxContext: String(maxCtx),
        kvCache: tpl?.inference.kvCache || 'paged',
        gpuMemUtil: String(tpl?.inference.gpuMemUtil ?? 0.9),
      };
    });
    setFormError('');
    setEnvNotice('');
  }

  function validateRecipeForm(): string[] {
    const errs: string[] = [];
    if (!recipeForm.name.trim()) errs.push('请填写配方名称');
    if (!formModel) errs.push('请选择模型');
    if (!formVersion) errs.push('请选择模型版本');
    if (!formDevice) errs.push('请选择厂商及机型');
    else if (!formDevice.engines.includes(recipeForm.engine)) {
      errs.push(`引擎 ${recipeForm.engine} 与机型 ${formDevice.chipLabel} 不兼容（可选：${formDevice.engines.join('/')}）`);
    }
    if (recipeForm.topology === 'mixed') {
      for (const f of ROLE_FIELD_META) {
        if (parseIntField(recipeForm.mixed[f.key]) === null) errs.push(`混合角色「${f.label}」须为正整数`);
      }
    } else {
      for (const f of ROLE_FIELD_META) {
        if (parseIntField(recipeForm.pd.prefill[f.key]) === null) errs.push(`Prefill「${f.label}」须为正整数`);
        if (parseIntField(recipeForm.pd.decode[f.key]) === null) errs.push(`Decode「${f.label}」须为正整数`);
      }
      if (parseIntField(recipeForm.pd.kvSupportedUnits) === null) errs.push('KV 可支撑组数须为正整数');
    }
    if (!recipeForm.precision.trim()) errs.push('请选择精度');
    if (parseIntField(recipeForm.maxConcurrency) === null) errs.push('最大并发须为正整数');
    if (formContextError) errs.push(formContextError);
    if (!recipeForm.kvCache.trim()) errs.push('请选择 KV 缓存策略');
    if (formGpuError) errs.push(formGpuError);
    return errs;
  }

  async function submitNewRecipe() {
    const errs = validateRecipeForm();
    if (errs.length) {
      setFormError(errs.join('；'));
      notify('请先修正配方表单中的错误', 'err');
      return;
    }
    if (!formModel || !formVersion || !formDevice) return;
    setFormError('');
    const ri = (v: string) => parseIntField(v) as number;
    const roleSpec: RecipeRecord['roleSpec'] = recipeForm.topology === 'mixed' ? {
      mixed: {
        nodesPerUnit: ri(recipeForm.mixed.nodesPerUnit),
        cardsPerNode: ri(recipeForm.mixed.cardsPerNode),
        tp: ri(recipeForm.mixed.tp),
        pp: ri(recipeForm.mixed.pp),
        dp: ri(recipeForm.mixed.dp),
        replicas: ri(recipeForm.mixed.replicas),
      },
    } : {
      pd: {
        prefill: {
          nodesPerUnit: ri(recipeForm.pd.prefill.nodesPerUnit),
          cardsPerNode: ri(recipeForm.pd.prefill.cardsPerNode),
          tp: ri(recipeForm.pd.prefill.tp),
          pp: ri(recipeForm.pd.prefill.pp),
          dp: ri(recipeForm.pd.prefill.dp),
          replicas: ri(recipeForm.pd.prefill.replicas),
        },
        decode: {
          nodesPerUnit: ri(recipeForm.pd.decode.nodesPerUnit),
          cardsPerNode: ri(recipeForm.pd.decode.cardsPerNode),
          tp: ri(recipeForm.pd.decode.tp),
          pp: ri(recipeForm.pd.decode.pp),
          dp: ri(recipeForm.pd.decode.dp),
          replicas: ri(recipeForm.pd.decode.replicas),
        },
        kvSupportedUnits: ri(recipeForm.pd.kvSupportedUnits),
      },
    };
    let description = recipeForm.description.trim();
    if (recipeForm.topology === 'pd' && recipeForm.pd.interconnect.trim()) {
      description = `${description ? `${description}\n` : ''}互联要求：${recipeForm.pd.interconnect.trim()}`;
    }
    const res = await run('create-recipe', () => {
      ensureModelSeq();
      return actions.createRecipe({
        name: recipeForm.name.trim(),
        modelId: formModel.id,
        versionId: formVersion.id,
        vendor: formDevice.vendor,
        chipModel: formDevice.model,
        engine: recipeForm.engine,
        engineVersion: recipeForm.engineVersion.trim() || '1.0.0',
        imageRef: recipeForm.imageRef.trim(),
        topology: recipeForm.topology,
        roleSpec,
        inference: {
          precision: recipeForm.precision,
          maxConcurrency: ri(recipeForm.maxConcurrency),
          maxContext: ri(recipeForm.maxContext),
          kvCache: recipeForm.kvCache,
          gpuMemUtil: Number(recipeForm.gpuMemUtil),
        },
        description,
      });
    });
    if (!res) return;
    if (!res.ok) {
      setFormError(res.error || '保存配方失败');
      notify(res.error || '保存配方失败', 'err');
      return;
    }
    const created = res.data as RecipeRecord;
    setNewRecipeOpen(false);
    setSelectedRecipeId(created.id);
    clearQueryKeys(['action', 'modelId', 'versionId']);
    const versionWarn = formVersion.status !== 'valid'
      ? `模型版本 ${formVersion.version} 当前状态为“${modelVersionStatusLabel(formVersion.status)}”，可保存草稿但暂不能提交评测；`
      : '';
    setDetailNote({
      tone: 'ok',
      msg: `已保存配方 ${created.id} ${created.name}（草稿，无基线）。${versionWarn}投产前需在 P08 录入并发布该配方版本的 QA 基线。`,
    });
    notify(`已保存配方 ${created.id} 为草稿`, 'ok');
  }

  /* ---------- 复制（模板 / 已有配方） ---------- */

  const validOpts = validVersions(state);

  function openCopyTemplate(templateId: string) {
    const pick = validOpts.find((o) => o.model.id === 'M01') || validOpts[0];
    setCopyTarget({ mode: 'template', templateId });
    setCopyModelId(pick?.model.id || '');
    setCopyVersionId(pick?.version.id || '');
    setCopyName('');
    setCopyError(validOpts.length ? '' : '暂无已通过校验（可用）的模型版本，请先在 P06 登记模型并完成模拟校验。');
  }

  function openCopyRecipe(recipeId: string) {
    const src = state.recipes.find((r) => r.id === recipeId);
    let pick = src ? validOpts.find((o) => o.model.id === src.modelId && o.version.id === src.versionId) : undefined;
    if (!pick && src) pick = validOpts.find((o) => o.model.id === src.modelId);
    if (!pick) pick = validOpts.find((o) => o.model.id === 'M01') || validOpts[0];
    setCopyTarget({ mode: 'recipe', recipeId });
    setCopyModelId(pick?.model.id || '');
    setCopyVersionId(pick?.version.id || '');
    setCopyName('');
    setCopyError(validOpts.length ? '' : '暂无已通过校验（可用）的模型版本，请先在 P06 登记模型并完成模拟校验。');
  }

  function copyModelOptions() {
    const ids = Array.from(new Set(validOpts.map((o) => o.model.id)));
    return ids.map((id) => {
      const m = state.models.find((x) => x.id === id);
      return { id, label: `${id}${m ? ` · ${m.name}` : ''}` };
    });
  }

  const copyVersionOptions = validOpts.filter((o) => o.model.id === copyModelId);

  async function submitCopy() {
    if (!copyTarget) return;
    if (!validOpts.some((o) => o.model.id === copyModelId && o.version.id === copyVersionId)) {
      setCopyError('请选择已通过校验（可用）的模型版本；未校验版本请先到 P06 完成校验。');
      return;
    }
    setCopyError('');
    const target = copyTarget;
    const res = await run('copy-recipe', () => {
      ensureModelSeq();
      return target.mode === 'template'
        ? actions.createRecipeFromTemplate({
          templateId: target.templateId, modelId: copyModelId, versionId: copyVersionId, name: copyName.trim() || undefined,
        })
        : actions.copyRecipe({
          recipeId: target.recipeId, modelId: copyModelId, versionId: copyVersionId, name: copyName.trim() || undefined,
        });
    });
    if (!res) return;
    if (!res.ok) {
      setCopyError(res.error || '复制失败');
      notify(res.error || '复制失败', 'err');
      return;
    }
    const created = res.data as RecipeRecord;
    setCopyTarget(null);
    setSelectedRecipeId(created.id);
    setDetailNote({
      tone: 'ok',
      msg: `已复制生成新配方 ${created.id} ${created.name}（${created.status === 'pending_eval' ? '待评测' : '草稿'}，无基线）。参数需独立录入并发布 QA 基线后方可投产。`,
    });
    setCopyDiff({
      newId: created.id,
      mode: target.mode,
      recipeId: target.mode === 'recipe' ? target.recipeId : undefined,
      templateId: target.mode === 'template' ? target.templateId : undefined,
    });
    notify(`已复制生成配方 ${created.id}（无基线，需独立 QA）`, 'ok');
  }

  const copyDiffData = useMemo(() => {
    if (!copyDiff) return null;
    const newR = state.recipes.find((r) => r.id === copyDiff.newId);
    if (!newR) return null;
    let ref: RecipeRecord | undefined;
    if (copyDiff.mode === 'recipe' && copyDiff.recipeId) {
      ref = state.recipes.find((r) => r.id === copyDiff.recipeId);
    }
    if (copyDiff.mode === 'template' && copyDiff.templateId) {
      ref = state.recipes.find((r) => r.source === 'preset' && r.templateId === copyDiff.templateId);
    }
    if (ref) {
      const rawRows = selectors.compareRecipes(state, newR.id, ref.id);
      const rows: DiffRow[] = rawRows.map((row) => ({ field: row.field, label: row.label, a: row.b, b: row.a, diff: row.diff }));
      return {
        rows,
        colA: `原版 ${ref.id} ${ref.name}`,
        colB: `新配方 ${newR.id} ${newR.name}`,
        noteRef: `compareRecipes(${newR.id}, ${ref.id}) 并排对比`,
      };
    }
    if (copyDiff.mode === 'template') {
      return {
        rows: buildTemplateDiffRows(state, copyDiff.templateId, newR),
        colA: `预置模板 ${copyDiff.templateId || ''}`,
        colB: `新配方 ${newR.id} ${newR.name}`,
        noteRef: '模板参数 vs 复制后的新配方（模型版本与上下文按所选模型适配）',
      };
    }
    return { rows: [], colA: '', colB: `新配方 ${newR.id} ${newR.name}`, noteRef: '' };
  }, [copyDiff, state, selectors]);

  /* ---------- 比较 ---------- */

  function openCompare() {
    const ids = state.recipes.map((r) => r.id);
    const a = selectedRecipeId && ids.includes(selectedRecipeId) ? selectedRecipeId : (ids[0] || '');
    const b = ids.find((x) => x !== a) || ids[1] || '';
    setCompareA(a);
    setCompareB(b);
    setCompareOpen(true);
  }

  const compareRows = compareA && compareB && compareA !== compareB
    ? selectors.compareRecipes(state, compareA, compareB)
    : [];

  /* ---------- 配方操作（评测 / 发布 / 停用 / 改版） ---------- */

  async function submitEval(r: RecipeRecord) {
    const res = await run('submit-eval', () => actions.submitRecipeEval({ recipeId: r.id }));
    if (!res) return;
    if (!res.ok) {
      setDetailNote({ tone: 'err', msg: res.error || '提交评测失败' });
      notify(res.error || '提交评测失败', 'err');
      return;
    }
    setDetailNote({ tone: 'ok', msg: `已提交评测：${r.id} 状态为待评测。可点击“模拟评测通过”推进（可选）；发布投产前仍需在 P08 发布 QA 基线。` });
    notify('已提交配方评测', 'ok');
  }

  async function approveEval(r: RecipeRecord) {
    const res = await run('approve-eval', () => actions.approveRecipe({ recipeId: r.id }));
    if (!res) return;
    if (!res.ok) {
      setDetailNote({ tone: 'err', msg: res.error || '模拟评测通过失败' });
      notify(res.error || '模拟评测通过失败', 'err');
      return;
    }
    setDetailNote({ tone: 'ok', msg: `模拟评测通过：${r.id} 状态为已通过。仍需在 P08 录入并发布 QA 基线后才能发布投产。` });
    notify('模拟评测通过', 'ok');
  }

  async function publishRecipeAction(r: RecipeRecord) {
    const res = await run('publish-recipe', () => actions.publishRecipe({ recipeId: r.id }));
    if (!res) return;
    if (!res.ok) {
      setDetailNote({ tone: 'err', msg: res.error || '发布配方失败' });
      notify(res.error || '发布配方失败', 'err');
      return;
    }
    const eff = effectiveBaselineFor(state, r.id, r.version);
    setDetailNote({
      tone: 'ok',
      msg: `配方 ${r.id} 已发布（有效基线 ${eff?.code || r.baselineId || '—'}），可在 P11 创建产线时选择。`,
    });
    notify(`配方 ${r.id} 已发布，可供 P11 选择`, 'ok');
  }

  async function confirmDisableRecipe() {
    if (!confirmDisableRecipeId) return;
    const r = state.recipes.find((x) => x.id === confirmDisableRecipeId);
    if (!r) { setConfirmDisableRecipeId(null); return; }
    const res = await run('disable-recipe', () => actions.disableRecipe({ recipeId: r.id }));
    setConfirmDisableRecipeId(null);
    if (!res) return;
    if (!res.ok) {
      setDetailNote({ tone: 'err', msg: res.error || '停用配方失败' });
      notify(res.error || '停用配方失败', 'err');
      return;
    }
    const affected = linesForRecipe(state, r.id).filter((l) => l.status === 'running').map((l) => l.id);
    setDetailNote({
      tone: 'ok',
      msg: `配方 ${r.id} 已停用。${affected.length ? `运行中产线 ${affected.join('、')} 失去资格、可用产能扣减；` : ''}已投产产线保留投产快照，恢复请改版/复制并重新发布。`,
    });
    notify(`配方 ${r.id} 已停用`, 'ok');
  }

  async function confirmReviseRecipe() {
    if (!confirmReviseRecipeId) return;
    const srcId = confirmReviseRecipeId;
    const res = await run('revise-recipe', () => {
      ensureModelSeq();
      return actions.reviseRecipe({ recipeId: srcId });
    });
    setConfirmReviseRecipeId(null);
    if (!res) return;
    if (!res.ok) {
      setDetailNote({ tone: 'err', msg: res.error || '配方改版失败' });
      notify(res.error || '配方改版失败', 'err');
      return;
    }
    const created = res.data as RecipeRecord;
    setSelectedRecipeId(created.id);
    setDetailNote({
      tone: 'ok',
      msg: `已生成改版配方 ${created.id} ${created.name}（v${created.version}，草稿，无基线）。新配方版本需在 P08 重新录入并发布 QA 基线后方可投产。`,
    });
    notify(`已生成改版配方 ${created.id} v${created.version}，需重新录 QA`, 'ok');
  }

  /* ---------- 详情派生限制 ---------- */

  const runningLines = selectedRecipe ? selectedLines.filter((l) => l.status === 'running').map((l) => l.id) : [];

  let submitEvalBlock = '';
  let approveBlock = '';
  let publishBlock = '';
  let disableBlock = '';
  if (selectedRecipe) {
    if (selectedRecipe.status === 'published') submitEvalBlock = '配方已发布，修改请使用“改版”生成新版本';
    else if (selectedRecipe.status === 'disabled') submitEvalBlock = '配方已停用，请复制或改版为新配方';
    else if (selectedRecipe.status === 'pending_eval') submitEvalBlock = '已提交评测，待评测；可点击“模拟评测通过”';
    else if (selectedVersion?.status !== 'valid') submitEvalBlock = '模型版本未通过校验，不能提交评测；请先在 P06 完成校验';
    else if (!selectedEngineOk) submitEvalBlock = '配方环境不兼容：机型与引擎不匹配';

    if (selectedRecipe.status === 'pending_eval') approveBlock = '';
    else if (selectedRecipe.status === 'draft') approveBlock = '需先提交评测';
    else if (selectedRecipe.status === 'approved') approveBlock = '已完成模拟评测通过';
    else approveBlock = '仅待评测配方可执行模拟评测通过';

    if (selectedRecipe.status === 'published') publishBlock = '已发布';
    else if (selectedRecipe.status === 'disabled') publishBlock = '配方已停用，不能发布';
    else if (!selectedEffective) publishBlock = '无有效基线，禁止发布。需先在 P08 录入并发布该配方版本的 QA 基线。';

    if (selectedRecipe.status === 'disabled') disableBlock = '配方已停用。';
  }

  const disableTarget = confirmDisableRecipeId ? state.recipes.find((r) => r.id === confirmDisableRecipeId) : null;
  const disableTargetLines = disableTarget ? linesForRecipe(state, disableTarget.id) : [];
  const reviseTarget = confirmReviseRecipeId ? state.recipes.find((r) => r.id === confirmReviseRecipeId) : null;
  const reviseTargetLines = reviseTarget ? linesForRecipe(state, reviseTarget.id) : [];

  const copyTemplate = copyTarget?.mode === 'template'
    ? state.recipeTemplates.find((t) => t.id === copyTarget.templateId)
    : undefined;
  const copySourceRecipe = copyTarget?.mode === 'recipe'
    ? state.recipes.find((r) => r.id === copyTarget.recipeId)
    : undefined;

  const siblings = selectedRecipe
    ? state.recipes.filter((r) => r.modelId === selectedRecipe.modelId && r.chipModel === selectedRecipe.chipModel && r.engine === selectedRecipe.engine)
    : [];

  return (
    <div className="v3-page" data-testid="page-P07">
      <PageHeader
        title="生产配方"
        subtitle={<span>P07 · 预置/自定义配方，按机型/引擎/拓扑组织部署规格；无有效 QA 基线不可发布，复制参数后需独立 QA。</span>}
        actions={(
          <>
            <button
              className="v3-btn"
              data-testid="btn-compare-recipes"
              disabled={state.recipes.length < 2}
              title={state.recipes.length < 2 ? '至少需要两条配方才能比较' : '选择两条配方比较参数差异'}
              onClick={openCompare}
            >
              <Icon name="swap" size={15} />比较配方
            </button>
            <button className="v3-btn primary" data-testid="btn-new-recipe" onClick={() => openNewRecipe()}>
              <Icon name="plus" size={15} />新建配方
            </button>
          </>
        )}
      />

      <div className="v3-card">
        <div className="v3-card-h">
          <div className="v3-card-title">配方列表</div>
          <div className="v3-card-desc">共 {state.recipes.length} 条配方 · 当前显示 {filteredRecipes.length} 条</div>
        </div>
        <div className="v3-card-b">
          <FilterBar
            actions={<button className="v3-btn ghost sm" disabled={!hasFilters} onClick={clearFilters}>清除筛选</button>}
          >
            <input
              className="v3-input"
              style={{ minWidth: 190 }}
              placeholder="搜索配方名称 / ID / 模型"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="搜索配方"
            />
            <select className="v3-select" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} aria-label="来源">
              <option value="">全部来源</option>
              <option value="preset">预置</option>
              <option value="custom">自定义</option>
            </select>
            <select className="v3-select" value={modelFilter} onChange={(e) => setModelFilter(e.target.value)} aria-label="模型">
              <option value="">全部模型</option>
              {state.models.map((m) => <option key={m.id} value={m.id}>{m.id} · {m.name}</option>)}
            </select>
            <select className="v3-select" value={chipFilter} onChange={(e) => setChipFilter(e.target.value)} aria-label="机型">
              <option value="">全部机型</option>
              {chips.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select className="v3-select" value={engineFilter} onChange={(e) => setEngineFilter(e.target.value)} aria-label="引擎">
              <option value="">全部引擎</option>
              {engines.map((e) => <option key={e} value={e}>{e}</option>)}
            </select>
            <select className="v3-select" value={topoFilter} onChange={(e) => setTopoFilter(e.target.value)} aria-label="拓扑">
              <option value="">全部拓扑</option>
              <option value="mixed">PD 混合</option>
              <option value="pd">PD 分离</option>
            </select>
            <select className="v3-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="状态">
              <option value="">全部状态</option>
              <option value="draft">草稿</option>
              <option value="pending_eval">待评测</option>
              <option value="approved">已通过</option>
              <option value="published">已发布</option>
              <option value="disabled">已停用</option>
            </select>
          </FilterBar>

          {state.recipes.length === 0 ? (
            <EmptyState
              icon="flask"
              title="尚未创建生产配方"
              desc={(
                <span>
                  可先在 <strong>P06 模型仓库</strong> 登记模型并校验权重版本，再点击“新建配方”录入自定义配置；
                  <br />也可从下方预置模板（R01 / R04）复制为新配方（复制后需独立录入并发布 QA 基线）。
                </span>
              )}
              action={(
                <div className="m-actions">
                  <button className="v3-btn" onClick={() => navigate('/models/repository')}>去 P06 模型仓库</button>
                  <button className="v3-btn primary" onClick={() => openNewRecipe()}>新建自定义配方</button>
                </div>
              )}
            />
          ) : filteredRecipes.length === 0 ? (
            <EmptyState
              icon="search"
              title="没有符合筛选条件的配方"
              desc="可清除筛选条件查看全部配方。"
              action={<button className="v3-btn" onClick={clearFilters}>清除筛选</button>}
            />
          ) : (
            <div className="v3-table-wrap">
              <table className="v3-table">
                <thead>
                  <tr>
                    <th>配方</th>
                    <th className="num">版本</th>
                    <th>来源</th>
                    <th>模型版本</th>
                    <th>机型</th>
                    <th>引擎</th>
                    <th>拓扑</th>
                    <th>状态</th>
                    <th>有效基线</th>
                    <th>在用产线</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRecipes.map((r) => {
                    const eff = effectiveBaselineFor(state, r.id, r.version);
                    const lines = linesForRecipe(state, r.id);
                    return (
                      <tr key={r.id} className="m-row-click" data-testid={`recipe-row-${r.id}`} onClick={() => openRecipe(r.id)}>
                        <td>
                          <div className="v3-strong">{r.name} <span className="m-tag-muted">· {r.id}</span></div>
                          {r.description && <div className="v3-small v3-text-2">{r.description.split('\n')[0]}</div>}
                        </td>
                        <td className="num">v{r.version}</td>
                        <td><Tag tone={r.source === 'preset' ? 'brand' : 'ghost'}>{recipeSourceLabel(r)}</Tag></td>
                        <td>{recipeModelLabel(state, r)}</td>
                        <td>{r.chipLabel}</td>
                        <td>{r.engine}</td>
                        <td>{topologyLabel(r.topology)}</td>
                        <td><RecipeStatusTag status={r.status} /></td>
                        <td>{eff ? <Tag tone="ok">{eff.code}</Tag> : (r.baselineId ? <Tag tone="ghost">{r.baselineId}</Tag> : <span className="v3-muted">无</span>)}</td>
                        <td>{lines.length ? lines.map((l) => l.id).join('、') : <span className="v3-muted">—</span>}</td>
                        <td>
                          <button className="v3-btn ghost sm" onClick={(e) => { e.stopPropagation(); openRecipe(r.id); }}>查看详情</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="v3-card">
        <div className="v3-card-h">
          <div className="v3-card-title">预置模板库</div>
          <div className="v3-card-desc">预置模板在从零建厂场景也可用；复制将生成新的自定义配方（无基线，需独立 QA）。</div>
        </div>
        <div className="v3-card-b">
          {state.recipeTemplates.length === 0 ? (
            <EmptyState icon="flask" title="暂无预置模板" desc="当前场景未提供预置模板。" />
          ) : state.recipeTemplates.map((tpl) => {
            const shortId = tpl.id.replace(/^TPL-/, '');
            const reco = tpl.recommendedBaseline;
            return (
              <div key={tpl.id} className="m-template-card" data-testid={`template-row-${tpl.id}`}>
                <div className="m-row-between">
                  <div>
                    <div className="m-tpl-title">
                      <span>{shortId} 模板</span>
                      <span className="m-tag-muted">{tpl.name}</span>
                      <Tag tone="brand">预置</Tag>
                    </div>
                    <div className="m-tpl-meta">
                      机型 {tpl.chipLabel}（{tpl.vendor}） · 引擎 {tpl.engine} {tpl.engineVersion} · 拓扑 {topologyLabel(tpl.topology)} · 镜像 <span className="m-mono">{tpl.imageRef}</span>
                    </div>
                    <div className="m-tpl-desc">{tpl.description}</div>
                    {reco && (
                      <div className="m-tpl-desc">
                        模板推荐基线（仅参考，需独立录入并发布）：{fmtScale(reco.testScale)} · 输入 {fmtInt(reco.inputThroughput)} Token/s · 命中率 {fmtPercentRaw(reco.hitRatePct)} · 输出 {fmtInt(reco.outputThroughput)} Token/s
                      </div>
                    )}
                  </div>
                  <div className="m-actions">
                    <button
                      className="v3-btn sm primary"
                      data-testid={`btn-copy-template-${shortId}`}
                      onClick={() => openCopyTemplate(tpl.id)}
                    >复制为新配方</button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 新建自定义配方抽屉 */}
      <Drawer
        open={newRecipeOpen}
        title="新建自定义配方"
        subtitle="分区填写：基础 → 环境 → 角色 → 推理；保存为草稿，投产前需通过评测并在 P08 发布 QA 基线。"
        onClose={closeNewRecipe}
        width={720}
        testId="recipe-form"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={closeNewRecipe} disabled={busyKey === 'create-recipe'}>取消</button>
            <LoadingButton busy={busyKey === 'create-recipe'} onClick={() => void submitNewRecipe()} data-testid="btn-save-recipe-draft">保存草稿</LoadingButton>
          </>
        )}
      >
        {formError && <AlertBar tone="err"><span data-testid="recipe-form-error">{formError}</span></AlertBar>}

        <DrawerSection
          title="基础"
          desc="配方名称、模型与版本；版本未通过校验也可保存草稿，但提交评测前需先在 P06 校验通过。"
          actions={<button className="v3-btn ghost sm" onClick={fillRecipeSample}>一键填入样例</button>}
        >
          {state.models.length === 0 && (
            <AlertBar tone="warn">
              尚未登记任何模型，请先前往 <button className="v3-link" onClick={() => { closeNewRecipe(); navigate('/models/repository'); }}>P06 模型仓库</button> 登记模型与权重版本。
            </AlertBar>
          )}
          <div className="v3-form-grid">
            <div className="v3-field">
              <label className="v3-label">配方名称<span className="req">*</span></label>
              <input
                className="v3-input"
                name="recipeName"
                placeholder="如 Qwen3-32B H800 混合 v1"
                value={recipeForm.name}
                onChange={(e) => setRecipeForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div className="v3-field">
              <label className="v3-label">模型<span className="req">*</span></label>
              <select
                className="v3-select"
                name="modelId"
                value={recipeForm.modelId}
                onChange={(e) => changeModel(e.target.value)}
              >
                <option value="">请选择模型</option>
                {state.models.map((m) => (
                  <option key={m.id} value={m.id}>{m.id} · {m.name}（上限 {fmtInt(m.maxContext)}）</option>
                ))}
              </select>
            </div>
            <div className="v3-field">
              <label className="v3-label">模型版本<span className="req">*</span></label>
              <select
                className="v3-select"
                name="versionId"
                value={recipeForm.versionId}
                onChange={(e) => setRecipeForm((f) => ({ ...f, versionId: e.target.value }))}
                disabled={!formModel}
              >
                <option value="">{formModel ? (formModel.versions.length ? '请选择版本' : '该模型暂无版本') : '请先选择模型'}</option>
                {formModel?.versions.map((v) => (
                  <option key={v.id} value={v.id}>{v.version} · {modelVersionStatusLabel(v.status)}</option>
                ))}
              </select>
            </div>
            <div className="v3-field">
              <label className="v3-label">版本状态</label>
              <div className="m-row" style={{ minHeight: 36 }}>
                {formVersion ? <span data-testid="recipe-form-version-status"><span className="m-mono">{formVersion.version}</span> · {modelVersionStatusLabel(formVersion.status)}</span> : <span className="v3-muted">未选择</span>}
              </div>
            </div>
            <div className="v3-field full">
              <label className="v3-label">说明</label>
              <textarea
                className="v3-textarea"
                name="description"
                placeholder="可选：配方用途、适配说明等"
                value={recipeForm.description}
                onChange={(e) => setRecipeForm((f) => ({ ...f, description: e.target.value }))}
              />
            </div>
          </div>
          {formVersion && formVersion.status !== 'valid' && (
            <AlertBar tone="warn">
              所选模型版本 {formVersion.version} 当前状态为“{modelVersionStatusLabel(formVersion.status)}”。可保存草稿，但不能提交评测/发布；请先在 P06 完成模拟校验。
            </AlertBar>
          )}
          {formVersion && formVersion.status === 'valid' && (
            <AlertBar tone="ok">模型版本 {formVersion.version} 已通过校验（可用），提交评测时将校验引擎与机型兼容性。</AlertBar>
          )}
        </DrawerSection>

        <DrawerSection title="环境" desc="厂商及机型、引擎与版本、镜像引用；切换机型后会校验引擎兼容性并提示重选兼容环境。">
          <div className="v3-form-grid">
            <div className="v3-field">
              <label className="v3-label">厂商 / 机型<span className="req">*</span></label>
              <select
                className="v3-select"
                name="device"
                value={formDevice ? `${formDevice.vendor}|${formDevice.model}` : ''}
                onChange={(e) => changeDevice(e.target.value)}
              >
                <option value="">请选择机型</option>
                {state.deviceCatalog.map((d) => (
                  <option key={`${d.vendor}|${d.model}`} value={`${d.vendor}|${d.model}`}>
                    {d.vendor} · {d.model}（{d.chipLabel}，{d.cards} 卡/台）
                  </option>
                ))}
              </select>
            </div>
            <div className="v3-field">
              <label className="v3-label">引擎<span className="req">*</span></label>
              <select
                className="v3-select"
                name="engine"
                value={recipeForm.engine}
                onChange={(e) => {
                  const next = e.target.value;
                  setRecipeForm((f) => ({ ...f, engine: next }));
                  setEnvNotice(`已选择引擎 ${next}；请确认引擎版本与镜像引用适配 ${formDevice?.chipLabel || '当前机型'}。`);
                }}
              >
                {(formDevice?.engines || []).map((eng) => <option key={eng} value={eng}>{eng}</option>)}
                {formDevice && !formDevice.engines.includes(recipeForm.engine) && (
                  <option value={recipeForm.engine}>{recipeForm.engine}（不兼容）</option>
                )}
              </select>
              {formDevice && !formEngineOk && (
                <div className="v3-error-text">引擎 {recipeForm.engine} 与机型 {formDevice.chipLabel} 不兼容，可选：{formDevice.engines.join(' / ')}</div>
              )}
            </div>
            <div className="v3-field">
              <label className="v3-label">引擎版本</label>
              <input
                className="v3-input"
                name="engineVersion"
                placeholder="如 0.6.3"
                value={recipeForm.engineVersion}
                onChange={(e) => setRecipeForm((f) => ({ ...f, engineVersion: e.target.value }))}
              />
            </div>
            <div className="v3-field">
              <label className="v3-label">镜像引用</label>
              <input
                className="v3-input m-mono"
                name="imageRef"
                placeholder="mock://images/vllm-demo"
                value={recipeForm.imageRef}
                onChange={(e) => setRecipeForm((f) => ({ ...f, imageRef: e.target.value }))}
              />
            </div>
          </div>
          {envNotice && <div className="m-msg warn">{envNotice}</div>}
        </DrawerSection>

        <DrawerSection title="角色" desc="混合填一组；PD 分离分别填 P/D 节点规格、TP/PP/DP、副本数、KV 可支撑组数与互联要求，并实时预览整机总数。">
          <div className="v3-seg" style={{ maxWidth: 360 }}>
            <button
              type="button"
              className={`v3-seg-btn ${recipeForm.topology === 'mixed' ? 'active' : ''}`}
              onClick={() => setRecipeForm((f) => ({ ...f, topology: 'mixed' }))}
            >混合部署</button>
            <button
              type="button"
              className={`v3-seg-btn ${recipeForm.topology === 'pd' ? 'active' : ''}`}
              onClick={() => setRecipeForm((f) => ({ ...f, topology: 'pd' }))}
            >PD 分离</button>
          </div>

          {recipeForm.topology === 'mixed' ? (
            <div className="m-role-group">
              <div className="m-role-group-title">混合部署 · 一组标准单元规格</div>
              <div className="m-role-grid">
                {ROLE_FIELD_META.map((f) => (
                  <div className="v3-field" key={f.key}>
                    <label className="v3-label">{f.label}<span className="req">*</span></label>
                    <input
                      className="v3-input"
                      type="number"
                      min={1}
                      step={1}
                      name={`mixed.${f.key}`}
                      value={recipeForm.mixed[f.key]}
                      onChange={(e) => updateRole('mixed', f.key, e.target.value)}
                    />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="m-role-group">
                <div className="m-role-group-title">Prefill 角色规格</div>
                <div className="m-role-grid">
                  {ROLE_FIELD_META.map((f) => (
                    <div className="v3-field" key={`p-${f.key}`}>
                      <label className="v3-label">P · {f.label}<span className="req">*</span></label>
                      <input
                        className="v3-input"
                        type="number"
                        min={1}
                        step={1}
                        name={`pd.prefill.${f.key}`}
                        value={recipeForm.pd.prefill[f.key]}
                        onChange={(e) => updateRole('prefill', f.key, e.target.value)}
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div className="m-role-group">
                <div className="m-role-group-title">Decode 角色规格</div>
                <div className="m-role-grid">
                  {ROLE_FIELD_META.map((f) => (
                    <div className="v3-field" key={`d-${f.key}`}>
                      <label className="v3-label">D · {f.label}<span className="req">*</span></label>
                      <input
                        className="v3-input"
                        type="number"
                        min={1}
                        step={1}
                        name={`pd.decode.${f.key}`}
                        value={recipeForm.pd.decode[f.key]}
                        onChange={(e) => updateRole('decode', f.key, e.target.value)}
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div className="m-grid-2-tight">
                <div className="v3-field">
                  <label className="v3-label">KV 可支撑组数<span className="req">*</span></label>
                  <input
                    className="v3-input"
                    type="number"
                    min={1}
                    step={1}
                    name="kvSupportedUnits"
                    value={recipeForm.pd.kvSupportedUnits}
                    onChange={(e) => setRecipeForm((f) => ({ ...f, pd: { ...f.pd, kvSupportedUnits: e.target.value } }))}
                  />
                  <div className="v3-help">分离部署可用单元数受完整 P/D 组数与 KV 可支撑组数共同约束。</div>
                </div>
                <div className="v3-field">
                  <label className="v3-label">互联要求</label>
                  <input
                    className="v3-input"
                    name="interconnect"
                    placeholder="如 RoCE 200Gb/s"
                    value={recipeForm.pd.interconnect}
                    onChange={(e) => setRecipeForm((f) => ({ ...f, pd: { ...f.pd, interconnect: e.target.value } }))}
                  />
                  <div className="v3-help">规划参考，保存时写入配方说明；演示不校验真实网络配置。</div>
                </div>
              </div>
            </>
          )}

          <div className="m-preview" data-testid="recipe-role-preview">
            {recipeForm.topology === 'mixed' ? (
              <span>
                <strong>整机总数预览：</strong>{mixedNodeTotal} 台 / {mixedCardTotal} 卡
                （每组 {recipeForm.mixed.nodesPerUnit || '—'} 台 × {recipeForm.mixed.cardsPerNode || '—'} 卡 × {recipeForm.mixed.replicas || '—'} 副本；
                单组 TP{recipeForm.mixed.tp || '—'} / PP{recipeForm.mixed.pp || '—'} / DP{recipeForm.mixed.dp || '—'}）
              </span>
            ) : (
              <span>
                <strong>整机总数预览：</strong>Prefill {pdPTotal} 台 + Decode {pdDTotal} 台 = {pdPTotal + pdDTotal} 台 / {pdCardTotal} 卡；
                KV 可支撑 {recipeForm.pd.kvSupportedUnits || '—'} 组；互联要求：{recipeForm.pd.interconnect.trim() || '—'}
              </span>
            )}
          </div>
        </DrawerSection>

        <DrawerSection title="推理" desc="精度、最大并发、上下文、KV 缓存策略与显存使用比例；上下文不得超出所选模型上限。">
          <div className="v3-form-grid">
            <div className="v3-field">
              <label className="v3-label">精度<span className="req">*</span></label>
              <select
                className="v3-select"
                name="precision"
                value={recipeForm.precision}
                onChange={(e) => setRecipeForm((f) => ({ ...f, precision: e.target.value }))}
              >
                {['BF16', 'FP16', 'FP8', 'INT8'].map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
            <div className="v3-field">
              <label className="v3-label">最大并发<span className="req">*</span></label>
              <input
                className="v3-input"
                type="number"
                min={1}
                step={1}
                name="maxConcurrency"
                value={recipeForm.maxConcurrency}
                onChange={(e) => setRecipeForm((f) => ({ ...f, maxConcurrency: e.target.value }))}
              />
            </div>
            <div className="v3-field">
              <label className="v3-label">最大上下文（Token）<span className="req">*</span></label>
              <input
                className="v3-input"
                type="number"
                min={1}
                step={1}
                name="maxContext"
                value={recipeForm.maxContext}
                onChange={(e) => setRecipeForm((f) => ({ ...f, maxContext: e.target.value }))}
              />
              <div className="v3-help">
                {formModel ? `模型「${formModel.name}」上下文上限：${fmtInt(formModel.maxContext)} Token` : '请先选择模型'}
              </div>
              {formContextError && <div className="v3-error-text" data-testid="recipe-context-error">{formContextError}</div>}
            </div>
            <div className="v3-field">
              <label className="v3-label">KV 缓存策略<span className="req">*</span></label>
              <select
                className="v3-select"
                name="kvCache"
                value={recipeForm.kvCache}
                onChange={(e) => setRecipeForm((f) => ({ ...f, kvCache: e.target.value }))}
              >
                <option value="paged">paged（分页 KV 缓存）</option>
                <option value="prefix">prefix（前缀缓存）</option>
                <option value="offload">offload（CPU 卸载）</option>
              </select>
            </div>
            <div className="v3-field">
              <label className="v3-label">显存使用比例（0–1）<span className="req">*</span></label>
              <input
                className="v3-input"
                type="number"
                min={0.05}
                max={1}
                step={0.01}
                name="gpuMemUtil"
                value={recipeForm.gpuMemUtil}
                onChange={(e) => setRecipeForm((f) => ({ ...f, gpuMemUtil: e.target.value }))}
              />
              {formGpuError
                ? <div className="v3-error-text">{formGpuError}</div>
                : <div className="v3-help">当前 {Math.round(formGpuNum * 100)}%（示例：0.9 = 90%）。</div>}
            </div>
          </div>
          <AlertBar tone="info">
            保存后为草稿：模型版本未通过校验也可保存；提交评测要求版本“可用”且引擎与机型兼容，发布投产要求存在有效已发布基线。
          </AlertBar>
        </DrawerSection>
      </Drawer>

      {/* 复制对话框 */}
      <Modal
        open={!!copyTarget}
        title={copyTarget?.mode === 'template' ? `复制预置模板 · ${copyTemplate ? copyTemplate.id.replace(/^TPL-/, '') : ''}` : `复制配方 · ${copySourceRecipe?.id || ''}`}
        onClose={() => setCopyTarget(null)}
        width={600}
        testId="recipe-copy-modal"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => setCopyTarget(null)} disabled={busyKey === 'copy-recipe'}>取消</button>
            <LoadingButton
              busy={busyKey === 'copy-recipe'}
              onClick={() => void submitCopy()}
              disabled={validOpts.length === 0 || !copyModelId || !copyVersionId}
              data-testid="btn-submit-copy"
            >确认复制</LoadingButton>
          </>
        )}
      >
        {copyError && <AlertBar tone="err"><span data-testid="copy-form-error">{copyError}</span></AlertBar>}
        <AlertBar tone="warn">
          复制将生成新的自定义配方（{copyTarget?.mode === 'template' ? '待评测' : '草稿'}，无基线），<strong>不可直接投产</strong>；复制参数后需独立录入并发布 QA 基线，复制后可在 P07 查看与原版的并排差异。
        </AlertBar>
        {copyTemplate && (
          <div className="m-subcard dim">
            <div className="v3-strong">{copyTemplate.id.replace(/^TPL-/, '')} · {copyTemplate.name}</div>
            <div className="v3-small v3-text-2">{copyTemplate.description}</div>
            <div className="v3-small v3-text-2">机型 {copyTemplate.chipLabel} · 引擎 {copyTemplate.engine} {copyTemplate.engineVersion} · 拓扑 {topologyLabel(copyTemplate.topology)}；复制时上下文按所选模型上限适配（min(模板上下文, 模型上限)）。</div>
          </div>
        )}
        {copySourceRecipe && (
          <div className="m-subcard dim">
            <div className="v3-strong">{copySourceRecipe.id} · {copySourceRecipe.name}（v{copySourceRecipe.version}）</div>
            <div className="v3-small v3-text-2">状态 {copySourceRecipe.status} · 有效基线 {copySourceRecipe.baselineId || '无'} · {copySourceRecipe.chipLabel} / {copySourceRecipe.engine} / {topologyLabel(copySourceRecipe.topology)}</div>
            <div className="v3-small v3-text-2">新配方不继承原配方基线：即使原配方已发布，复制后仍无有效基线，需独立 QA。</div>
          </div>
        )}
        {validOpts.length === 0 && (
          <AlertBar tone="err">
            暂无已校验可用的模型版本。请先到 P06 完成模型登记与版本校验后再复制。
            <div style={{ marginTop: 6 }}>
              <button className="v3-btn sm" onClick={() => { setCopyTarget(null); navigate('/models/repository'); }}>去 P06 模型仓库</button>
            </div>
          </AlertBar>
        )}
        <div className="v3-form-grid">
          <div className="v3-field">
            <label className="v3-label">模型<span className="req">*</span></label>
            <select
              className="v3-select"
              name="copyModelId"
              value={copyModelId}
              onChange={(e) => {
                const nextModel = e.target.value;
                const firstVer = validOpts.find((o) => o.model.id === nextModel);
                setCopyModelId(nextModel);
                setCopyVersionId(firstVer?.version.id || '');
              }}
              disabled={validOpts.length === 0}
            >
              <option value="">请选择模型</option>
              {copyModelOptions().map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
            <div className="v3-help">仅列出含已校验可用版本的模型。</div>
          </div>
          <div className="v3-field">
            <label className="v3-label">模型版本<span className="req">*</span></label>
            <select
              className="v3-select"
              name="copyVersionId"
              value={copyVersionId}
              onChange={(e) => setCopyVersionId(e.target.value)}
              disabled={!copyModelId || copyVersionOptions.length === 0}
            >
              <option value="">请选择版本</option>
              {copyVersionOptions.map((o) => (
                <option key={o.version.id} value={o.version.id}>{o.version.version} · 可用</option>
              ))}
            </select>
            <div className="v3-help">仅可选通过模拟校验（可用）的版本。</div>
          </div>
          <div className="v3-field full">
            <label className="v3-label">新配方名称</label>
            <input
              className="v3-input"
              name="copyName"
              placeholder={copyTarget?.mode === 'template'
                ? `${copyTemplate?.chipLabel || '机型'} 混合 v1（复制）`
                : `${copySourceRecipe?.name || '配方'}（副本）`}
              value={copyName}
              onChange={(e) => setCopyName(e.target.value)}
            />
            <div className="v3-help">留空则按默认规则命名为“&lt;原名&gt;（副本）”或“模型 + 机型 + 拓扑 v1（复制）”。</div>
          </div>
        </div>
      </Modal>

      {/* 复制差异对比 */}
      <Modal
        open={!!copyDiff && !!copyDiffData}
        title={copyDiff?.mode === 'template' ? '复制差异 · 预置模板 vs 新配方' : '复制差异 · 原配方 vs 新配方'}
        onClose={() => setCopyDiff(null)}
        width={760}
        testId="recipe-copy-diff"
        footer={(
          <>
            <button
              className="v3-btn"
              data-testid="btn-diff-goto-baseline"
              onClick={() => {
                if (!copyDiff) return;
                const rid = copyDiff.newId;
                setCopyDiff(null);
                navigate(`/models/baselines?recipeId=${encodeURIComponent(rid)}`);
              }}
            >去 P08 录入 QA 基线</button>
            <button className="v3-btn ghost" onClick={() => setCopyDiff(null)}>关闭</button>
          </>
        )}
      >
        {copyDiffData && (
          <>
            <AlertBar tone="warn">
              新配方无基线，不可直接投产；请为它独立录入并发布 QA 基线（即使原配方已发布）。{copyDiffData.noteRef ? ` 差异来源：${copyDiffData.noteRef}。` : ''}
            </AlertBar>
            {copyDiffData.rows.length === 0 ? (
              <EmptyState icon="flask" title="暂无可对比项" desc="请检查原配方或模板是否仍存在。" />
            ) : (
              <div className="v3-table-wrap">
                <table className="m-diff-table">
                  <thead>
                    <tr>
                      <th style={{ width: '18%' }}>参数</th>
                      <th style={{ width: '41%' }}>{copyDiffData.colA}</th>
                      <th style={{ width: '41%' }}>{copyDiffData.colB}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {copyDiffData.rows.map((row) => (
                      <tr key={row.field}>
                        <td>{row.label}{row.diff && <Tag tone="warn">差异</Tag>}</td>
                        <td className={`${row.diff ? 'diff' : ''} m-mono`}>{row.a}</td>
                        <td className={`${row.diff ? 'diff' : ''} m-mono`}>{row.b}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="v3-help" style={{ marginTop: 8 }}>
              差异共 {copyDiffData.rows.filter((r) => r.diff).length} 项 / {copyDiffData.rows.length} 项；新配方可在 P07 详情查看参数、基线历史与在用产线。
            </div>
          </>
        )}
      </Modal>

      {/* 比较配方 */}
      <Modal
        open={compareOpen}
        title="比较两条配方参数"
        onClose={() => setCompareOpen(false)}
        width={760}
        testId="recipe-compare-modal"
        footer={<button className="v3-btn" onClick={() => setCompareOpen(false)}>关闭</button>}
      >
        <div className="m-compare-selects">
          <div className="v3-field">
            <label className="v3-label">配方 A</label>
            <select className="v3-select" value={compareA} onChange={(e) => setCompareA(e.target.value)} aria-label="配方 A">
              <option value="">请选择配方</option>
              {state.recipes.map((r) => <option key={r.id} value={r.id}>{r.id} · {r.name}（v{r.version}）</option>)}
            </select>
          </div>
          <div className="v3-field">
            <label className="v3-label">配方 B</label>
            <select className="v3-select" value={compareB} onChange={(e) => setCompareB(e.target.value)} aria-label="配方 B">
              <option value="">请选择配方</option>
              {state.recipes.map((r) => <option key={r.id} value={r.id}>{r.id} · {r.name}（v{r.version}）</option>)}
            </select>
          </div>
        </div>
        {!compareA || !compareB ? (
          <EmptyState icon="flask" title="请选择两条配方" desc="选择配方 A 与配方 B 后展示参数差异（compareRecipes）。" />
        ) : compareA === compareB ? (
          <AlertBar tone="warn">配方 A 与配方 B 相同，请选择两条不同配方进行比较。</AlertBar>
        ) : (
          <>
            <div className="v3-table-wrap">
              <table className="m-diff-table">
                <thead>
                  <tr>
                    <th style={{ width: '16%' }}>参数</th>
                    <th style={{ width: '42%' }}>配方 A · {compareA}</th>
                    <th style={{ width: '42%' }}>配方 B · {compareB}</th>
                  </tr>
                </thead>
                <tbody>
                  {compareRows.map((row) => (
                    <tr key={row.field}>
                      <td>{row.label}{row.diff && <Tag tone="warn">差异</Tag>}</td>
                      <td className={`${row.diff ? 'diff' : ''} ${row.field === 'roleSpec' ? 'm-mono' : ''}`}>{row.a}</td>
                      <td className={`${row.diff ? 'diff' : ''} ${row.field === 'roleSpec' ? 'm-mono' : ''}`}>{row.b}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="v3-help" style={{ marginTop: 8 }}>
              差异 {compareRows.filter((r) => r.diff).length} 项 / 共 {compareRows.length} 项。
            </div>
          </>
        )}
      </Modal>

      {/* 停用配方确认 */}
      <ConfirmDialog
        open={!!disableTarget}
        title={disableTarget ? `确认停用配方 ${disableTarget.id}` : '确认停用配方'}
        onCancel={() => setConfirmDisableRecipeId(null)}
        onConfirm={() => void confirmDisableRecipe()}
        confirmLabel="确认停用"
        tone="danger"
        busy={busyKey === 'disable-recipe'}
        testId="confirm-disable-recipe"
        confirmTestId="confirm-disable-recipe-ok"
      >
        {disableTarget && (
          <>
            <div className="v3-confirm-body" style={{ marginBottom: 8 }}>
              将停用配方 <strong>{disableTarget.id} · {disableTarget.name}</strong>（v{disableTarget.version}）。停用后配方失去资格，引用产线不再计入可用产能；已投产产线保留投产快照，恢复需改版/复制并重新发布。
            </div>
            <div className="m-affect-list">
              {disableTargetLines.length === 0 ? (
                <div className="m-affect-item v3-muted">当前无引用产线。</div>
              ) : disableTargetLines.map((l) => (
                <div key={l.id} className="m-affect-item">
                  产线 <strong>{l.id}</strong>（{l.status}）· 投产快照 {fmtSnapshot(l.baselineSnapshot)}
                </div>
              ))}
            </div>
          </>
        )}
      </ConfirmDialog>

      {/* 改版确认 */}
      <ConfirmDialog
        open={!!reviseTarget}
        title={reviseTarget ? `改版配方 ${reviseTarget.id}` : '改版配方'}
        onCancel={() => setConfirmReviseRecipeId(null)}
        onConfirm={() => void confirmReviseRecipe()}
        confirmLabel="生成新版本草稿"
        busy={busyKey === 'revise-recipe'}
        testId="confirm-revise-recipe"
        confirmTestId="confirm-revise-recipe-ok"
      >
        {reviseTarget && (
          <>
            <div style={{ marginBottom: 8 }}>
              将基于 <strong>{reviseTarget.id} · {reviseTarget.name}</strong>（v{reviseTarget.version}）复制生成新配方版本 <strong>v{reviseTarget.version + 1}</strong>（草稿、无基线）；旧版本保留。
            </div>
            <AlertBar tone="warn">新版本需重新评测，并在 P08 重新录入并发布 QA 基线后方可投产；旧版本的产线与基线不受影响。</AlertBar>
            <div className="m-affect-list">
              <div className="m-affect-item">引用产线：{reviseTargetLines.length ? reviseTargetLines.map((l) => `${l.id}（${l.status}，快照 ${l.baselineSnapshot.code}）`).join('、') : '暂无'}</div>
            </div>
          </>
        )}
      </ConfirmDialog>

      {/* 配方详情抽屉 */}
      <Drawer
        open={!!selectedRecipe}
        title={selectedRecipe ? (<span>{selectedRecipe.name} <Tag tone={selectedRecipe.source === 'preset' ? 'brand' : 'ghost'}>{recipeSourceLabel(selectedRecipe)}</Tag></span>) : ''}
        subtitle={selectedRecipe ? (
          <span>
            {selectedRecipe.id} · v{selectedRecipe.version} · {recipeModelLabel(state, selectedRecipe)} · {selectedRecipe.chipLabel} / {selectedRecipe.engine} / {topologyLabel(selectedRecipe.topology)}
          </span>
        ) : ''}
        onClose={closeDetail}
        width={700}
        testId="recipe-detail"
        footer={<button className="v3-btn" onClick={closeDetail}>关闭</button>}
      >
        {selectedRecipe && (
          <>
            <NoteBar note={detailNote} />

            {selectedRecipe.status === 'published' && (
              <AlertBar tone="ok">
                配方已发布（有效基线 {selectedEffective?.code || selectedRecipe.baselineId || '—'}），可在 P11 创建产线时选择。
                <div style={{ marginTop: 6 }}>
                  <button
                    className="v3-btn sm"
                    onClick={() => navigate(`/production-line/lines?recipeId=${encodeURIComponent(selectedRecipe.id)}&baselineId=${encodeURIComponent(selectedRecipe.baselineId || selectedEffective?.id || '')}`)}
                  >去 P11 创建产线</button>
                </div>
              </AlertBar>
            )}
            {selectedRecipe.status !== 'published' && (
              <AlertBar tone={selectedEffective ? 'ok' : 'warn'}>
                {!selectedEffective && '无有效基线，无法直接投产：需先在 P08 录入并发布该配方版本的 QA 基线。'}
                {selectedEffective && `存在有效基线 ${selectedEffective.code}，可点击“发布配方”。`}
                {selectedRecipe.status === 'pending_eval' && ' 当前待评测：点击“模拟评测通过”推进（可选），发布仍以 P08 有效基线为前提。'}
                {selectedRecipe.status === 'draft' && ' 当前草稿：可先提交评测。'}
                <div style={{ marginTop: 6 }}>
                  <button className="v3-btn sm" data-testid="btn-goto-baselines" onClick={() => navigate(`/models/baselines?recipeId=${encodeURIComponent(selectedRecipe.id)}`)}>去 P08 录入 / 查看基线</button>
                </div>
              </AlertBar>
            )}

            <DrawerSection title="操作" desc="评测、发布、停用、改版与复制；提交中按钮锁定。">
              <div className="m-actions">
                <LoadingButton
                  busy={busyKey === 'submit-eval'}
                  className="v3-btn sm primary"
                  data-testid="btn-submit-eval"
                  disabled={!!submitEvalBlock}
                  onClick={() => void submitEval(selectedRecipe)}
                >提交评测</LoadingButton>
                <LoadingButton
                  busy={busyKey === 'approve-eval'}
                  className="v3-btn sm"
                  data-testid="btn-approve-eval"
                  disabled={!!approveBlock}
                  onClick={() => void approveEval(selectedRecipe)}
                >模拟评测通过</LoadingButton>
                <LoadingButton
                  busy={busyKey === 'publish-recipe'}
                  className={`v3-btn sm ${publishBlock ? '' : 'primary'}`}
                  data-testid="btn-publish-recipe"
                  disabled={!!publishBlock}
                  onClick={() => void publishRecipeAction(selectedRecipe)}
                >发布配方</LoadingButton>
                <LoadingButton
                  busy={busyKey === 'disable-recipe'}
                  className="v3-btn sm"
                  data-testid="btn-disable-recipe"
                  disabled={!!disableBlock}
                  onClick={() => setConfirmDisableRecipeId(selectedRecipe.id)}
                >停用配方</LoadingButton>
                <LoadingButton
                  busy={busyKey === 'revise-recipe'}
                  className="v3-btn sm"
                  data-testid="btn-edit-recipe"
                  onClick={() => setConfirmReviseRecipeId(selectedRecipe.id)}
                >改版（生成新版本）</LoadingButton>
                <button className="v3-btn sm" data-testid="btn-copy-recipe" onClick={() => openCopyRecipe(selectedRecipe.id)}>
                  <Icon name="copy" size={14} />复制配方
                </button>
              </div>

              {submitEvalBlock && (
                <div className="m-msg warn">提交评测：{submitEvalBlock}</div>
              )}
              {publishBlock && (
                <div className={`m-msg ${publishBlock === '已发布' ? 'ok' : publishBlock === '配方已停用，不能发布' ? 'warn' : 'err'}`} data-testid="publish-block-reason">
                  发布配方：{publishBlock}
                  {publishBlock.startsWith('无有效基线') && (
                    <button
                      className="v3-link"
                      style={{ marginLeft: 8 }}
                      onClick={() => navigate(`/models/baselines?recipeId=${encodeURIComponent(selectedRecipe.id)}`)}
                    >前往 P08 录入并发布基线</button>
                  )}
                </div>
              )}
              {!selectedEffective && selectedRecipe.status !== 'published' && (selectedVersion?.status !== 'valid' || !selectedEngineOk) && (
                <div className="m-msg err">
                  {selectedVersion?.status !== 'valid' && `模型版本未通过校验（当前：${selectedVersion ? modelVersionStatusLabel(selectedVersion.status) : '不存在'}），不能提交评测/发布。`}
                  {!selectedEngineOk && ' 机型与引擎不兼容，请改版重选兼容环境。'}
                </div>
              )}
              {runningLines.length > 0 && selectedRecipe.status !== 'disabled' && (
                <div className="m-msg warn">
                  运行中产线 {runningLines.join('、')} 引用本配方；停用后这些产线将失去资格、可用产能扣减，但保留投产快照。
                </div>
              )}
              {disableBlock && <div className="m-msg muted">停用配方：{disableBlock}</div>}
            </DrawerSection>

            <DrawerSection title="基础与环境参数">
              <KeyValue
                cols={2}
                items={[
                  { label: '配方 ID / 版本', value: <span><span className="m-mono">{selectedRecipe.id}</span> · v{selectedRecipe.version}</span> },
                  { label: '来源', value: `${recipeSourceLabel(selectedRecipe)}${selectedRecipe.templateId ? `（模板 ${selectedRecipe.templateId}）` : ''}` },
                  { label: '模型 / 版本', value: recipeModelLabel(state, selectedRecipe) },
                  { label: '机型', value: `${selectedRecipe.chipLabel}（${selectedRecipe.vendor} / ${selectedRecipe.chipModel}）` },
                  { label: '引擎及版本', value: `${selectedRecipe.engine} ${selectedRecipe.engineVersion}` },
                  { label: '镜像引用', value: <span className="m-mono">{selectedRecipe.imageRef}</span> },
                  { label: '拓扑', value: topologyLabel(selectedRecipe.topology) },
                  { label: '状态', value: <span className="m-row"><RecipeStatusTag status={selectedRecipe.status} />{selectedRecipe.baselineId && <span className="m-tag-muted">baselineId {selectedRecipe.baselineId}</span>}</span> },
                  { label: '说明', value: <span className="m-wrap">{selectedRecipe.description || '—'}</span> },
                  { label: '创建 / 更新', value: `${selectedRecipe.createdAt.replace('T', ' ').slice(0, 16)} / ${selectedRecipe.updatedAt.replace('T', ' ').slice(0, 16)}` },
                ]}
              />
              {selectedTemplate && (
                <div className="m-subcard dim" data-testid="recipe-preset-adaptation">
                  <div className="v3-strong">预置模板适配说明</div>
                  <div className="v3-small v3-text-2" style={{ marginTop: 4 }}>{selectedTemplate.description}</div>
                  <div className="v3-small v3-text-2">
                    适配要点：机型 {selectedRecipe.chipLabel} · 引擎 {selectedRecipe.engine} {selectedRecipe.engineVersion} · 镜像 <span className="m-mono">{selectedRecipe.imageRef}</span>；
                    若切换机型或模型，需重选兼容引擎与镜像；复制生成的新配方需独立录入并发布 QA 基线。
                  </div>
                  {selectedTemplate.recommendedBaseline && (
                    <div className="v3-small v3-text-2">
                      模板推荐基线（仅参考，需独立 QA）：{fmtScale(selectedTemplate.recommendedBaseline.testScale)} · 输入 {fmtInt(selectedTemplate.recommendedBaseline.inputThroughput)} Token/s · 命中率 {fmtPercentRaw(selectedTemplate.recommendedBaseline.hitRatePct)} · 输出 {fmtInt(selectedTemplate.recommendedBaseline.outputThroughput)} Token/s
                    </div>
                  )}
                </div>
              )}
              {!selectedTemplate && selectedRecipe.source === 'preset' && (
                <div className="m-subcard dim">
                  <div className="v3-strong">预置配方适配说明</div>
                  <div className="v3-small v3-text-2">预置配方已按 {selectedRecipe.chipLabel} / {selectedRecipe.engine} {selectedRecipe.engineVersion} 适配并发布；如需修改机型、引擎或推理参数，请改版或复制为新配方后重新评测与录基线。</div>
                </div>
              )}
            </DrawerSection>

            <DrawerSection title="角色规格">
              <RoleSpecView recipe={selectedRecipe} />
            </DrawerSection>

            <DrawerSection title="推理参数">
              <KeyValue
                cols={2}
                items={[
                  { label: '精度', value: selectedRecipe.inference.precision },
                  { label: '最大并发', value: fmtInt(selectedRecipe.inference.maxConcurrency) },
                  { label: '最大上下文（Token）', value: fmtInt(selectedRecipe.inference.maxContext) },
                  { label: 'KV 缓存策略', value: selectedRecipe.inference.kvCache },
                  { label: '显存使用比例', value: `${selectedRecipe.inference.gpuMemUtil}（${Math.round(selectedRecipe.inference.gpuMemUtil * 100)}%）` },
                ]}
              />
            </DrawerSection>

            <DrawerSection
              title="基线历史 / 当前有效基线"
              desc="同一配方版本仅一组有效基线；新基线发布或替换后旧基线归档为被替换，已投产产线保留投产快照原值。"
              actions={(
                <button className="v3-btn sm" onClick={() => navigate(`/models/baselines?recipeId=${encodeURIComponent(selectedRecipe.id)}`)}>前往 P08 QA 基线</button>
              )}
            >
              {selectedEffective ? (
                <div className="m-subcard" style={{ borderColor: '#a7e3c8', background: '#f7fdfa' }}>
                  <div className="m-row-between">
                    <div className="m-row">
                      <span className="v3-strong">当前有效基线</span>
                      <Tag tone="ok">{selectedEffective.code}</Tag>
                      <span className="m-tag-muted">配方 v{selectedEffective.recipeVersion} · {fmtScale(selectedEffective.testScale)}</span>
                    </div>
                    <button className="v3-btn ghost sm" onClick={() => navigate(`/models/baselines?id=${encodeURIComponent(selectedEffective.id)}`)}>查看基线</button>
                  </div>
                  <div className="v3-small v3-text-2" style={{ marginTop: 4 }}>
                    输入 {fmtInt(selectedEffective.inputThroughput)} Token/s · 命中率 {fmtPercentRaw(selectedEffective.hitRatePct)} · 输出 {fmtInt(selectedEffective.outputThroughput)} Token/s · <QualityTag result={selectedEffective.qualityResult} /> · 报告 <span className="m-mono">{selectedEffective.reportRef}</span>
                  </div>
                </div>
              ) : (
                <AlertBar tone="warn">
                  该配方当前版本（v{selectedRecipe.version}）无有效已发布基线，禁止发布投产。请先在 P08 录入并发布 QA 基线。
                  <div style={{ marginTop: 6 }}>
                    <button className="v3-btn sm" onClick={() => navigate(`/models/baselines?recipeId=${encodeURIComponent(selectedRecipe.id)}`)}>去 P08 录入 QA 基线</button>
                  </div>
                </AlertBar>
              )}

              {selectedBaselines.length === 0 ? (
                <div className="m-card dim v3-muted" style={{ marginTop: 8 }}>暂无基线记录。</div>
              ) : (
                <div className="v3-table-wrap" style={{ marginTop: 8 }}>
                  <table className="v3-table">
                    <thead>
                      <tr>
                        <th>基线</th>
                        <th>状态</th>
                        <th>测试规模</th>
                        <th className="num">输入吞吐</th>
                        <th className="num">命中率</th>
                        <th className="num">输出吞吐</th>
                        <th>质量</th>
                        <th>报告</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedBaselines.map((b) => (
                        <tr key={b.id}>
                          <td>
                            <span className="v3-strong">{b.code}</span>
                            {b.id === selectedEffective?.id && <Tag tone="brand">当前有效</Tag>}
                            <div className="v3-small v3-text-2">v{b.recipeVersion} · {b.testedBy} · {b.testedAt.replace('T', ' ').slice(0, 10)}</div>
                          </td>
                          <td><Tag tone={b.status === 'published' ? 'ok' : b.status === 'draft' ? 'warn' : 'ghost'}>{b.status === 'published' ? '已发布' : b.status === 'draft' ? '草稿' : b.status === 'replaced' ? '被替换' : '停用'}</Tag></td>
                          <td>{fmtScale(b.testScale)}</td>
                          <td className="num">{fmtInt(b.inputThroughput)}</td>
                          <td className="num">{fmtPercentRaw(b.hitRatePct)}</td>
                          <td className="num">{fmtInt(b.outputThroughput)}</td>
                          <td><QualityTag result={b.qualityResult} /></td>
                          <td className="m-mono">{b.reportRef}</td>
                          <td>
                            <button className="v3-btn ghost sm" onClick={() => navigate(`/models/baselines?id=${encodeURIComponent(b.id)}`)}>查看</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </DrawerSection>

            <DrawerSection title="版本" desc={`当前配方版本 v${selectedRecipe.version}；同模型同机型同引擎的配方版本如下。`}>
              <div className="v3-table-wrap">
                <table className="v3-table">
                  <thead>
                    <tr><th>配方</th><th className="num">版本</th><th>状态</th><th>有效基线</th><th>操作</th></tr>
                  </thead>
                  <tbody>
                    {siblings.map((r) => {
                      const eff = effectiveBaselineFor(state, r.id, r.version);
                      return (
                        <tr key={r.id} style={r.id === selectedRecipe.id ? { background: 'var(--v3-brand-weak)' } : undefined}>
                          <td>{r.id} · {r.name}{r.id === selectedRecipe.id && <Tag tone="brand">当前</Tag>}</td>
                          <td className="num">v{r.version}</td>
                          <td><RecipeStatusTag status={r.status} /></td>
                          <td>{eff ? eff.code : r.baselineId || '—'}</td>
                          <td>
                            {r.id !== selectedRecipe.id ? (
                              <button className="v3-btn ghost sm" onClick={() => openRecipe(r.id)}>查看</button>
                            ) : <span className="v3-muted">—</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </DrawerSection>

            <DrawerSection title="在用产线" desc="展示引用本配方的产线、投产快照与当前有效基线对照；基线替换不会改动已投产产线的快照原值。">
              {selectedLines.length === 0 ? (
                <div className="m-card dim v3-muted">暂无产线使用本配方。发布基线并发布配方后可在 P11 创建产线。</div>
              ) : (
                <div className="v3-table-wrap">
                  <table className="v3-table">
                    <thead>
                      <tr>
                        <th>产线</th>
                        <th>状态</th>
                        <th>集群</th>
                        <th>节点 / 卡</th>
                        <th>投产快照（原值）</th>
                        <th>当前有效基线</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedLines.map((l) => {
                        const nodeCount = l.assignments.length;
                        const cardCount = l.assignments.reduce((acc, a) => acc + (state.nodes.find((n) => n.id === a.nodeId)?.cards || 0), 0);
                        const snapshotDiff = !!(selectedEffective && l.baselineSnapshot.code !== selectedEffective.code);
                        return (
                          <tr key={l.id}>
                            <td><span className="v3-strong">{l.id}</span><div className="v3-small v3-text-2">v{l.recipeVersion}</div></td>
                            <td><Tag tone={l.status === 'running' ? 'ok' : l.status === 'failed' ? 'err' : 'ghost'}>{l.status === 'running' ? '运行中' : l.status === 'stopped' ? '已停止' : l.status === 'draft' ? '草稿' : l.status === 'offline' ? '已下线' : l.status}</Tag></td>
                            <td className="m-mono">{l.clusterId}</td>
                            <td>{nodeCount} 台 / {cardCount} 卡</td>
                            <td>
                              <div>{fmtSnapshot(l.baselineSnapshot)}</div>
                              {snapshotDiff && <Tag tone="warn">保留原快照</Tag>}
                            </td>
                            <td>{selectedEffective ? <span className="m-mono">{selectedEffective.code} · {fmtInt(selectedEffective.inputThroughput)} / {fmtPercentRaw(selectedEffective.hitRatePct)} / {fmtInt(selectedEffective.outputThroughput)}</span> : '—'}</td>
                            <td>
                              <button className="v3-btn ghost sm" onClick={() => navigate(`/production-line/lines?id=${encodeURIComponent(l.id)}`)}>查看产线</button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </DrawerSection>
          </>
        )}
      </Drawer>
    </div>
  );
}