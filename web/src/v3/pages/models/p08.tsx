import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import { useV3Store, validateRecipeImage } from '../../mock';
import type { BaselineRecord, RecipeRecord, V3State } from '../../mock/types';
import {
  AlertBar, ConfirmDialog, Drawer, EmptyState, FilterBar, KeyValue, LoadingButton, PageHeader, Tag,
} from '../../shell/ui';
import { Icon } from '../../components/Icon';
import { fmtInt, fmtPercentRaw } from '../../format';
import {
  DrawerSection, NoteBar, QualityTag, baselinesForRecipe, effectiveBaselineFor, fmtScale, fmtSnapshot,
  linesForBaseline, linesForRecipe, recipeModelLabel, topologyLabel, useLockedAction, type Note,
} from './shared';

interface BaselineFormState {
  recipeId: string;
  testedAt: string;
  testedBy: string;
  inputLen: string;
  outputLen: string;
  concurrency: string;
  cacheCondition: string;
  inputThroughput: string;
  hitRatePct: string;
  outputThroughput: string;
  qualityResult: 'pass' | 'pending' | 'fail';
  reportRef: string;
  nodes: string;
  cards: string;
  pNodes: string;
  dNodes: string;
}

function parseIntField(v: string, min = 1): number | null {
  if (v.trim() === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) return null;
  return n;
}

function baselineRecipeOptions(state: V3State): RecipeRecord[] {
  return state.recipes.filter((r) => r.status !== 'disabled');
}

function scaleDefaultsFor(r: RecipeRecord | undefined): { nodes: string; cards: string; pNodes: string; dNodes: string } {
  if (!r) return { nodes: '1', cards: '8', pNodes: '1', dNodes: '1' };
  if (r.topology === 'mixed') {
    const per = Math.max(1, r.roleSpec.mixed?.nodesPerUnit ?? 1);
    const cardsPer = Math.max(1, r.roleSpec.mixed?.cardsPerNode ?? 8);
    return { nodes: String(per), cards: String(per * cardsPer), pNodes: '1', dNodes: '1' };
  }
  const p = Math.max(1, r.roleSpec.pd?.prefill.nodesPerUnit ?? 1);
  const d = Math.max(1, r.roleSpec.pd?.decode.nodesPerUnit ?? 1);
  return { nodes: '1', cards: '8', pNodes: String(p), dNodes: String(d) };
}

function buildBaselineForm(state: V3State, identityName: string, preferredRecipeId?: string): BaselineFormState {
  const options = baselineRecipeOptions(state);
  const recipe = options.find((r) => r.id === preferredRecipeId) || options[0];
  const scale = scaleDefaultsFor(recipe);
  return {
    recipeId: recipe?.id || '',
    testedAt: state.clock.slice(0, 10),
    testedBy: identityName || '综合操作员',
    inputLen: '1024',
    outputLen: '256',
    concurrency: '64',
    cacheCondition: '模拟场景：输入 1024 / 输出 256，缓存命中率按基线',
    inputThroughput: '',
    hitRatePct: '',
    outputThroughput: '',
    qualityResult: 'pending',
    reportRef: '',
    ...scale,
  };
}

function fillBaselineSample(prev: BaselineFormState, recipe: RecipeRecord | undefined, example: Record<string, unknown>): BaselineFormState {
  const ex = example;
  return {
    ...prev,
    testedBy: prev.testedBy.trim() || '综合操作员',
    inputLen: '1024',
    outputLen: '256',
    concurrency: String(ex.concurrency ?? 64),
    cacheCondition: String(ex.cacheCondition ?? '前缀缓存命中 70%'),
    inputThroughput: String(ex.inputThroughput ?? 50000),
    hitRatePct: String(ex.hitRatePct ?? 70),
    outputThroughput: String(ex.outputThroughput ?? 10000),
    qualityResult: 'pass',
    reportRef: String(ex.reportRef ?? 'mock://reports/QA-新.pdf'),
    ...scaleDefaultsFor(recipe),
  };
}

function validateBaselineForm(form: BaselineFormState, recipe: RecipeRecord | null): string[] {
  const errs: string[] = [];
  if (!recipe) {
    errs.push('请先选择配方；若暂无配方，请先到 P07 生产配方创建');
    return errs;
  }
  if (recipe.status === 'disabled') errs.push('配方已停用，不能录入基线；请先改版或复制为新配方');
  if (!form.testedAt.trim()) errs.push('请选择测试日期');
  if (!form.testedBy.trim()) errs.push('请填写测试人员');
  const input = Number(form.inputThroughput);
  if (form.inputThroughput.trim() === '' || !Number.isFinite(input) || input <= 0) errs.push('输入吞吐必须为正数（Token/s）');
  const output = Number(form.outputThroughput);
  if (form.outputThroughput.trim() === '' || !Number.isFinite(output) || output <= 0) errs.push('输出吞吐必须为正数（Token/s）');
  const hit = Number(form.hitRatePct);
  if (form.hitRatePct.trim() === '' || !Number.isFinite(hit) || hit < 0 || hit > 100) errs.push('命中率必须在 0–100% 之间');
  if (form.inputLen.trim() !== '' && parseIntField(form.inputLen) === null) errs.push('输入长度须为正整数');
  if (form.outputLen.trim() !== '' && parseIntField(form.outputLen) === null) errs.push('输出长度须为正整数');
  if (parseIntField(form.concurrency) === null) errs.push('并发须为正整数');

  if (recipe.topology === 'mixed') {
    const per = Math.max(1, recipe.roleSpec.mixed?.nodesPerUnit ?? 1);
    const cardsPer = Math.max(1, recipe.roleSpec.mixed?.cardsPerNode ?? 8);
    const nodes = parseIntField(form.nodes);
    const cards = parseIntField(form.cards);
    if (nodes === null) errs.push('测试节点数须为正整数');
    else if (nodes < per) errs.push(`测试规模须与配方一致：混合配方 1 个标准单元至少需要 ${per} 台节点（当前填写 ${nodes} 台）`);
    if (cards === null) errs.push('测试卡数须为正整数');
    else if (nodes !== null && cards !== nodes * cardsPer) {
      errs.push(`测试拓扑和规模须与配方一致：混合配方每台 ${cardsPer} 卡，${nodes} 台应为 ${nodes * cardsPer} 卡（当前 ${cards} 卡）`);
    }
  } else {
    const perP = Math.max(1, recipe.roleSpec.pd?.prefill.nodesPerUnit ?? 1);
    const perD = Math.max(1, recipe.roleSpec.pd?.decode.nodesPerUnit ?? 1);
    const pNodes = parseIntField(form.pNodes);
    const dNodes = parseIntField(form.dNodes);
    if (pNodes === null) errs.push('Prefill 节点数须为正整数');
    else if (pNodes < perP) errs.push(`测试规模须与配方一致：分离配方至少 ${perP} 台 P + ${perD} 台 D（当前 P ${pNodes} 台）`);
    if (dNodes === null) errs.push('Decode 节点数须为正整数');
    else if (dNodes < perD) errs.push(`测试规模须与配方一致：分离配方至少 ${perP} 台 P + ${perD} 台 D（当前 D ${dNodes} 台）`);
  }
  return errs;
}

function publishBlockFor(state: V3State, b: BaselineRecord, recipe: RecipeRecord | undefined): string {
  if (b.status !== 'draft') return '仅草稿基线可发布或替换';
  if (!recipe) return '基线关联的配方不存在，无法发布';
  if (recipe.status === 'disabled') return '配方已停用，不能发布基线；请先改版/复制配方';
  if (b.recipeVersion !== recipe.version) return `基线版本（v${b.recipeVersion}）与当前配方版本（v${recipe.version}）不一致，请重新录入基线`;
  if (b.qualityResult === 'fail') return '质量结论未通过（fail），不能发布为有效基线；可归档后回到配方修改';
  if (!(b.inputThroughput > 0) || !(b.outputThroughput > 0)) return '在线生成的双维吞吐必须为正';
  if (b.hitRatePct < 0 || b.hitRatePct > 100) return '命中率必须在 0–100% 之间';
  const model = state.models.find((m) => m.id === recipe.modelId);
  const version = model?.versions.find((v) => v.id === recipe.versionId);
  if (!version || version.status !== 'valid') return '配方模型版本未通过校验，不能发布；请先在 P06 完成模拟校验';
  const spec = state.deviceCatalog.find((d) => d.vendor === recipe.vendor && d.model === recipe.chipModel);
  if (!spec || !spec.engines.includes(recipe.engine)) return '配方机型与推理框架不兼容，不能发布；请改版重选兼容环境';
  const imgCheck = validateRecipeImage(state, recipe);
  if (!imgCheck.ok) return `底座拒绝发布：${imgCheck.reason}`;
  return '';
}

