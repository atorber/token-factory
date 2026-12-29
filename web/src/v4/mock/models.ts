
import type { ImageVersion, Model, ModelCategory, ModelVersion, QaBaseline, QaRecord, RecipeVersion, SceneBaseline, V4State, Vec, WeightVersion } from './types';
import { ledgerAt, lineCapacityDetailAt, vAdd, vSub, vSubClampZero } from './core';
import { tx } from './store';

export const modelCategories: ModelCategory[] = ['文本生成', '图像生成', '视频生成', '语音合成', '语音识别', '向量嵌入', '重排序', '其他'];
interface ModelsExtension {
  checkedImages: Record<string, boolean>;
  checkedWeights: Record<string, boolean>;
  checkedRecipes: Record<string, boolean>;
  copiedFrom: Record<string, string>;
  reportLinks: Record<string, string[]>;
  qaScale?: Record<string, { scaleNodes: number; cards: number }>;
}
type VersionInput = Pick<ModelVersion, 'modelId' | 'version' | 'maxContext' | 'maxOutput' | 'notes'> & Partial<Pick<ModelVersion, 'releaseDate' | 'capabilities'>>;
type WeightInput = Omit<WeightVersion, 'id' | 'status'>;
type ImageInput = Pick<ImageVersion, 'repo' | 'tag' | 'models' | 'framework'> & Partial<Omit<ImageVersion, 'id' | 'createdAt' | 'repo' | 'tag' | 'models' | 'framework'>>;
type RecipeInput = Pick<RecipeVersion, 'modelVersionId' | 'weightId' | 'imageId' | 'name'> &
  Partial<Pick<RecipeVersion, 'code' | 'version' | 'nodeModel' | 'instanceSpec' | 'parallel' | 'inference' | 'advanced'> & { maxContext: number }>;
type QaInput = Pick<QaRecord, 'recipeVersionId'> & Partial<Omit<QaRecord, 'id' | 'recipeVersionId'>> &
  { scaleNodes?: number; cards?: number };
interface BaselineInput {
  recipeVersionId: string;
  recordId?: string;
  name?: string;
  throughput?: Vec;
  hitRate?: number;
  effectiveFrom?: string;
  reason?: string;
}

function ext(state: V4State, write = false): ModelsExtension {
  const value = (state.ext.models as ModelsExtension | undefined) ?? {
    checkedImages: {}, checkedWeights: {}, checkedRecipes: {}, copiedFrom: {}, reportLinks: {},
  };
  if (write) state.ext.models = value;
  return value;
}
function next(prefix: string, existing: { id: string }[]) {
  let index = existing.length + 1;
  while (existing.some((item) => item.id === prefix + String(index).padStart(2, '0'))) index++;
  return prefix + String(index).padStart(2, '0');
}
function requireItem<T extends { id: string }>(items: T[], id: string, label: string): T {
  const item = items.find((x) => x.id === id);
  if (!item) throw new Error(label + '不存在：' + id);
  return item;
}
function write<T>(action: string, objectType: string, id: string, work: (s: V4State) => T, reason?: string) {
  return tx(work, { action, objectType, objectId: id, dedupeKey: action + ':' + id, reason });
}
function positiveInteger(n: number | undefined): boolean {
  return typeof n === 'number' && Number.isInteger(n) && n > 0;
}
function textVersion(s: V4State, id: string) {
  const version = requireItem(s.modelVersions, id, '模型版本');
  const model = requireItem(s.models, version.modelId, '模型');
  if (model.category !== '文本生成') throw new Error(model.category + '当前仅支持资产登记和校验，暂不开放配方、评测及在线投产');
  if (version.status === '停用') throw new Error('模型版本已停用');
  return version;
}
function registerVersion(s: V4State, p: VersionInput) {
  const model = requireItem(s.models, p.modelId, '模型');
  const version = p.version.trim();
  if (!version || s.modelVersions.some((v) => v.modelId === model.id && v.version === version)) throw new Error('版本号为空或重复');
  if (model.category === '文本生成' && (!positiveInteger(p.maxContext) || !positiveInteger(p.maxOutput) || p.maxOutput! > p.maxContext!)) {
    throw new Error('文本生成最大上下文和最大输出须为正整数，且输出不能超过上下文');
  }
  const releaseDate = p.releaseDate || s.clock.slice(0, 10);
  if (!Number.isFinite(Date.parse(releaseDate))) throw new Error('发布日期无效');
  const v: ModelVersion = { ...p, id: next('MV', s.modelVersions), version, releaseDate, capabilities: p.capabilities ?? [], status: '已发布' };
  s.modelVersions.push(v);
  return v;
}
function registerWeight(s: V4State, p: WeightInput, status: WeightVersion['status'] = '草稿') {
  requireItem(s.modelVersions, p.modelVersionId, '模型版本');
  if (![p.code, p.precision, p.format, p.storageRef, p.checksum].every((v) => v?.trim()) ||
      !Number.isFinite(p.sizeGb) || p.sizeGb <= 0) throw new Error('请填写权重编号、精度、格式、大小、存储引用和校验值');
  if (s.weights.some((w) => w.code === p.code.trim())) throw new Error('权重编号重复');
  const w: WeightVersion = { ...p, code: p.code.trim(), id: next('W', s.weights), status };
  s.weights.push(w);
  return w;
}
function imageChecked(s: V4State, image: ImageVersion) {
  return ext(s).checkedImages[image.id] ?? (image.status === '已启用' || image.status === '停用');
}
function registerImage(s: V4State, p: ImageInput) {
  const repo = p.repo.trim();
  const tag = p.tag.trim();
  if (!repo || !tag || !p.models.length || !p.framework.trim()) throw new Error('仓库、标签、适配机型、框架必填');
  if (s.images.some((i) => i.repo === repo && i.tag === tag)) throw new Error('镜像仓库与标签已登记，请使用新标签');
  const img: ImageVersion = { ...p, id: next('IMG-', s.images), repo, tag, digest: p.digest ?? '', frameworkVersion: p.frameworkVersion ?? '0.7.2',
    runtime: p.runtime ?? 'CUDA 12.4', status: '草稿', createdAt: s.clock };
  s.images.push(img);
  return img;
}
function references(s: V4State, id: string, kind: 'recipe' | 'image') {
  const recipes = s.recipes.filter((r) => kind === 'image' ? r.imageId === id : r.id === id);
  const lines = s.productionLines.filter((l) => recipes.some((r) => r.id === l.recipeVersionId));
  return { recipes, lines, running: lines.filter((l) => !['已停产', '已归档', '待部署'].includes(l.status)) };
}
function validateRecipe(s: V4State, r: RecipeVersion) {
  const v = textVersion(s, r.modelVersionId);
  const w = requireItem(s.weights, r.weightId, '权重版本');
  const img = requireItem(s.images, r.imageId, '镜像版本');
  if (w.modelVersionId !== v.id || w.status !== '已校验') throw new Error('请选择与模型版本一致且已校验的权重');
  if (img.status !== '已启用' || !img.models.includes(r.nodeModel)) throw new Error('请选择已启用且匹配机型的镜像');
  const spec = r.instanceSpec;
  const machine = s.catalog.machineModels.find((m) => m.model === r.nodeModel);
  if (![spec.nodesPerInstance, spec.cardsPerNode].every(positiveInteger) ||
      (machine && (spec.cardsPerNode > machine.cardsPerNode || (spec.memoryGb ?? 0) > spec.cardsPerNode * machine.memoryGbPerCard))) {
    throw new Error('节点数、单节点卡数或单卡显存要求超出机型规格');
  }
  if (spec.topology === '分离') {
    for (const role of [spec.pSpec, spec.dSpec]) {
      const size = role?.match(/^(\d+) 台 × (\d+) 卡$/);
      if (!size || !positiveInteger(Number(size[1])) || !positiveInteger(Number(size[2])) ||
          (machine && Number(size[2]) > machine.cardsPerNode)) throw new Error('分离部署 P/D 节点数与卡数不匹配机型');
    }
    if (!spec.kvTransport?.trim()) throw new Error('分离部署必须填写 KV 传输条件');
  }
  const { tp, pp, dp, ep } = r.parallel;
  const cards = spec.nodesPerInstance * spec.cardsPerNode;
  if (![tp, pp, dp, ep].every(positiveInteger) || cards % (tp * pp * dp) !== 0 || cards % ep !== 0) {
    throw new Error('并行规模须为正整数并与可用卡数匹配');
  }
  if (img.framework.toLowerCase() === 'mindie' && pp > 1) throw new Error('Mock 镜像能力未确认此 MindIE PP 组合，请更换配置');
  const i = r.inference;
  if (![i.maxContext, i.maxConcurrency, i.batchSize].every(positiveInteger) || i.maxContext > (v.maxContext ?? 0) ||
      i.batchSize > i.maxConcurrency || !Number.isFinite(i.gpuMemUtil) || i.gpuMemUtil <= 0 || i.gpuMemUtil > 1) {
    throw new Error('上下文、并发、批量或显存比例无效');
  }
  const advanced = JSON.stringify(r.advanced ?? {});
  if (/(password|passwd|secret|credential|api[-_]?key|access[-_]?token|authorization|bearer)/i.test(advanced)) throw new Error('高级参数不得包含明文凭据');
  const startup = [r.advanced?.args, r.advanced?.startupArgs].flat().filter((arg): arg is string => typeof arg === 'string').join(' ');
  const structured: Record<string, number> = {
    'tensor-parallel-size': tp, 'pipeline-parallel-size': pp, 'data-parallel-size': dp,
    'max-model-len': i.maxContext, 'max-num-seqs': i.maxConcurrency, 'gpu-memory-utilization': i.gpuMemUtil,
  };
  const flags = startup.matchAll(/--([a-z-]+)(?:\s+|=)([^\s]+)/g);
  for (const [, name, value] of flags) {
    if (Object.hasOwn(structured, name) && Number(value) !== structured[name]) throw new Error('启动参数与结构化配置冲突：--' + name);
  }
}
function registerRecipe(s: V4State, p: RecipeInput, copiedFrom?: RecipeVersion) {
  const v = textVersion(s, p.modelVersionId);
  const img = requireItem(s.images, p.imageId, '镜像版本');
  const nodeModel = p.nodeModel || img.models[0];
  const code = (p.code || next('R', s.recipes)).trim().toUpperCase();
  const version = p.version?.trim() || 'v1';
  if (!code || s.recipes.some((r) => r.code === code && r.version === version)) throw new Error('配方与版本组合已存在');
  const id = s.recipes.some((r) => r.id === code) ? code + '@' + version : code;
  if (s.recipes.some((r) => r.id === id)) throw new Error('配方版本编号重复');
  const count = s.catalog.machineModels.find((m) => m.model === nodeModel)?.cardsPerNode ?? 8;
  const r: RecipeVersion = {
    id, code, version, name: p.name.trim() || nodeModel + ' 混合配方', modelVersionId: v.id, weightId: p.weightId, imageId: img.id, nodeModel,
    instanceSpec: p.instanceSpec ?? { role: '混合', topology: '混合', nodesPerInstance: 1, cardsPerNode: count },
    parallel: p.parallel ?? { tp: count, pp: 1, dp: 1, ep: 1 },
    inference: p.inference ?? { maxContext: p.maxContext || v.maxContext || 32768, maxConcurrency: 32, batchSize: 16, gpuMemUtil: 0.9,
      prefixCache: true, chunkedPrefill: true, speculativeDecoding: false },
    advanced: p.advanced, status: '草稿', createdAt: s.clock, updatedAt: s.clock,
  };
  validateRecipe(s, r);
  s.recipes.push(r);
  if (copiedFrom) ext(s, true).copiedFrom[r.id] = copiedFrom.id;
  return r;
}
function standardAt(s: V4State, id: string, at = s.clock) {
  const instant = Date.parse(at);
  return s.qaBaselines.filter((b) => b.recipeVersionId === id && b.kind === 'standard' &&
    Date.parse(b.effectiveFrom) <= instant && b.points.some((p) => !p.effectiveTo || Date.parse(p.effectiveTo) > instant))
    .sort((a, b) => Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom))[0] ?? null;
}
function qaDimensions(s: V4State, record: QaRecord) {
  const values = ext(s).qaScale?.[record.id];
  const recipe = requireItem(s.recipes, record.recipeVersionId, '配方版本');
  return values ?? { scaleNodes: recipe.instanceSpec.nodesPerInstance, cards: recipe.instanceSpec.nodesPerInstance * recipe.instanceSpec.cardsPerNode };
}
function publishBaseline(s: V4State, p: BaselineInput, kind: QaBaseline['kind']) {
  const r = requireItem(s.recipes, p.recipeVersionId, '配方版本');
  validateRecipe(s, r);
  if (!['待评测', '已发布'].includes(r.status)) throw new Error('请先冻结配方并送评');
  const record = p.recordId ? requireItem(s.qaRecords, p.recordId, '评测记录') :
    [...s.qaRecords].reverse().find((q) => q.recipeVersionId === r.id && q.conclusion === '通过');
  if (!record || record.recipeVersionId !== r.id || record.conclusion !== '通过') throw new Error('须选择同配方版本的通过评测');
  if ((p.throughput && (p.throughput.in !== record.throughput.in || p.throughput.out !== record.throughput.out)) ||
      (p.hitRate !== undefined && p.hitRate !== record.hitRate)) throw new Error('基线指标须与评测实测值一致');
  const previous = kind === 'standard' ? standardAt(s, r.id) : null;
  if (previous && (!p.reason?.trim() || !p.effectiveFrom)) throw new Error('替换基线须填写生效时间和理由');
  const from = p.effectiveFrom || s.clock;
  if (!Number.isFinite(Date.parse(from)) || Date.parse(from) < Date.parse(s.clock)) throw new Error('基线生效时间不能早于当前模拟时间');
  if (kind === 'standard' && s.qaBaselines.some((b) => b.recipeVersionId === r.id && b.kind === 'standard' && Date.parse(b.effectiveFrom) > Date.parse(s.clock))) {
    throw new Error('已有待生效标准基线');
  }
  const id = next('QB-', s.qaBaselines);
  const active = Date.parse(from) === Date.parse(s.clock);
  if (previous) {
    previous.replacedBy = id;
    previous.points.forEach((point) => { point.effectiveTo = from; });
    if (active) previous.status = '历史';
  }
  const baseline: QaBaseline = {
    id, recipeVersionId: r.id, name: p.name || (kind === 'standard' ? '标准基线 ' : '场景基线 ') + r.code,
    kind, publishedAt: s.clock, effectiveFrom: from, status: active ? '生效' : '待生效', replaceReason: p.reason,
    points: [{ id: id + '-P1', ...qaDimensions(s, record), throughput: record.throughput, hitRate: record.hitRate, method: '实测',
      effectiveFrom: from, effectiveTo: null, evidenceRef: record.reportRef || record.id }],
  };
  s.qaBaselines.push(baseline);
  if (kind === 'scene') {
    const scene: SceneBaseline = { id, recipeVersionId: r.id, name: baseline.name, scene: record.scene, load: record.load,
      points: baseline.points, effectiveFrom: from, status: baseline.status, createdAt: s.clock };
    s.sceneBaselines.push(scene);
  }
  if (kind === 'standard' && active) {
    r.status = '已发布';
    r.updatedAt = s.clock;
  }
  return baseline;
}
export const modelsSelectors = {
  models: (s: V4State) => s.models,
  modelVersions: (s: V4State) => s.modelVersions,
  weights: (s: V4State) => s.weights,
  images: (s: V4State) => s.images,
  recipes: (s: V4State) => s.recipes,
  qaRecords: (s: V4State) => s.qaRecords,
  qaBaselines: (s: V4State) => s.qaBaselines,
  sceneBaselines: (s: V4State) => s.sceneBaselines,
  versionsOfModel: (s: V4State, id: string) => s.modelVersions.filter((v) => v.modelId === id),
  weightsOfVersion: (s: V4State, id: string) => s.weights.filter((w) => w.modelVersionId === id),
  isTextModel: (s: V4State, id: string) => s.models.some((m) => m.id === id && m.category === '文本生成'),
  standardBaselineOfRecipe: standardAt,
  recipeDeploymentReasons: (s: V4State, id: string, at = s.clock) => {
    const r = s.recipes.find((item) => item.id === id);
    if (!r) return ['配方版本不存在'];
    const reasons: string[] = [];
    if (r.status !== '已发布') reasons.push('配方尚未发布或已停用');
    if (!standardAt(s, id, at)) reasons.push('无生效标准基线');
    try {
      validateRecipe(s, r);
    } catch (err) {
      reasons.push(err instanceof Error ? err.message : String(err));
    }
    return reasons;
  },
  imageChecked,
  recipeChecked: (s: V4State, id: string) => !!ext(s).checkedRecipes[id],
  recipeParent: (s: V4State, id: string) => s.recipes.find((r) => r.id === ext(s).copiedFrom[id]),
  modelReferences: references,
  qaDimensions,
  qaReports: (s: V4State, q: QaRecord) => [q.reportRef, ...(ext(s).reportLinks[q.id] ?? [])].filter(Boolean),
  filteredImages: (s: V4State, model: string, frame: string, status: string) => s.images.filter((i) =>
    (!model || i.models.includes(model)) && (!frame || i.framework === frame) && (!status || i.status === status)),
  filteredRecipes: (s: V4State, version: string, machine: string, topology: string, status: string) => s.recipes.filter((r) =>
    (!version || r.modelVersionId === version) && (!machine || r.nodeModel === machine) && (!topology || r.instanceSpec.topology === topology) && (!status || r.status === status)),
  filteredQa: (s: V4State, recipe: string, env: string, conclusion: string) => s.qaRecords.filter((q) =>
    (!recipe || q.recipeVersionId === recipe) && (!env || q.environment === env) && (!conclusion || q.conclusion === conclusion)),
  baselineStatus: (s: V4State, b: QaBaseline) => Date.parse(b.effectiveFrom) > Date.parse(s.clock) ? '待生效' :
    b.kind === 'standard' && standardAt(s, b.recipeVersionId)?.id !== b.id ? '历史' : '生效',
  baselineImpact: (s: V4State, q: QaRecord, at = s.clock) => {
    const lines = references(s, q.recipeVersionId, 'recipe').running;
    const scale = qaDimensions(s, q).scaleNodes;
    const proposed = lines.map((line) => {
      const now = lineCapacityDetailAt(s, line, at);
      const exact = line.scale === scale;
      const active = line.status === '生产中' && !now.faulted && !now.paused;
      const estimate = exact ? q.throughput : null;
      const effective = !active && (now.paused || now.affectedNodes.length >= now.scale) ? { in: 0, out: 0 } : active ? estimate : null;
      return { line, now, exact, estimate, effective };
    });
    const products = [...new Set(lines.map((l) => l.productLineId).filter((id): id is string => !!id))];
    const ledgers = products.map((id) => {
      const ledger = ledgerAt(s, id, at);
      const changes = proposed.filter((p) => ledger.lines.some((line) => line.lineId === p.line.id));
      let projected: Vec | null = ledger.effective;
      for (const change of changes) {
        projected = projected && change.effective ? vAdd(vSub(projected, change.now.effective), change.effective) : null;
      }
      return { ...ledger, projected, projectedGap: projected && vSubClampZero(ledger.guaranteed, projected) };
    });
    return { proposed, ledgers };
  },
};