function deltaText(base: number, cur: number, isPct = false): string {
  const d = cur - base;
  const sign = d > 0 ? '+' : '';
  if (isPct) return `${sign}${d.toFixed(1)} 个百分点`;
  const pct = base !== 0 ? (d / base) * 100 : null;
  return `${sign}${fmtInt(d)}${pct !== null ? `（${sign}${pct.toFixed(1)}%）` : ''}`;
}

export default function BaselinesPage({ navigate, notify, query }: PageProps) {
  const { state, actions, identityInfo } = useV3Store();
  const { busyKey, run } = useLockedAction();

  const [q, setQ] = useState('');
  const [filterRecipeId, setFilterRecipeId] = useState<string>(() => query.get('recipeId') || '');
  const [statusFilter, setStatusFilter] = useState('');

  const [selectedBaselineId, setSelectedBaselineId] = useState<string | null>(() => query.get('id'));
  const [detailNote, setDetailNote] = useState<Note>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<BaselineFormState>(() => buildBaselineForm(state, identityInfo.name, query.get('recipeId') || undefined));
  const [formError, setFormError] = useState('');

  const [publishConfirmId, setPublishConfirmId] = useState<string | null>(null);
  const [disableConfirmId, setDisableConfirmId] = useState<string | null>(null);

  useEffect(() => {
    const qid = query.get('id');
    const qrid = query.get('recipeId');
    if (qid) {
      setSelectedBaselineId(qid);
      setDetailNote(null);
      setFormOpen(false);
    }
    if (qrid !== null) setFilterRecipeId(qrid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.toString()]);

  function clearQueryKeys(keys: string[]) {
    const next = new URLSearchParams(query.toString());
    let changed = false;
    for (const k of keys) {
      if (next.has(k)) { next.delete(k); changed = true; }
    }
    if (changed) {
      const qs = next.toString();
      navigate(`/models/baselines${qs ? `?${qs}` : ''}`, { replace: true });
    }
  }

  const recipeNames = useMemo(() => {
    const map: Record<string, RecipeRecord> = {};
    for (const r of state.recipes) map[r.id] = r;
    return map;
  }, [state.recipes]);

  const statusOrder: Record<BaselineRecord['status'], number> = { published: 0, draft: 1, replaced: 2, disabled: 3 };

  const filteredBaselines = useMemo(() => {
    const key = q.trim().toLowerCase();
    const list = state.baselines.filter((b) => {
      if (filterRecipeId && b.recipeId !== filterRecipeId) return false;
      if (statusFilter && b.status !== statusFilter) return false;
      if (!key) return true;
      const r = recipeNames[b.recipeId];
      return [b.code, b.id, b.recipeId, b.reportRef, b.testedBy, r?.name || '', b.testScale.label].join(' ').toLowerCase().includes(key);
    });
    return [...list].sort((a, b) => {
      const o = statusOrder[a.status] - statusOrder[b.status];
      if (o !== 0) return o;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [state.baselines, filterRecipeId, statusFilter, q, recipeNames]);

  const hasFilters = !!(q || filterRecipeId || statusFilter);

  function clearFilters() {
    setQ(''); setFilterRecipeId(''); setStatusFilter('');
    clearQueryKeys(['recipeId']);
  }

  function openBaselineDetail(id: string) {
    setSelectedBaselineId(id);
    setDetailNote(null);
    setFormOpen(false);
  }

  function closeBaselineDetail() {
    setSelectedBaselineId(null);
    setDetailNote(null);
    clearQueryKeys(['id']);
  }

  function openBaselineForm(prefillRecipeId?: string) {
    const pref = prefillRecipeId || filterRecipeId || undefined;
    setForm(buildBaselineForm(state, identityInfo.name, pref));
    setFormError('');
    setSelectedBaselineId(null);
    setDetailNote(null);
    setFormOpen(true);
  }

  function closeBaselineForm() {
    setFormOpen(false);
    setFormError('');
  }

  const formRecipe = state.recipes.find((r) => r.id === form.recipeId) || null;
  const formEffective = formRecipe ? effectiveBaselineFor(state, formRecipe.id, formRecipe.version) : undefined;
  const formRecipeOptions = state.recipes.filter((r) => r.status !== 'disabled');
  const formModel = formRecipe ? state.models.find((m) => m.id === formRecipe.modelId) : undefined;
  const formVersion = formModel && formRecipe ? formModel.versions.find((v) => v.id === formRecipe.versionId) : undefined;
  const formImage = formRecipe?.imageVersionId ? state.imageVersions.find((x) => x.id === formRecipe.imageVersionId) || null : null;
  const formImageCheck = formRecipe ? validateRecipeImage(state, formRecipe) : { ok: true, reason: '' };

  function changeFormRecipe(recipeId: string) {
    const r = state.recipes.find((x) => x.id === recipeId);
    setForm((prev) => ({ ...prev, recipeId, ...scaleDefaultsFor(r) }));
    setFormError('');
  }

  function fillFormSample() {
    const r = formRecipe;
    setForm((prev) => fillBaselineSample(prev, r || undefined, state.formExamples.baseline as Record<string, unknown>));
    setFormError('');
  }

  const formScalePreview = useMemo(() => {
    if (!formRecipe) return '';
    if (formRecipe.topology === 'mixed') {
      const per = Math.max(1, formRecipe.roleSpec.mixed?.nodesPerUnit ?? 1);
      const cardsPer = Math.max(1, formRecipe.roleSpec.mixed?.cardsPerNode ?? 8);
      const nodes = parseIntField(form.nodes) || 0;
      const cards = parseIntField(form.cards) || 0;
      return `混合配方 v${formRecipe.version} 标准单元：${per} 台 × ${cardsPer} 卡；当前填写 ${nodes} 台 / ${cards} 卡${nodes >= per && cards === nodes * cardsPer ? '（与配方一致）' : '（需满足 ≥ 标准单元且卡数 = 节点数 × 每台卡数）'}。`;
    }
    const perP = Math.max(1, formRecipe.roleSpec.pd?.prefill.nodesPerUnit ?? 1);
    const perD = Math.max(1, formRecipe.roleSpec.pd?.decode.nodesPerUnit ?? 1);
    const pNodes = parseIntField(form.pNodes) || 0;
    const dNodes = parseIntField(form.dNodes) || 0;
    return `分离配方 v${formRecipe.version} 标准单元：P ${perP} 台 + D ${perD} 台；当前填写 P ${pNodes} 台 + D ${dNodes} 台 = ${pNodes + dNodes} 台 / ${(pNodes + dNodes) * 8} 卡${pNodes >= perP && dNodes >= perD ? '（与配方一致）' : '（需满足 ≥ 标准单元 P/D 数量）'}。`;
  }, [formRecipe, form.nodes, form.cards, form.pNodes, form.dNodes]);

  async function submitBaselineDraft() {
    const errs = validateBaselineForm(form, formRecipe);
    if (errs.length) {
      setFormError(errs.join('；'));
      notify('请先修正 QA 基线表单中的错误', 'err');
      return;
    }
    if (!formRecipe) return;
    setFormError('');
    const isPD = formRecipe.topology === 'pd';
    const pNodes = parseIntField(form.pNodes);
    const dNodes = parseIntField(form.dNodes);
    const nodes = parseIntField(form.nodes);
    const cards = parseIntField(form.cards);
    const testScale = isPD
      ? {
        nodes: (pNodes || 0) + (dNodes || 0),
        cards: ((pNodes || 0) + (dNodes || 0)) * 8,
        pNodes: pNodes || 0,
        dNodes: dNodes || 0,
      }
      : {
        nodes: nodes || 0,
        cards: cards || 0,
        label: `${nodes || 0} 台 ${cards || 0} 卡`,
      };
    const res = await run('save-baseline', () => actions.saveBaselineDraft({
      recipeId: formRecipe.id,
      inputThroughput: Number(form.inputThroughput),
      hitRatePct: Number(form.hitRatePct),
      outputThroughput: Number(form.outputThroughput),
      testScale,
      qualityResult: form.qualityResult,
      reportRef: form.reportRef.trim() || undefined,
      testedBy: form.testedBy.trim(),
      testedAt: form.testedAt ? `${form.testedAt}T08:00:00+08:00` : state.clock,
      loadConditions: {
        inputLen: form.inputLen.trim() ? (parseIntField(form.inputLen) as number) : 1024,
        outputLen: form.outputLen.trim() ? (parseIntField(form.outputLen) as number) : 256,
        concurrency: parseIntField(form.concurrency) as number,
        cacheCondition: form.cacheCondition.trim() || '模拟场景：输入 1024 / 输出 256，缓存命中率按基线',
      },
    }));
    if (!res) return;
    if (!res.ok) {
      setFormError(res.error || '保存基线草稿失败');
      notify(res.error || '保存基线草稿失败', 'err');
      return;
    }
    const created = res.data as BaselineRecord;
    setFormOpen(false);
    setFilterRecipeId(created.recipeId);
    clearQueryKeys(['recipeId']);
    setSelectedBaselineId(created.id);
    setDetailNote({
      tone: 'ok',
      msg: `已保存 QA 基线草稿 ${created.code}（配方 ${created.recipeId} v${created.recipeVersion}，${fmtScale(created.testScale)}）。${form.qualityResult === 'fail' ? '质量未通过：可归档，不可发布；请回配方修改后重新录入。' : '请核对引用产线后发布或替换。'}`,
    });
    notify(`已保存 QA 基线草稿 ${created.code}`, 'ok');
  }

  /* ---------- 详情派生 ---------- */

  const selectedBaseline = selectedBaselineId
    ? state.baselines.find((b) => b.id === selectedBaselineId) || null
    : null;
  const selectedRecipe = selectedBaseline ? state.recipes.find((r) => r.id === selectedBaseline.recipeId) : undefined;
  const selectedImage = selectedRecipe?.imageVersionId
    ? state.imageVersions.find((x) => x.id === selectedRecipe.imageVersionId) || null
    : null;
  const selectedImageCheck = selectedRecipe ? validateRecipeImage(state, selectedRecipe) : { ok: true, reason: '' };
  const selectedEffective = selectedBaseline
    ? state.baselines.find((b) => b.recipeId === selectedBaseline.recipeId && b.recipeVersion === selectedBaseline.recipeVersion && b.status === 'published')
    : undefined;
  const existingEffectiveForReplace = selectedBaseline
    ? state.baselines.find((b) => b.id !== selectedBaseline.id && b.recipeId === selectedBaseline.recipeId && b.recipeVersion === selectedBaseline.recipeVersion && b.status === 'published')
    : undefined;
  const selectedLines = selectedBaseline ? linesForBaseline(state, selectedBaseline) : [];
  const selectedHistory = selectedBaseline ? baselinesForRecipe(state, selectedBaseline.recipeId) : [];
  const selectedPublishBlock = selectedBaseline ? publishBlockFor(state, selectedBaseline, selectedRecipe) : '';
  const isReplaceMode = !!existingEffectiveForReplace;

  const publishTarget = publishConfirmId ? state.baselines.find((b) => b.id === publishConfirmId) || null : null;
  const publishTargetRecipe = publishTarget ? state.recipes.find((r) => r.id === publishTarget.recipeId) : undefined;
  const publishTargetExisting = publishTarget
    ? state.baselines.find((b) => b.id !== publishTarget.id && b.recipeId === publishTarget.recipeId && b.recipeVersion === publishTarget.recipeVersion && b.status === 'published')
    : undefined;
  const publishTargetLines = publishTarget ? linesForBaseline(state, publishTarget) : [];

  const disableTarget = disableConfirmId ? state.baselines.find((b) => b.id === disableConfirmId) || null : null;
  const disableTargetRecipe = disableTarget ? state.recipes.find((r) => r.id === disableTarget.recipeId) : undefined;
  const disableTargetLines = disableTarget ? linesForRecipe(state, disableTarget.recipeId) : [];
  const disableTargetEffective = disableTarget
    ? state.baselines.find((b) => b.id === disableTarget.id && b.status === 'published')
    : undefined;

  async function confirmPublishBaseline() {
    if (!publishTarget) return;
    const target = publishTarget;
    const replace = !!publishTargetExisting;
    const res = await run('publish-baseline', () => (replace
      ? actions.replaceBaseline({ baselineId: target.id })
      : actions.publishBaseline({ baselineId: target.id })));
    setPublishConfirmId(null);
    if (!res) return;
    if (!res.ok) {
      setDetailNote({ tone: 'err', msg: res.error || '发布基线失败' });
      notify(res.error || '发布基线失败', 'err');
      return;
    }
    const data = res.data as { baseline?: BaselineRecord; replaced?: BaselineRecord | null } | undefined;
    const replaced = data?.replaced || null;
    const eff = effectiveBaselineFor(state, target.recipeId, target.recipeVersion);
    setSelectedBaselineId(target.id);
    setDetailNote({
      tone: 'ok',
      msg: `已${replace ? '替换' : '发布'} QA 基线 ${target.code}，并自动发布配方 ${target.recipeId}（v${target.recipeVersion}）。${replaced ? `旧基线 ${replaced.code} 已归档为“被替换”；` : ''}已投产产线保留原投产快照原值（当前有效基线 ${eff?.code || target.code}）。`,
    });
    notify(`已${replace ? '替换' : '发布'}基线 ${target.code}，配方 ${target.recipeId} 已自动发布`, 'ok');
  }

  async function confirmDisableBaseline() {
    if (!disableTarget) return;
    const target = disableTarget;
    const res = await run('disable-baseline', () => actions.disableBaseline({ baselineId: target.id }));
    setDisableConfirmId(null);
    if (!res) return;
    if (!res.ok) {
      setDetailNote({ tone: 'err', msg: res.error || '停用基线失败' });
      notify(res.error || '停用基线失败', 'err');
      return;
    }
    setDetailNote({
      tone: 'ok',
      msg: `已停用基线 ${target.code}。配方 ${target.recipeId} 失去有效基线（状态回到已通过，待新基线）；已投产产线保留原投产快照，可用产能不受影响。`,
    });
    notify(`已停用基线 ${target.code}，配方需重新录基线`, 'ok');
  }

  function renderDelta(base: number, cur: number, isPct = false) {
    if (base === cur) return <span className="v3-muted">一致</span>;
    return <span className="v3-text-2">{deltaText(base, cur, isPct)}</span>;
  }

  return (
    <div className="v3-page" data-testid="page-P08">
      <PageHeader
        title="QA 基线"
        subtitle={<span>P08 · 人工录入 QA 基线并按配方版本发布；同一配方版本仅一组有效基线，新基线替换/停用前列出引用产线并确认。</span>}
        actions={(
          <button className="v3-btn primary" data-testid="btn-new-baseline" onClick={() => openBaselineForm()}>
            <Icon name="plus" size={15} />新建 QA 基线
          </button>
        )}
      />

      <div className="v3-card">
        <div className="v3-card-h">
          <div className="v3-card-title">基线列表</div>
          <div className="v3-card-desc">共 {state.baselines.length} 条基线 · 当前显示 {filteredBaselines.length} 条</div>
        </div>
        <div className="v3-card-b">
          <FilterBar
            actions={<button className="v3-btn ghost sm" disabled={!hasFilters} onClick={clearFilters}>清除筛选</button>}
          >
            <input
              className="v3-input"
              style={{ minWidth: 210 }}
              placeholder="搜索基线编号 / 配方 / 报告引用 / 人员"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="搜索基线"
            />
            <select
              className="v3-select"
              value={filterRecipeId}
              onChange={(e) => { setFilterRecipeId(e.target.value); clearQueryKeys(['recipeId']); }}
              aria-label="按配方筛选"
              data-testid="filter-baseline-recipe"
            >
              <option value="">全部配方</option>
              {state.recipes.map((r) => (
                <option key={r.id} value={r.id}>{r.id} · {r.name}（v{r.version}）</option>
              ))}
              {filterRecipeId && !state.recipes.some((r) => r.id === filterRecipeId) && (
                <option value={filterRecipeId}>{filterRecipeId}（无匹配配方）</option>
              )}
            </select>
            <select className="v3-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="按状态筛选">
              <option value="">全部状态</option>
              <option value="draft">草稿</option>
              <option value="published">已发布</option>
              <option value="replaced">被替换</option>
              <option value="disabled">停用</option>
            </select>
          </FilterBar>

          {filterRecipeId && (
            <div className="m-msg muted" style={{ marginBottom: 10 }}>
              已按配方 <span className="m-mono">{filterRecipeId}</span> 过滤基线。{recipeNames[filterRecipeId] ? `（${recipeNames[filterRecipeId].name}）` : ''}
              <button className="v3-link" style={{ marginLeft: 8 }} onClick={() => { setFilterRecipeId(''); clearQueryKeys(['recipeId']); }}>查看全部配方基线</button>
            </div>
          )}

          {state.baselines.length === 0 ? (
            <EmptyState
              icon="shield"
              title="暂无 QA 基线"
              desc={(
                <span>
                  人工录入测试规模、输入吞吐、命中率、输出吞吐、质量结论与报告引用，保存为草稿后发布。
                  <br />发布基线会自动发布对应配方；若暂无配方，请先到 P07 生产配方创建。
                </span>
              )}
              action={(
                <div className="m-actions">
                  {state.recipes.length > 0 && <button className="v3-btn primary" onClick={() => openBaselineForm()}>新建 QA 基线</button>}
                  <button className="v3-btn" onClick={() => navigate('/models/recipes')}>去 P07 生产配方</button>
                </div>
              )}
            />
          ) : filteredBaselines.length === 0 ? (
            <EmptyState
              icon="search"
              title="没有符合筛选条件的基线"
              desc="可清除筛选条件查看全部 QA 基线。"
              action={<button className="v3-btn" onClick={clearFilters}>清除筛选</button>}
            />
          ) : (
            <div className="v3-table-wrap">
              <table className="v3-table">
                <thead>
                  <tr>
                    <th>基线编号</th>
                    <th>配方 / 版本</th>
                    <th>机型 / 推理框架 / 镜像</th>
                    <th>测试规模</th>
                    <th className="num">输入吞吐 (Token/s)</th>
                    <th className="num">命中率</th>
                    <th className="num">输出吞吐 (Token/s)</th>
                    <th>质量</th>
                    <th>报告引用</th>
                    <th>状态</th>
                    <th>测试人员 / 日期</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredBaselines.map((b) => {
                    const r = recipeNames[b.recipeId];
                    const isEffective = b.status === 'published' && effectiveBaselineFor(state, b.recipeId, b.recipeVersion)?.id === b.id;
                    return (
                      <tr key={b.id} className="m-row-click" data-testid={`baseline-row-${b.code}`} onClick={() => openBaselineDetail(b.id)}>
                        <td>
                          <span className="v3-strong">{b.code}</span>
                          {isEffective && <Tag tone="brand">当前有效</Tag>}
                        </td>
                        <td>
                          {b.recipeId} · {r ? r.name : '配方不存在'} <span className="v3-muted">v{b.recipeVersion}</span>
                        </td>
                        <td>
                          {r ? (
                            <div className="v3-small">
                              <div>{r.chipLabel}</div>
                              <div className="v3-text-2">{r.engine} {r.engineVersion} · {r.runtime || '—'} {r.runtimeVersion || ''}</div>
                              <div className="v3-text-2">
                                {r.imageVersionId ? (() => {
                                  const img = state.imageVersions.find((x) => x.id === r.imageVersionId);
                                  return img
                                    ? <span>{img.id} · 版本 {img.version} · tag <span className="m-mono">{img.tag}</span>{img.status !== 'enabled' && <Tag tone="warn">镜像{img.status === 'disabled' ? '已停用' : '不可用'}</Tag>}</span>
                                    : <span className="m-mono">{r.imageVersionId}（不存在）</span>;
                                })() : <span className="v3-muted">未选择镜像</span>}
                              </div>
                            </div>
                          ) : <span className="v3-muted">—</span>}
                        </td>
                        <td>{fmtScale(b.testScale)}</td>
                        <td className="num">{fmtInt(b.inputThroughput)}</td>
                        <td className="num">{fmtPercentRaw(b.hitRatePct)}</td>
                        <td className="num">{fmtInt(b.outputThroughput)}</td>
                        <td><QualityTag result={b.qualityResult} /></td>
                        <td className="m-mono">{b.reportRef}</td>
                        <td>
                          <Tag tone={b.status === 'published' ? 'ok' : b.status === 'draft' ? 'warn' : 'ghost'}>
                            {b.status === 'published' ? '已发布' : b.status === 'draft' ? '草稿' : b.status === 'replaced' ? '被替换' : '停用'}
                          </Tag>
                        </td>
                        <td className="v3-small">
                          <div>{b.testedBy}</div>
                          <div className="v3-muted">{b.testedAt.replace('T', ' ').slice(0, 10)}</div>
                        </td>
                        <td>
                          <button className="v3-btn ghost sm" onClick={(e) => { e.stopPropagation(); openBaselineDetail(b.id); }}>查看详情</button>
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

      {/* 新建/录入基线草稿抽屉 */}
      <Drawer
        open={formOpen}
        title="录入 QA 基线"
        subtitle="人工录入测试条件与结果；保存草稿后需核对引用产线并发布，质量未通过可归档但不可发布。"
        onClose={closeBaselineForm}
        width={700}
        testId="baseline-form"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={closeBaselineForm} disabled={busyKey === 'save-baseline'}>取消</button>
            <LoadingButton
              busy={busyKey === 'save-baseline'}
              onClick={() => void submitBaselineDraft()}
              disabled={!formRecipe}
              data-testid="btn-save-baseline-draft"
            >保存草稿</LoadingButton>
          </>
        )}
      >
        {formError && <AlertBar tone="err"><span data-testid="baseline-form-error">{formError}</span></AlertBar>}

        <div className="m-row-between" style={{ marginBottom: 10 }}>
          <div className="v3-help">测试规模须与配方拓扑/单元一致；双维吞吐必须为正，命中率 0–100%。</div>
          <button className="v3-btn ghost sm" data-testid="btn-fill-baseline-sample" disabled={!formRecipe} onClick={fillFormSample}>
            一键填入样例（1 台 8 卡 / 50,000 / 70% / 10,000）
          </button>
        </div>

        {formRecipeOptions.length === 0 && (
          <AlertBar tone="err">
            暂无可录入基线的配方。请先在 P07 生产配方新建或复制配方。
            <div style={{ marginTop: 6 }}>
              <button className="v3-btn sm" onClick={() => { closeBaselineForm(); navigate('/models/recipes'); }}>去 P07 生产配方</button>
            </div>
          </AlertBar>
        )}

        <DrawerSection title="配方与基础" desc="选择配方（按当前配方版本录入）；记录测试日期与人员。">
          <div className="v3-form-grid">
            <div className="v3-field full">
              <label className="v3-label">配方（按当前版本）<span className="req">*</span></label>
              <select
                className="v3-select"
                name="baselineRecipeId"
                value={form.recipeId}
                onChange={(e) => changeFormRecipe(e.target.value)}
              >
                <option value="">请选择配方</option>
                {formRecipeOptions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id} · {r.name} · v{r.version} · {topologyLabel(r.topology)} · {recipeModelLabel(state, r)}
                  </option>
                ))}
              </select>
              {formRecipe && (
                <div className="v3-help" data-testid="baseline-form-image-context">
                  配方状态：{formRecipe.status} · 模型版本 {formVersion ? `${formVersion.version}（${formVersion.status === 'valid' ? '可用' : formVersion.status === 'pending' ? '待校验' : formVersion.status === 'invalid' ? '校验失败' : '停用'}）` : '—'}
                  {' · '}机型 {formRecipe.chipLabel}（{formRecipe.vendor} / {formRecipe.chipModel}）
                  {' · '}推理框架 {formRecipe.engine} {formRecipe.engineVersion}
                  {' · '}运行环境 {formRecipe.runtime || '—'} {formRecipe.runtimeVersion || ''}
                  {' · '}推理镜像 {formRecipe.imageVersionId ? (formImage ? `${formImage.id} ${formImage.name}（版本 ${formImage.version} · tag ${formImage.tag} · ${formImage.status === 'disabled' ? '已停用' : formImage.status === 'enabled' ? '已启用' : formImage.status}）` : `${formRecipe.imageVersionId}（不存在）`) : '未选择'}
                </div>
              )}
            </div>
            <div className="v3-field">
              <label className="v3-label">测试日期<span className="req">*</span></label>
              <input
                className="v3-input"
                type="date"
                name="testedAt"
                value={form.testedAt}
                onChange={(e) => setForm((f) => ({ ...f, testedAt: e.target.value }))}
              />
            </div>
            <div className="v3-field">
              <label className="v3-label">测试人员<span className="req">*</span></label>
              <input
                className="v3-input"
                name="testedBy"
                placeholder="如 李娜"
                value={form.testedBy}
                onChange={(e) => setForm((f) => ({ ...f, testedBy: e.target.value }))}
              />
            </div>
          </div>
          {formRecipe && formEffective && (
            <AlertBar tone="warn">
              该配方版本 v{formRecipe.version} 已有有效基线 <strong>{formEffective.code}</strong>（输入 {fmtInt(formEffective.inputThroughput)} / 命中 {fmtPercentRaw(formEffective.hitRatePct)} / 输出 {fmtInt(formEffective.outputThroughput)}）。
              新基线发布后将替换并归档旧基线，已投产产线保留原快照原值；同一配方版本仅一组有效基线。
            </AlertBar>
          )}
          {formRecipe && formVersion && formVersion.status !== 'valid' && (
            <AlertBar tone="warn">
              配方模型版本当前不可用：可保存基线草稿，但发布前需先在 P06 完成模型版本校验并确保推理框架兼容。
            </AlertBar>
          )}
          {formRecipe && !formImageCheck.ok && (
            <AlertBar tone="err">
              <span data-testid="baseline-form-image-invalid">配方推理镜像校验未通过（可保存基线草稿，但发布/替换将被底座拒绝）：{formImageCheck.reason}</span>
            </AlertBar>
          )}
        </DrawerSection>

        <DrawerSection title="测试规模与负载条件" desc="节点与卡数 / 测试规模须与配方拓扑与角色一致；输入/输出长度、并发与缓存条件来自同一测试场景。">
          <div className="m-grid-2-tight">
            <div className="v3-field">
              <label className="v3-label">测试规模（节点与卡数）</label>
              {formRecipe?.topology === 'pd' ? (
                <div className="m-row">
                  <div className="v3-field" style={{ flex: 1 }}>
                    <span className="v3-help">P 节点数</span>
                    <input
                      className="v3-input"
                      type="number"
                      min={1}
                      step={1}
                      name="pNodes"
                      value={form.pNodes}
                      onChange={(e) => setForm((f) => ({ ...f, pNodes: e.target.value }))}
                    />
                  </div>
                  <div className="v3-field" style={{ flex: 1 }}>
                    <span className="v3-help">D 节点数</span>
                    <input
                      className="v3-input"
                      type="number"
                      min={1}
                      step={1}
                      name="dNodes"
                      value={form.dNodes}
                      onChange={(e) => setForm((f) => ({ ...f, dNodes: e.target.value }))}
                    />
                  </div>
                </div>
              ) : (
                <div className="m-row">
                  <div className="v3-field" style={{ flex: 1 }}>
                    <span className="v3-help">节点数</span>
                    <input
                      className="v3-input"
                      type="number"
                      min={1}
                      step={1}
                      name="scaleNodes"
                      value={form.nodes}
                      onChange={(e) => {
                        const nodes = e.target.value;
                        const cardsPer = formRecipe?.roleSpec.mixed?.cardsPerNode ?? 8;
                        const n = parseIntField(nodes);
                        setForm((f) => ({ ...f, nodes, cards: n !== null ? String(n * cardsPer) : f.cards }));
                      }}
                    />
                  </div>
                  <div className="v3-field" style={{ flex: 1 }}>
                    <span className="v3-help">卡数</span>
                    <input
                      className="v3-input"
                      type="number"
                      min={1}
                      step={1}
                      name="scaleCards"
                      value={form.cards}
                      onChange={(e) => setForm((f) => ({ ...f, cards: e.target.value }))}
                    />
                  </div>
                </div>
              )}
              <div className="v3-help" data-testid="baseline-scale-hint">{formScalePreview}</div>
            </div>
            <div className="v3-field">
              <label className="v3-label">输入 / 输出长度（Token）</label>
              <div className="m-row">
                <input
                  className="v3-input"
                  type="number"
                  min={1}
                  step={1}
                  name="inputLen"
                  placeholder="输入长度 1024"
                  value={form.inputLen}
                  onChange={(e) => setForm((f) => ({ ...f, inputLen: e.target.value }))}
                  aria-label="输入长度"
                />
                <input
                  className="v3-input"
                  type="number"
                  min={1}
                  step={1}
                  name="outputLen"
                  placeholder="输出长度 256"
                  value={form.outputLen}
                  onChange={(e) => setForm((f) => ({ ...f, outputLen: e.target.value }))}
                  aria-label="输出长度"
                />
              </div>
            </div>
            <div className="v3-field">
              <label className="v3-label">并发<span className="req">*</span></label>
              <input
                className="v3-input"
                type="number"
                min={1}
                step={1}
                name="concurrency"
                value={form.concurrency}
                onChange={(e) => setForm((f) => ({ ...f, concurrency: e.target.value }))}
              />
            </div>
            <div className="v3-field">
              <label className="v3-label">缓存条件</label>
              <input
                className="v3-input"
                name="cacheCondition"
                placeholder="如 前缀缓存命中 70%"
                value={form.cacheCondition}
                onChange={(e) => setForm((f) => ({ ...f, cacheCondition: e.target.value }))}
              />
            </div>
          </div>
        </DrawerSection>

        <DrawerSection title="吞吐与质量" desc="输入吞吐包含命中部分；双维吞吐必须为正，命中率 0–100%；质量未通过可归档不可发布。">
          <div className="v3-form-grid">
            <div className="v3-field">
              <label className="v3-label">输入吞吐（Token/s）<span className="req">*</span></label>
              <input
                className="v3-input"
                type="number"
                min={0}
                step={1}
                name="inputThroughput"
                placeholder="如 50000"
                value={form.inputThroughput}
                onChange={(e) => setForm((f) => ({ ...f, inputThroughput: e.target.value }))}
              />
              <div className="v3-help">必须为正数（包含命中部分）。</div>
            </div>
            <div className="v3-field">
              <label className="v3-label">命中率（%）<span className="req">*</span></label>
              <input
                className="v3-input"
                type="number"
                min={0}
                max={100}
                step={0.1}
                name="hitRatePct"
                placeholder="如 70"
                value={form.hitRatePct}
                onChange={(e) => setForm((f) => ({ ...f, hitRatePct: e.target.value }))}
              />
              <div className="v3-help">0–100 之间的百分比。</div>
            </div>
            <div className="v3-field">
              <label className="v3-label">输出吞吐（Token/s）<span className="req">*</span></label>
              <input
                className="v3-input"
                type="number"
                min={0}
                step={1}
                name="outputThroughput"
                placeholder="如 10000"
                value={form.outputThroughput}
                onChange={(e) => setForm((f) => ({ ...f, outputThroughput: e.target.value }))}
              />
              <div className="v3-help">必须为正数；与输入吞吐来自同一测试场景。</div>
            </div>
            <div className="v3-field">
              <label className="v3-label">质量结论<span className="req">*</span></label>
              <select
                className="v3-select"
                name="qualityResult"
                value={form.qualityResult}
                onChange={(e) => setForm((f) => ({ ...f, qualityResult: e.target.value as BaselineFormState['qualityResult'] }))}
              >
                <option value="pass">通过（pass）</option>
                <option value="pending">待判定（pending）</option>
                <option value="fail">未通过（fail，可归档不可发布）</option>
              </select>
            </div>
            <div className="v3-field full">
              <label className="v3-label">报告引用</label>
              <input
                className="v3-input m-mono"
                name="reportRef"
                placeholder="mock://reports/QA-01.pdf"
                value={form.reportRef}
                onChange={(e) => setForm((f) => ({ ...f, reportRef: e.target.value }))}
              />
              <div className="v3-help">留空由系统生成 mock://reports/&lt;基线编号&gt;.pdf。</div>
            </div>
          </div>
          {form.qualityResult === 'fail' && (
            <AlertBar tone="warn">质量结论为未通过：保存后仅可归档，不可发布为有效基线；请回到配方修改后重新录入 QA。</AlertBar>
          )}
        </DrawerSection>
      </Drawer>

      {/* 发布/替换确认 */}
      <ConfirmDialog
        open={!!publishTarget}
        title={publishTarget ? (publishTargetExisting ? `替换有效基线 · ${publishTargetExisting.code} → ${publishTarget.code}` : `发布 QA 基线 · ${publishTarget.code}`) : '发布 QA 基线'}
        onCancel={() => setPublishConfirmId(null)}
        onConfirm={() => void confirmPublishBaseline()}
        confirmLabel={publishTargetExisting ? '确认替换并发布' : '确认发布'}
        busy={busyKey === 'publish-baseline'}
        testId="confirm-publish-baseline-dialog"
        confirmTestId="confirm-publish-baseline"
        cancelTestId="cancel-publish-baseline"
      >
        {publishTarget && (
          <>
            <div style={{ marginBottom: 8 }}>
              将发布基线 <strong>{publishTarget.code}</strong>（配方 {publishTarget.recipeId} v{publishTarget.recipeVersion}，{fmtScale(publishTarget.testScale)}，
              输入 {fmtInt(publishTarget.inputThroughput)} / 命中 {fmtPercentRaw(publishTarget.hitRatePct)} / 输出 {fmtInt(publishTarget.outputThroughput)}，
              <QualityTag result={publishTarget.qualityResult} />）。
            </div>
            {publishTargetExisting && (
              <AlertBar tone="warn">
                该配方版本已有有效基线 <strong>{publishTargetExisting.code}</strong>（输入 {fmtInt(publishTargetExisting.inputThroughput)} / 命中 {fmtPercentRaw(publishTargetExisting.hitRatePct)} / 输出 {fmtInt(publishTargetExisting.outputThroughput)}）。
                替换后旧基线将归档为“被替换”，同一配方版本仅保留一组有效基线；已投产产线保留原投产快照/原值，可在旧基线详情对照历史。
              </AlertBar>
            )}
            <div className="m-section-title" style={{ marginBottom: 6, marginTop: 10 }}>引用产线（{publishTargetLines.length} 条）</div>
            <div className="m-affect-list">
              {publishTargetLines.length === 0 ? (
                <div className="m-affect-item v3-muted">暂无引用产线；发布后新产线可在 P11 选择此配方。</div>
              ) : publishTargetLines.map((l) => (
                <div key={l.id} className="m-affect-item" data-testid="publish-ref-line">
                  <div className="m-row-between">
                    <div>
                      <strong>产线 {l.id}</strong> · {l.status === 'running' ? '运行中' : l.status === 'stopped' ? '已停止' : l.status === 'draft' ? '草稿' : l.status === 'offline' ? '已下线' : l.status}
                      <div className="v3-small v3-text-2">当前引用基线 {l.baselineId} · 配方版本 v{l.recipeVersion}</div>
                    </div>
                    <div className="v3-small" style={{ textAlign: 'right' }}>
                      <div>投产快照（原值）</div>
                      <div className="m-mono">{fmtSnapshot(l.baselineSnapshot)}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="v3-help" style={{ marginTop: 8 }}>
              发布前请确认以上引用产线；发布不会改动已投产产线的快照原值（流水线保留投产时基线版本）。
            </div>
            <div className="m-preview" style={{ marginTop: 10 }}>
              <strong>发布后影响：</strong>
              <ul className="m-bullet-list">
                <li>基线 {publishTarget.code} 成为配方 {publishTarget.recipeId} v{publishTarget.recipeVersion} 的唯一有效基线；{publishTargetExisting ? `旧基线 ${publishTargetExisting.code} 归档为“被替换”。` : '该配方版本此前无有效基线。'}</li>
                <li>自动发布配方 {publishTarget.recipeId}（可在 P11 创建产线时选择）。</li>
                <li>引用产线 {publishTargetLines.length} 条保留原投产快照/原值，可在产线详情与基线详情对照历史。</li>
              </ul>
            </div>
          </>
        )}
      </ConfirmDialog>

      {/* 停用基线确认 */}
      <ConfirmDialog
        open={!!disableTarget}
        title={disableTarget ? `停用有效基线 · ${disableTarget.code}` : '停用有效基线'}
        onCancel={() => setDisableConfirmId(null)}
        onConfirm={() => void confirmDisableBaseline()}
        confirmLabel="确认停用"
        tone="danger"
        busy={busyKey === 'disable-baseline'}
        testId="confirm-disable-baseline-dialog"
        confirmTestId="confirm-disable-baseline"
      >
        {disableTarget && (
          <>
            <div style={{ marginBottom: 8 }}>
              将停用当前有效基线 <strong>{disableTarget.code}</strong>（配方 {disableTarget.recipeId} v{disableTarget.recipeVersion}，{disableTargetRecipe?.name || '配方不存在'}）。
            </div>
            <AlertBar tone="warn">
              停用后：配方 {disableTarget.recipeId} 失去有效基线，状态回到“已通过（待新基线）”，不可用于新建产线；已投产产线保留原投产快照，可用产能不受影响，但在新基线发布前无法扩产/新建线。
            </AlertBar>
            <div className="m-section-title" style={{ marginBottom: 6, marginTop: 10 }}>受影响产线（{disableTargetLines.length} 条，保留原快照）</div>
            <div className="m-affect-list">
              {disableTargetLines.length === 0 ? (
                <div className="m-affect-item v3-muted">暂无引用产线。</div>
              ) : disableTargetLines.map((l) => (
                <div key={l.id} className="m-affect-item" data-testid="disable-ref-line">
                  <div className="m-row-between">
                    <div>
                      <strong>产线 {l.id}</strong> · {l.status === 'running' ? '运行中' : l.status}
                      <div className="v3-small v3-text-2">当前引用基线 {l.baselineId}</div>
                    </div>
                    <div className="v3-small" style={{ textAlign: 'right' }}>
                      <div>投产快照（保留原值）</div>
                      <div className="m-mono">{fmtSnapshot(l.baselineSnapshot)}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {!disableTargetEffective && (
              <div className="v3-help" style={{ marginTop: 6 }}>该基线当前不是有效已发布状态。</div>
            )}
          </>
        )}
      </ConfirmDialog>

      {/* 基线详情抽屉 */}
      <Drawer
        open={!!selectedBaseline}
        title={selectedBaseline ? (
          <span>
            QA 基线 {selectedBaseline.code}
            <Tag tone={selectedBaseline.status === 'published' ? 'ok' : selectedBaseline.status === 'draft' ? 'warn' : 'ghost'}>
              {selectedBaseline.status === 'published' ? '已发布' : selectedBaseline.status === 'draft' ? '草稿' : selectedBaseline.status === 'replaced' ? '被替换' : '停用'}
            </Tag>
          </span>
        ) : ''}
        subtitle={selectedBaseline ? (
          <span>
            {selectedRecipe ? `${selectedRecipe.id} · ${selectedRecipe.name}（v${selectedRecipe.version}）` : `${selectedBaseline.recipeId} v${selectedBaseline.recipeVersion}`}
            {' · '}{selectedBaseline.modelId} · {selectedBaseline.versionId}
            {' · '}{topologyLabel(selectedBaseline.topology)}
          </span>
        ) : ''}
        onClose={closeBaselineDetail}
        width={720}
        testId="baseline-detail"
        footer={<button className="v3-btn" onClick={closeBaselineDetail}>关闭</button>}
      >
        {selectedBaseline && (
          <>
            <NoteBar note={detailNote} />

            {selectedRecipe && !selectedImageCheck.ok && (
              <AlertBar tone={selectedBaseline.status === 'published' ? 'warn' : 'err'}>
                <span data-testid="baseline-image-warning">
                  配方推理镜像校验未通过：{selectedImageCheck.reason}
                  {selectedBaseline.status === 'published' ? '（已发布基线/旧产线快照保留；重新发布或替换基线前需修复镜像引用）' : '（发布/替换将被底座拒绝）'}
                </span>
              </AlertBar>
            )}

            {selectedBaseline.status === 'published' && (
              <AlertBar tone="ok">
                当前有效基线（配方 {selectedBaseline.recipeId} v{selectedBaseline.recipeVersion}），已自动发布配方；可供 P11 创建产线选择。
                <div style={{ marginTop: 6 }} className="m-actions">
                  <button
                    className="v3-btn sm"
                    onClick={() => navigate(`/production-line/lines?recipeId=${encodeURIComponent(selectedBaseline.recipeId)}&baselineId=${encodeURIComponent(selectedBaseline.id)}`)}
                  >去 P11 创建产线</button>
                  <button
                    className="v3-btn sm"
                    onClick={() => { setSelectedBaselineId(null); navigate(`/models/recipes?id=${encodeURIComponent(selectedBaseline.recipeId)}`); }}
                  >查看配方</button>
                </div>
              </AlertBar>
            )}

            {selectedBaseline.status === 'replaced' && (
              <AlertBar tone="warn">
                该基线已被替换并归档。已投产产线保留投产时的本基线快照原值；同一配方版本当前有效基线为 <strong>{selectedEffective?.code || '无'}</strong>。
                {selectedEffective && (
                  <div style={{ marginTop: 6 }}>
                    <button className="v3-btn sm" onClick={() => { setSelectedBaselineId(selectedEffective.id); setDetailNote(null); }}>
                      查看当前有效基线 {selectedEffective.code}
                    </button>
                  </div>
                )}
              </AlertBar>
            )}

            {selectedBaseline.status === 'disabled' && (
              <AlertBar tone="warn">
                该基线已停用。配方 {selectedBaseline.recipeId} 当前无有效基线（状态回到已通过，待新基线）；已投产产线保留原投产快照原值。
                {selectedEffective && (
                  <div style={{ marginTop: 6 }}>
                    <button className="v3-btn sm" onClick={() => { setSelectedBaselineId(selectedEffective.id); setDetailNote(null); }}>查看当前有效基线 {selectedEffective.code}</button>
                  </div>
                )}
              </AlertBar>
            )}

            {selectedBaseline.status === 'draft' && (
              <AlertBar tone={selectedPublishBlock ? 'err' : 'info'}>
                {selectedPublishBlock
                  ? `不可发布：${selectedPublishBlock}`
                  : (isReplaceMode
                    ? `草稿待发布：同一配方版本已有有效基线 ${existingEffectiveForReplace?.code}，发布将替换并归档旧基线；点击“替换有效基线”将先列出引用产线并确认。`
                    : '草稿待发布：点击“发布基线”将先列出引用产线并确认；发布后自动发布对应配方。')}
              </AlertBar>
            )}

            <DrawerSection title="发布与状态操作" desc="发布/替换/停用前均列出引用产线并确认；已投产产线保留投产快照原值。">
              {selectedBaseline.status === 'draft' && (
                <>
                  <div className="m-actions">
                    <LoadingButton
                      busy={busyKey === 'publish-baseline'}
                      className={`v3-btn sm ${selectedPublishBlock ? '' : 'primary'}`}
                      data-testid={isReplaceMode ? 'btn-replace-baseline' : 'btn-publish-baseline'}
                      disabled={!!selectedPublishBlock}
                      onClick={() => setPublishConfirmId(selectedBaseline.id)}
                    >{isReplaceMode ? `替换有效基线（${existingEffectiveForReplace?.code}）` : '发布基线'}</LoadingButton>
                    <button
                      className="v3-btn ghost sm"
                      onClick={() => { setSelectedBaselineId(null); openBaselineForm(selectedBaseline.recipeId); }}
                    >重新录入基线</button>
                  </div>
                  {selectedPublishBlock && (
                    <div className="m-msg err" data-testid="baseline-publish-block-reason">{selectedPublishBlock}</div>
                  )}
                  {!selectedPublishBlock && (
                    <div className="m-msg muted" style={{ marginTop: 6 }}>
                      发布前将弹出确认框，列出引用产线 {selectedLines.length} 条并展示影响；确认后基线生效并自动发布配方 {selectedBaseline.recipeId}。
                    </div>
                  )}
                </>
              )}

              {selectedBaseline.status === 'published' && (
                <>
                  <div className="m-actions">
                    <button
                      className="v3-btn sm"
                      data-testid="btn-disable-baseline"
                      onClick={() => setDisableConfirmId(selectedBaseline.id)}
                    >停用基线</button>
                    <button
                      className="v3-btn sm"
                      data-testid="btn-new-replace-baseline"
                      onClick={() => { setSelectedBaselineId(null); openBaselineForm(selectedBaseline.recipeId); }}
                    >新建替换基线</button>
                  </div>
                  <div className="m-msg muted">停用前将弹出确认框，列出引用产线 {selectedLines.length} 条并展示影响；停用后配方退回“已通过（待新基线）”。</div>
                </>
              )}

              {(selectedBaseline.status === 'replaced' || selectedBaseline.status === 'disabled') && (
                <div className="m-msg muted">该基线已归档/停用，不能再发布或停用；如需更新请为配方当前版本新建基线。</div>
              )}
            </DrawerSection>

            <DrawerSection title="基线信息与测试条件">
              <KeyValue
                cols={2}
                items={[
                  { label: '基线编号', value: <span className="m-mono">{selectedBaseline.code}</span> },
                  { label: '状态', value: <span className="m-row"><Tag tone={selectedBaseline.status === 'published' ? 'ok' : selectedBaseline.status === 'draft' ? 'warn' : 'ghost'}>{selectedBaseline.status === 'published' ? '已发布' : selectedBaseline.status === 'draft' ? '草稿' : selectedBaseline.status === 'replaced' ? '被替换' : '停用'}</Tag>{selectedEffective?.id === selectedBaseline.id && <Tag tone="brand">当前有效</Tag>}</span> },
                  { label: '配方 / 版本', value: selectedRecipe ? `${selectedRecipe.id} · ${selectedRecipe.name}（v${selectedBaseline.recipeVersion}）` : `${selectedBaseline.recipeId}（配方不存在）` },
                  { label: '模型 / 版本', value: `${selectedBaseline.modelId} · ${selectedBaseline.versionId}` },
                  { label: '配方机型', value: selectedRecipe ? `${selectedRecipe.chipLabel}（${selectedRecipe.vendor} / ${selectedRecipe.chipModel}）` : '—' },
                  { label: '推理框架', value: selectedRecipe ? `${selectedRecipe.engine} ${selectedRecipe.engineVersion}` : '—' },
                  { label: '运行环境', value: selectedRecipe ? `${selectedRecipe.runtime || '—'} ${selectedRecipe.runtimeVersion || ''}`.trim() : '—' },
                  {
                    label: '推理镜像（版本 + tag）',
                    value: selectedRecipe ? (
                      selectedRecipe.imageVersionId ? (
                        <span data-testid="baseline-image-context">
                          {selectedImage ? (
                            <>
                              <span className="m-mono">{selectedImage.id}</span> · {selectedImage.name} · 版本 {selectedImage.version} · tag <span className="m-mono">{selectedImage.tag}</span>
                              {selectedImage.status !== 'enabled' && <Tag tone="warn">镜像{selectedImage.status === 'disabled' ? '已停用' : selectedImage.status === 'draft' ? '草稿' : selectedImage.status === 'invalid' ? '校验失败' : '未启用'}</Tag>}
                            </>
                          ) : <span><span className="m-mono">{selectedRecipe.imageVersionId}</span>（镜像不存在）</span>}
                        </span>
                      ) : <span className="v3-muted">未选择推理镜像</span>
                    ) : '—',
                  },
                  { label: '拓扑', value: topologyLabel(selectedBaseline.topology) },
                  { label: '测试规模', value: fmtScale(selectedBaseline.testScale) },
                  { label: '输入吞吐', value: `${fmtInt(selectedBaseline.inputThroughput)} Token/s` },
                  { label: '命中率', value: fmtPercentRaw(selectedBaseline.hitRatePct) },
                  { label: '输出吞吐', value: `${fmtInt(selectedBaseline.outputThroughput)} Token/s` },
                  { label: '质量结论', value: <QualityTag result={selectedBaseline.qualityResult} /> },
                  { label: '报告引用', value: <span className="m-mono">{selectedBaseline.reportRef}</span> },
                  { label: '测试日期 / 人员', value: `${selectedBaseline.testedAt.replace('T', ' ').slice(0, 10)} · ${selectedBaseline.testedBy}` },
                  { label: '发布人 / 发布时间', value: selectedBaseline.publishedAt ? `${selectedBaseline.publishedBy || '—'} · ${selectedBaseline.publishedAt.replace('T', ' ').slice(0, 16)}` : '未发布' },
                  { label: '负载条件', value: `输入长度 ${fmtInt(selectedBaseline.loadConditions.inputLen)} · 输出长度 ${fmtInt(selectedBaseline.loadConditions.outputLen)} · 并发 ${fmtInt(selectedBaseline.loadConditions.concurrency)}` },
                  { label: '缓存条件', value: <span className="m-wrap">{selectedBaseline.loadConditions.cacheCondition}</span> },
                  { label: '创建 / 更新', value: `${selectedBaseline.createdAt.replace('T', ' ').slice(0, 16)} / ${selectedBaseline.updatedAt.replace('T', ' ').slice(0, 16)}` },
                ]}
              />
            </DrawerSection>

            <DrawerSection
              title={`引用产线（${selectedLines.length} 条）`}
              desc="包含同配方产线及投产快照指向本基线的产线；对照当前有效基线，验证替换后旧产线仍可查原值。"
            >
              {selectedLines.length === 0 ? (
                <div className="m-card dim v3-muted">暂无关联产线。发布后可在 P11 创建产线时选择该配方。</div>
              ) : (
                <div className="v3-table-wrap">
                  <table className="v3-table">
                    <thead>
                      <tr>
                        <th>产线</th>
                        <th>状态</th>
                        <th>配方版本</th>
                        <th>当前引用基线</th>
                        <th>投产快照（保留原值）</th>
                        <th>与当前有效基线对照</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedLines.map((l) => {
                        const snap = l.baselineSnapshot;
                        const isOriginal = snap.code === selectedBaseline.code;
                        const sameAsEffective = !!selectedEffective && snap.code === selectedEffective.code;
                        let compareNote = '—';
                        if (selectedEffective) {
                          if (!sameAsEffective) {
                            compareNote = `产线仍按原快照 ${snap.code}：输入 ${fmtInt(snap.inputThroughput)} / 命中 ${fmtPercentRaw(snap.hitRatePct)} / 输出 ${fmtInt(snap.outputThroughput)}；当前有效基线 ${selectedEffective.code}：${fmtInt(selectedEffective.inputThroughput)} / ${fmtPercentRaw(selectedEffective.hitRatePct)} / ${fmtInt(selectedEffective.outputThroughput)}`;
                          } else {
                            compareNote = '与当前有效基线一致';
                          }
                        } else if (l.status === 'running') {
                          compareNote = '当前无有效基线（基线已停用/被替换），产线保留投产快照';
                        }
                        return (
                          <tr key={l.id} data-testid={`baseline-ref-line-${l.id}`}>
                            <td><span className="v3-strong">{l.id}</span><div className="v3-small v3-text-2">{l.clusterId}</div></td>
                            <td><Tag tone={l.status === 'running' ? 'ok' : l.status === 'failed' ? 'err' : 'ghost'}>{l.status === 'running' ? '运行中' : l.status === 'stopped' ? '已停止' : l.status === 'draft' ? '草稿' : l.status === 'offline' ? '已下线' : l.status}</Tag></td>
                            <td>v{l.recipeVersion}</td>
                            <td className="m-mono">{l.baselineId}</td>
                            <td>
                              <span className="m-mono">{fmtSnapshot(snap)}</span>
                              {isOriginal && selectedBaseline.status !== 'published' && <Tag tone="warn">保留原快照</Tag>}
                            </td>
                            <td className="v3-small v3-text-2">
                              {!sameAsEffective && selectedEffective && <Tag tone="warn">保留原快照</Tag>}
                              <div>{compareNote}</div>
                            </td>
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

            <DrawerSection
              title="历史对照（有效 vs 历史基线）"
              desc="同一配方版本仅一组有效基线；下表对照当前有效基线与历史基线（被替换/停用/草稿）的差异。"
            >
              {selectedHistory.length === 0 ? (
                <div className="m-card dim v3-muted">暂无基线历史。</div>
              ) : (
                <>
                  {selectedEffective && selectedBaseline.id !== selectedEffective.id && (
                    <div className="m-subcard" data-testid="baseline-history-diff">
                      <div className="m-row-between" style={{ marginBottom: 6 }}>
                        <div className="v3-strong">本基线 {selectedBaseline.code}（{selectedBaseline.status === 'replaced' ? '被替换' : selectedBaseline.status === 'disabled' ? '停用' : '草稿'}） vs 当前有效基线 {selectedEffective.code}</div>
                        <button className="v3-btn ghost sm" onClick={() => { setSelectedBaselineId(selectedEffective.id); setDetailNote(null); }}>查看有效基线</button>
                      </div>
                      <div className="v3-table-wrap">
                        <table className="m-diff-table">
                          <thead>
                            <tr>
                              <th>指标</th>
                              <th>当前有效 {selectedEffective.code}</th>
                              <th>本基线 {selectedBaseline.code}</th>
                              <th>差异（本基线 − 有效）</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr>
                              <td>输入吞吐 (Token/s)</td>
                              <td>{fmtInt(selectedEffective.inputThroughput)}</td>
                              <td>{fmtInt(selectedBaseline.inputThroughput)}</td>
                              <td>{renderDelta(selectedEffective.inputThroughput, selectedBaseline.inputThroughput)}</td>
                            </tr>
                            <tr>
                              <td>命中率</td>
                              <td>{fmtPercentRaw(selectedEffective.hitRatePct)}</td>
                              <td>{fmtPercentRaw(selectedBaseline.hitRatePct)}</td>
                              <td>{renderDelta(selectedEffective.hitRatePct, selectedBaseline.hitRatePct, true)}</td>
                            </tr>
                            <tr>
                              <td>输出吞吐 (Token/s)</td>
                              <td>{fmtInt(selectedEffective.outputThroughput)}</td>
                              <td>{fmtInt(selectedBaseline.outputThroughput)}</td>
                              <td>{renderDelta(selectedEffective.outputThroughput, selectedBaseline.outputThroughput)}</td>
                            </tr>
                            <tr>
                              <td>测试规模</td>
                              <td>{fmtScale(selectedEffective.testScale)}</td>
                              <td>{fmtScale(selectedBaseline.testScale)}</td>
                              <td>{selectedEffective.testScale.label === selectedBaseline.testScale.label ? <span className="v3-muted">一致</span> : '不同'}</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                      <div className="v3-help" style={{ marginTop: 6 }}>
                        已投产产线保留投产时的原基线快照（见上方“引用产线”），不会自动切换到当前有效基线。
                      </div>
                    </div>
                  )}

                  <div className="v3-table-wrap">
                    <table className="v3-table">
                      <thead>
                        <tr>
                          <th>基线</th>
                          <th>状态</th>
                          <th>配方版本</th>
                          <th>测试规模</th>
                          <th className="num">输入吞吐</th>
                          <th className="num">命中率</th>
                          <th className="num">输出吞吐</th>
                          <th>质量</th>
                          <th>测试人员 / 日期</th>
                          <th>报告</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...selectedHistory].sort((a, b) => {
                          const o = statusOrder[a.status] - statusOrder[b.status];
                          if (o !== 0) return o;
                          return b.updatedAt.localeCompare(a.updatedAt);
                        }).map((b) => {
                          const effRow = selectedEffective?.id === b.id;
                          return (
                            <tr key={b.id} style={b.id === selectedBaseline.id ? { background: 'var(--v3-brand-weak)' } : undefined}>
                              <td>
                                <span className="v3-strong">{b.code}</span>
                                {effRow && <Tag tone="brand">有效</Tag>}
                                {b.id === selectedBaseline.id && <Tag tone="info">当前查看</Tag>}
                              </td>
                              <td><Tag tone={b.status === 'published' ? 'ok' : b.status === 'draft' ? 'warn' : 'ghost'}>{b.status === 'published' ? '已发布' : b.status === 'draft' ? '草稿' : b.status === 'replaced' ? '被替换' : '停用'}</Tag></td>
                              <td>v{b.recipeVersion}</td>
                              <td>{fmtScale(b.testScale)}</td>
                              <td className="num">
                                {fmtInt(b.inputThroughput)}
                                {selectedEffective && !effRow && <div className="v3-small v3-text-2">{renderDelta(selectedEffective.inputThroughput, b.inputThroughput)}</div>}
                              </td>
                              <td className="num">
                                {fmtPercentRaw(b.hitRatePct)}
                                {selectedEffective && !effRow && <div className="v3-small v3-text-2">{renderDelta(selectedEffective.hitRatePct, b.hitRatePct, true)}</div>}
                              </td>
                              <td className="num">
                                {fmtInt(b.outputThroughput)}
                                {selectedEffective && !effRow && <div className="v3-small v3-text-2">{renderDelta(selectedEffective.outputThroughput, b.outputThroughput)}</div>}
                              </td>
                              <td><QualityTag result={b.qualityResult} /></td>
                              <td className="v3-small">
                                <div>{b.testedBy}</div>
                                <div className="v3-muted">{b.testedAt.replace('T', ' ').slice(0, 10)}</div>
                              </td>
                              <td className="m-mono">{b.reportRef}</td>
                              <td>
                                {b.id !== selectedBaseline.id ? (
                                  <button className="v3-btn ghost sm" onClick={() => { setSelectedBaselineId(b.id); setDetailNote(null); }}>查看</button>
                                ) : <span className="v3-muted">—</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="v3-help" style={{ marginTop: 6 }}>
                    对照说明：历史基线数值旁的差异以当前有效基线为基准（有效 − 历史以“本基线 − 有效”标注于对照卡）；替换后旧产线仍可在“引用产线”查原值。
                  </div>
                </>
              )}
            </DrawerSection>
          </>
        )}
      </Drawer>
    </div>
  );
}