export const modelsActions = {
  addModel(p: { name: string; category?: ModelCategory; vendor?: string; paramScale?: string; architecture?: string; license?: string;
    description?: string; version?: string; precision?: string; maxContext?: number; maxOutput?: number }): Model {
    return write('新增模型', 'model', p.name, (s) => {
      const name = p.name.trim();
      const category = p.category || '文本生成';
      if (!name || !modelCategories.includes(category) || s.models.some((m) => m.name === name)) throw new Error('模型名称为空、重复或类别无效');
      const m: Model = { id: next('M', s.models), name, category, vendor: p.vendor || '待补充', paramScale: p.paramScale || '待补充',
        architecture: p.architecture, license: p.license, description: p.description, createdAt: s.clock, status: '已登记' };
      s.models.push(m);
      if (p.version) {
        const v = registerVersion(s, { modelId: m.id, version: p.version, maxContext: p.maxContext, maxOutput: p.maxOutput });
        registerWeight(s, { modelVersionId: v.id, code: 'W-' + v.id, precision: p.precision || 'BF16', quantization: '无',
          format: 'safetensors', sizeGb: 16, storageRef: 's3://tf-weights/' + v.id, checksum: 'sha256:' + v.id });
      }
      return m;
    });
  },
  addModelVersion: (p: VersionInput) => write('登记模型版本', 'modelVersion', p.modelId, (s) => registerVersion(s, p)),
  setModelVersionEnabled: (id: string, on: boolean) => write(on ? '启用模型版本' : '停用模型版本', 'modelVersion', id, (s) => {
    requireItem(s.modelVersions, id, '模型版本').status = on ? '已发布' : '停用';
  }),
  addWeight: (p: WeightInput) => write('登记权重', 'weight', p.code, (s) => registerWeight(s, p)),
  validateWeight: (id: string) => write('校验权重', 'weight', id, (s) => {
    const w = requireItem(s.weights, id, '权重');
    const metadata = ext(s, true);
    // 种子与已校验权重允许幂等复验（种子展示用校验值可能带省略号）。
    if (metadata.checkedWeights[id] || w.status === '已校验') {
      metadata.checkedWeights[id] = true;
      return;
    }
    if (!/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(w.storageRef) || !/^sha256:[a-z0-9…]+$/i.test(w.checksum)) throw new Error('存储引用或校验值格式不正确');
    metadata.checkedWeights[id] = true;
    if (w.status !== '停用') w.status = '已校验';
  }),
  setWeightEnabled: (id: string, on: boolean) => write(on ? '启用权重' : '停用权重', 'weight', id, (s) => {
    const w = requireItem(s.weights, id, '权重');
    if (on && !ext(s).checkedWeights[id] && w.status !== '已校验') throw new Error('权重须先通过校验');
    if (w.status === '已校验') ext(s, true).checkedWeights[id] = true;
    w.status = on ? '已校验' : '停用';
  }),
  addImage: (p: ImageInput) => write('登记推理镜像', 'image', p.repo + ':' + p.tag, (s) => registerImage(s, p)),
  copyImage: (id: string, p: ImageInput) => write('新建镜像版本', 'image', id, (s) => {
    requireItem(s.images, id, '镜像');
    return registerImage(s, p);
  }),
  validateImage: (id: string) => write('校验推理镜像', 'image', id, (s) => {
    const image = requireItem(s.images, id, '镜像');
    if (image.status === '已启用') return true;
    const ok = /^sha256:[a-z0-9]+$/i.test(image.digest) && !!image.frameworkVersion.trim() && !!image.runtime.trim();
    ext(s, true).checkedImages[id] = ok;
    if (image.status !== '停用') image.status = ok ? '草稿' : '校验失败';
    return ok;
  }),
  setImageEnabled: (id: string, on: boolean) => write(on ? '启用推理镜像' : '停用推理镜像', 'image', id, (s) => {
    const i = requireItem(s.images, id, '镜像');
    if (on && !imageChecked(s, i)) throw new Error('镜像须先通过校验');
    ext(s, true).checkedImages[id] = imageChecked(s, i);
    i.status = on ? '已启用' : '停用';
  }),
  updateDraftRecipe: (id: string, p: RecipeInput) => write('修改配方草稿', 'recipe', id, (s) => {
    const r = requireItem(s.recipes, id, '配方');
    if (r.status !== '草稿') throw new Error('版本已冻结，参数变更须新建版本重新评测');
    const changed: RecipeVersion = {
      ...r, name: p.name.trim() || r.name, modelVersionId: p.modelVersionId, weightId: p.weightId,
      imageId: p.imageId, nodeModel: p.nodeModel || r.nodeModel, instanceSpec: p.instanceSpec ?? r.instanceSpec,
      parallel: p.parallel ?? r.parallel, inference: p.inference ?? r.inference,
      advanced: p.advanced ?? r.advanced, updatedAt: s.clock,
    };
    validateRecipe(s, changed);
    Object.assign(r, changed);
    ext(s, true).checkedRecipes[id] = false;
    return r;
  }),
  addRecipe: (p: RecipeInput) => write('新建配方草稿', 'recipe', p.code || p.name, (s) => registerRecipe(s, p)),
  copyRecipe: (id: string, p: RecipeInput) => write('复制配方草稿', 'recipe', id, (s) => {
    const source = requireItem(s.recipes, id, '配方');
    textVersion(s, source.modelVersionId);
    return registerRecipe(s, p, source);
  }),
  validateRecipe: (id: string) => write('校验配方配置', 'recipe', id, (s) => {
    const r = requireItem(s.recipes, id, '配方');
    validateRecipe(s, r);
    ext(s, true).checkedRecipes[id] = true;
  }),
  submitRecipe: (id: string) => write('冻结配方送评', 'recipe', id, (s) => {
    const r = requireItem(s.recipes, id, '配方');
    if (r.status !== '草稿' || !ext(s).checkedRecipes[id]) throw new Error('须先校验草稿配置');
    validateRecipe(s, r);
    r.status = '待评测';
    r.updatedAt = s.clock;
  }),
  publishRecipe: (id: string) => write('发布配方版本', 'recipe', id, (s) => {
    const r = requireItem(s.recipes, id, '配方');
    validateRecipe(s, r);
    if (!standardAt(s, id) || r.status === '草稿') throw new Error('须先发布生效标准基线');
    r.status = '已发布';
    r.updatedAt = s.clock;
  }),
  disableRecipe: (id: string) => write('停用配方版本', 'recipe', id, (s) => {
    const r = requireItem(s.recipes, id, '配方');
    if (r.status !== '已发布') throw new Error('仅已发布配方可停用');
    r.status = '停用';
    r.updatedAt = s.clock;
  }),
  addQaRecord: (p: QaInput) => write('登记 QA 评测', 'qaRecord', p.recipeVersionId, (s) => {
    const r = requireItem(s.recipes, p.recipeVersionId, '配方版本');
    validateRecipe(s, r);
    if (!['待评测', '已发布'].includes(r.status)) throw new Error('配方须冻结送评后登记 QA');
    const testedAt = p.testedAt || s.clock;
    const throughput = p.throughput ?? { in: 50000, out: 10000 };
    const hitRate = p.hitRate ?? 60;
    const scaleNodes = p.scaleNodes ?? r.instanceSpec.nodesPerInstance;
    const cards = p.cards ?? scaleNodes * r.instanceSpec.cardsPerNode;
    if (!Number.isFinite(Date.parse(testedAt)) || Date.parse(testedAt) > Date.parse(s.clock) ||
        ![throughput.in, throughput.out, hitRate].every(Number.isFinite) || Math.min(throughput.in, throughput.out, hitRate) < 0 ||
        hitRate > 100 || !positiveInteger(scaleNodes) || !positiveInteger(cards)) throw new Error('评测时间、规模、吞吐或命中率无效');
    const rec: QaRecord = { id: next('QA-', s.qaRecords), recipeVersionId: r.id, testedAt, throughput, hitRate,
      environment: p.environment || '标准测试环境', reviewer: p.reviewer || 'QA-值班',
      scale: p.scale || scaleNodes + ' 节点 / ' + cards + ' 卡', scene: p.scene || '标准文本场景',
      load: p.load || '输入 5,000 / 输出 1,000 Token/请求', quality: p.quality || '待人工确认',
      stability: p.stability || '待人工确认', conclusion: p.conclusion || '待复核', reportRef: p.reportRef, notes: p.notes };
    if (rec.conclusion === '通过' && (!p.quality?.trim() || !p.stability?.trim() || throughput.in <= 0 || throughput.out <= 0)) {
      throw new Error('通过评测须记录质量、稳定性和双维吞吐');
    }
    if (rec.conclusion === '不通过' && !p.notes?.trim()) throw new Error('请填写未达标项');
    const metadata = ext(s, true);
    (metadata.qaScale ??= {})[rec.id] = { scaleNodes, cards };
    s.qaRecords.push(rec);
    return rec;
  }),
  linkQaReport: (id: string, ref: string) => write('关联 QA 报告', 'qaRecord', id, (s) => {
    const r = requireItem(s.qaRecords, id, '评测记录');
    const value = ref.trim();
    if (!value || modelsSelectors.qaReports(s, r).includes(value)) throw new Error('报告引用为空或已关联');
    const links = ext(s, true).reportLinks;
    (links[id] ?? (links[id] = [])).push(value);
  }),
  publishStandardBaseline: (p: BaselineInput) => write('发布 QA 标准基线', 'qaBaseline', p.recipeVersionId, (s) => publishBaseline(s, p, 'standard'), p.reason),
  publishSceneBaseline: (p: BaselineInput) => write('发布 QA 场景基线', 'qaBaseline', p.recipeVersionId, (s) => publishBaseline(s, p, 'scene')),
};
export const modelsStubsNote = '模型资产、配方与 QA Mock';
