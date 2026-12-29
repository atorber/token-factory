import type { ActionResult, ImageVersion, V3State } from './types';
import { ActionContext, fail, nextId, ok, pushAudit } from './actions-utils';
import { imageVersionRelatedRecipes, imageVersionUsageLines } from './selectors';
import { syncImagesAlias } from './image-utils';

const REPO_RE = /^(harbor\.mock\.local\/[A-Za-z0-9._/-]+|mock:\/\/images\/[A-Za-z0-9._/-]+)$/;
const TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REQUIRED_FIELDS: Array<{ key: keyof ImageVersion; label: string }> = [
  { key: 'name', label: '镜像名称' },
  { key: 'repoUrl', label: '镜像仓库地址' },
  { key: 'tag', label: '镜像 tag' },
  { key: 'version', label: '镜像版本' },
  { key: 'vendor', label: '厂商' },
  { key: 'chipModel', label: '加速卡型号' },
  { key: 'engine', label: '推理框架名称' },
  { key: 'engineVersion', label: '推理框架版本' },
  { key: 'runtime', label: '运行环境（CUDA/CANN）' },
  { key: 'runtimeVersion', label: '运行环境版本' },
];

function relatedCount(state: V3State, imageVersionId: string): { recipes: number; lines: number } {
  const recipes = imageVersionRelatedRecipes(state, imageVersionId);
  const lines = imageVersionUsageLines(state, imageVersionId);
  return { recipes: recipes.length, lines: lines.length };
}

function fieldString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : (v === undefined || v === null ? '' : String(v).trim());
}

function collectMissing(image: Partial<ImageVersion>): string[] {
  const missing: string[] = [];
  for (const f of REQUIRED_FIELDS) {
    const val = fieldString(image[f.key] as unknown);
    if (!val) missing.push(f.label);
  }
  return missing;
}

function normalizeRuntime(raw: unknown): string {
  const v = fieldString(raw).toUpperCase();
  if (v === 'CUDA' || v === 'CANN') return v;
  return fieldString(raw);
}

function duplicateCheck(state: V3State, candidate: { repoUrl: string; tag: string; version: string }, excludeId?: string): string | null {
  const dup = (state.imageVersions || []).find((x) => x.id !== excludeId
    && x.repoUrl.trim() === candidate.repoUrl.trim()
    && x.tag.trim() === candidate.tag.trim()
    && x.version.trim() === candidate.version.trim());
  return dup ? `镜像仓库 + tag + 版本已存在（${dup.id} ${dup.repoUrl}:${dup.tag} v${dup.version}）` : null;
}

export interface ImageVersionInput {
  name: string;
  repoUrl: string;
  tag: string;
  version: string;
  vendor: string;
  chipModel: string;
  engine: string;
  engineVersion: string;
  runtime: 'CUDA' | 'CANN' | string;
  runtimeVersion: string;
  source?: 'preset' | 'custom';
}

function normalizeInput(p: Partial<ImageVersionInput>): Pick<ImageVersion, 'name' | 'repoUrl' | 'tag' | 'version' | 'vendor' | 'chipModel' | 'engine' | 'engineVersion' | 'runtime' | 'runtimeVersion'> {
  return {
    name: fieldString(p.name),
    repoUrl: fieldString(p.repoUrl),
    tag: fieldString(p.tag),
    version: fieldString(p.version),
    vendor: fieldString(p.vendor),
    chipModel: fieldString(p.chipModel),
    engine: fieldString(p.engine),
    engineVersion: fieldString(p.engineVersion),
    runtime: normalizeRuntime(p.runtime),
    runtimeVersion: fieldString(p.runtimeVersion),
  };
}

export function registerImageVersion(state: V3State, payload: Partial<ImageVersionInput>, ctx: ActionContext): ActionResult<ImageVersion> {
  const base = normalizeInput(payload || {});
  const missing = collectMissing(base);
  if (missing.length) {
    return fail(`请补全推理镜像必填字段：${missing.join('、')}`, 'VALIDATION', { actionLabel: '登记推理镜像版本', objectType: 'imageVersion', objectName: base.name || '（未命名）' });
  }
  const dup = duplicateCheck(state, base);
  if (dup) return fail(dup, 'DUPLICATE', { actionLabel: '登记推理镜像版本', objectType: 'imageVersion', objectName: base.name });
  const id = nextId(state, 'imageVersion', 'IV-', 2);
  const img: ImageVersion = {
    id, ...base, status: 'draft', validationMessage: '已登记为草稿，待模拟校验',
    source: payload?.source === 'preset' ? 'preset' : 'custom',
    createdAt: state.clock, updatedAt: state.clock,
  };
  state.imageVersions.push(img);
  syncImagesAlias(state);
  pushAudit(state, ctx, { action: 'image.register', actionLabel: '登记推理镜像版本', objectType: 'imageVersion', objectId: img.id, objectName: img.name, after: { ...base, status: img.status } });
  return ok(img);
}

export function updateImageVersionDraft(state: V3State, payload: { imageVersionId: string; patch: Partial<ImageVersionInput> }, ctx: ActionContext): ActionResult<ImageVersion> {
  const img = state.imageVersions.find((x) => x.id === payload?.imageVersionId);
  if (!img) return fail(`未找到推理镜像版本 ${payload?.imageVersionId || ''}`, 'NOT_FOUND', { actionLabel: '编辑推理镜像草稿', objectType: 'imageVersion', objectId: payload?.imageVersionId });
  if (img.status !== 'draft' && img.status !== 'invalid') {
    const why = img.status === 'valid'
      ? '镜像版本已通过校验，不可原地修改'
      : img.status === 'enabled'
        ? '镜像版本已启用，不可原地修改推理框架或任何已发布字段'
        : '镜像版本已停用，不可原地修改';
    return fail(`${why}；请基于此版本新建版本（draft）后重新校验启用`, 'INVALID_STATE', { actionLabel: '编辑推理镜像草稿', objectType: 'imageVersion', objectId: img.id, objectName: img.name });
  }
  const patch = payload.patch || {};
  const before = { ...img };
  const candidate = normalizeInput({ ...img, ...patch } as Partial<ImageVersionInput>);
  const missing = collectMissing(candidate);
  if (missing.length) return fail(`请补全推理镜像必填字段：${missing.join('、')}`, 'VALIDATION', { actionLabel: '编辑推理镜像草稿', objectType: 'imageVersion', objectId: img.id, objectName: img.name });
  const dup = duplicateCheck(state, candidate, img.id);
  if (dup) return fail(dup, 'DUPLICATE', { actionLabel: '编辑推理镜像草稿', objectType: 'imageVersion', objectId: img.id, objectName: img.name });
  const rel = relatedCount(state, img.id);
  if (rel.recipes > 0 || rel.lines > 0) {
    const lockedFields: Array<keyof ImageVersionInput> = ['vendor', 'chipModel', 'engine', 'engineVersion', 'runtime', 'runtimeVersion'];
    const touches = lockedFields.some((k) => patch[k] !== undefined && fieldString(patch[k]) !== fieldString((before as unknown as Record<string, unknown>)[k]));
    if (touches) {
      return fail('镜像版本已被配方/产线引用，不可原地修改推理框架或机型/运行环境；请基于此版本新建版本', 'LOCKED', { actionLabel: '编辑推理镜像草稿', objectType: 'imageVersion', objectId: img.id, objectName: img.name });
    }
  }
  Object.assign(img, candidate);
  img.status = 'draft';
  img.validationMessage = '草稿已修改，待重新校验';
  img.updatedAt = state.clock;
  syncImagesAlias(state);
  pushAudit(state, ctx, { action: 'image.update_draft', actionLabel: '编辑推理镜像草稿', objectType: 'imageVersion', objectId: img.id, objectName: img.name, before: { ...before }, after: { ...candidate, status: img.status } });
  return ok(img);
}

export function createImageVersionFrom(state: V3State, payload: { sourceImageVersionId: string; patch?: Partial<ImageVersionInput> }, ctx: ActionContext): ActionResult<ImageVersion> {
  const src = state.imageVersions.find((x) => x.id === payload?.sourceImageVersionId);
  if (!src) return fail(`未找到来源推理镜像版本 ${payload?.sourceImageVersionId || ''}`, 'NOT_FOUND', { actionLabel: '基于镜像新建版本', objectType: 'imageVersion', objectId: payload?.sourceImageVersionId });
  const base = normalizeInput({ ...src, ...(payload.patch || {}) } as Partial<ImageVersionInput>);
  const missing = collectMissing(base);
  if (missing.length) return fail(`请补全推理镜像必填字段：${missing.join('、')}`, 'VALIDATION', { actionLabel: '基于镜像新建版本', objectType: 'imageVersion', objectName: base.name });
  const dup = duplicateCheck(state, base);
  if (dup) return fail(`新版本需使用不同的 tag 或版本号：${dup}`, 'DUPLICATE', { actionLabel: '基于镜像新建版本', objectType: 'imageVersion', objectName: base.name });
  const id = nextId(state, 'imageVersion', 'IV-', 2);
  const img: ImageVersion = {
    id, ...base, status: 'draft', validationMessage: `基于 ${src.id} 新建草稿，待模拟校验`, source: 'custom',
    createdAt: state.clock, updatedAt: state.clock,
  };
  state.imageVersions.push(img);
  syncImagesAlias(state);
  pushAudit(state, ctx, { action: 'image.clone', actionLabel: '基于镜像新建版本', objectType: 'imageVersion', objectId: img.id, objectName: img.name, after: { from: src.id, ...base, status: img.status } });
  return ok(img);
}

export function validateImageVersion(state: V3State, payload: { imageVersionId: string }, ctx: ActionContext): ActionResult<{ status: 'valid' | 'invalid'; message: string; imageVersion: ImageVersion; unchanged?: boolean }> {
  const img = state.imageVersions.find((x) => x.id === payload?.imageVersionId);
  if (!img) return fail(`未找到推理镜像版本 ${payload?.imageVersionId || ''}`, 'NOT_FOUND', { actionLabel: '校验推理镜像版本', objectType: 'imageVersion', objectId: payload?.imageVersionId });
  if (img.status === 'enabled' || img.status === 'disabled') {
    return fail('已启用/已停用镜像版本不可重新校验；请基于此版本新建版本后校验启用', 'INVALID_STATE', { actionLabel: '校验推理镜像版本', objectType: 'imageVersion', objectId: img.id, objectName: img.name });
  }
  if (img.status === 'valid') {
    return ok({ status: 'valid', message: img.validationMessage || '校验通过', imageVersion: img, unchanged: true });
  }
  const issues: string[] = [];
  const missing = collectMissing(img);
  if (missing.length) issues.push(`必填字段不完整：${missing.join('、')}`);
  if (img.repoUrl && !REPO_RE.test(img.repoUrl)) issues.push(`镜像仓库地址格式无效（需形如 harbor.mock.local/... 或 mock://images/...，当前：${img.repoUrl}）`);
  if (img.tag && !TAG_RE.test(img.tag)) issues.push(`镜像 tag 不合法（仅支持字母数字及 . _ -，且不超过 64 字符，当前：${img.tag}）`);
  if (img.runtime && img.runtime !== 'CUDA' && img.runtime !== 'CANN') issues.push(`运行环境仅支持 CUDA 或 CANN（当前：${img.runtime}）`);
  const dup = duplicateCheck(state, img, img.id);
  if (dup) issues.push(dup);
  const before = { status: img.status, validationMessage: img.validationMessage || null };
  if (issues.length) {
    const message = `模拟校验失败：${issues.join('；')}`;
    img.status = 'invalid';
    img.validationMessage = message;
    img.updatedAt = state.clock;
    syncImagesAlias(state);
    pushAudit(state, ctx, { action: 'image.validate', actionLabel: '校验推理镜像版本', objectType: 'imageVersion', objectId: img.id, objectName: img.name, result: 'fail', before, after: { status: img.status, validationMessage: message }, reason: message });
    return ok({ status: 'invalid', message, imageVersion: img });
  }
  const message = `模拟校验通过：${img.repoUrl}:${img.tag} 可拉取；推理框架 ${img.engine} ${img.engineVersion}，运行环境 ${img.runtime} ${img.runtimeVersion}`;
  img.status = 'valid';
  img.validationMessage = message;
  img.updatedAt = state.clock;
  syncImagesAlias(state);
  pushAudit(state, ctx, { action: 'image.validate', actionLabel: '校验推理镜像版本', objectType: 'imageVersion', objectId: img.id, objectName: img.name, before, after: { status: img.status, validationMessage: message } });
  return ok({ status: 'valid', message, imageVersion: img });
}

export function enableImageVersion(state: V3State, payload: { imageVersionId: string }, ctx: ActionContext): ActionResult<ImageVersion> {
  const img = state.imageVersions.find((x) => x.id === payload?.imageVersionId);
  if (!img) return fail(`未找到推理镜像版本 ${payload?.imageVersionId || ''}`, 'NOT_FOUND', { actionLabel: '启用推理镜像版本', objectType: 'imageVersion', objectId: payload?.imageVersionId });
  if (img.status === 'enabled') return ok(img);
  if (img.status !== 'valid') {
    const why = img.status === 'draft' ? '草稿尚未校验' : img.status === 'invalid' ? '校验失败，请修改草稿后重新校验' : '已停用版本不可直接启用，请基于此版本新建版本后重新校验启用';
    return fail(`仅校验通过的镜像版本可启用：当前${why}`, 'INVALID_STATE', { actionLabel: '启用推理镜像版本', objectType: 'imageVersion', objectId: img.id, objectName: img.name });
  }
  const before = img.status;
  img.status = 'enabled';
  img.updatedAt = state.clock;
  syncImagesAlias(state);
  pushAudit(state, ctx, { action: 'image.enable', actionLabel: '启用推理镜像版本', objectType: 'imageVersion', objectId: img.id, objectName: img.name, before: { status: before }, after: { status: 'enabled' } });
  return ok(img);
}

export function disableImageVersion(state: V3State, payload: { imageVersionId: string }, ctx: ActionContext): ActionResult<ImageVersion> {
  const img = state.imageVersions.find((x) => x.id === payload?.imageVersionId);
  if (!img) return fail(`未找到推理镜像版本 ${payload?.imageVersionId || ''}`, 'NOT_FOUND', { actionLabel: '停用推理镜像版本', objectType: 'imageVersion', objectId: payload?.imageVersionId });
  if (img.status === 'disabled') return ok(img);
  if (img.status !== 'enabled') return fail('仅已启用的镜像版本可停用', 'INVALID_STATE', { actionLabel: '停用推理镜像版本', objectType: 'imageVersion', objectId: img.id, objectName: img.name });
  const before = img.status;
  img.status = 'disabled';
  img.updatedAt = state.clock;
  syncImagesAlias(state);
  const rel = relatedCount(state, img.id);
  pushAudit(state, ctx, { action: 'image.disable', actionLabel: '停用推理镜像版本', objectType: 'imageVersion', objectId: img.id, objectName: img.name, before: { status: before }, after: { status: 'disabled', affectedRecipes: rel.recipes, affectedLines: rel.lines, note: '不修改配方/产线：运行中产线与历史配方引用保留，新部署将被拒绝' } });
  return ok(img);
}

export function deleteImageVersionDraft(state: V3State, payload: { imageVersionId: string }, ctx: ActionContext): ActionResult<{ imageVersionId: string }> {
  const img = state.imageVersions.find((x) => x.id === payload?.imageVersionId);
  if (!img) return fail(`未找到推理镜像版本 ${payload?.imageVersionId || ''}`, 'NOT_FOUND', { actionLabel: '删除推理镜像草稿', objectType: 'imageVersion', objectId: payload?.imageVersionId });
  if (img.status !== 'draft' && img.status !== 'invalid') return fail('仅草稿/校验失败的镜像版本可删除', 'INVALID_STATE', { actionLabel: '删除推理镜像草稿', objectType: 'imageVersion', objectId: img.id, objectName: img.name });
  const rel = relatedCount(state, img.id);
  if (rel.recipes > 0 || rel.lines > 0) return fail('镜像版本已被配方/产线引用，不可删除', 'IN_USE', { actionLabel: '删除推理镜像草稿', objectType: 'imageVersion', objectId: img.id, objectName: img.name });
  state.imageVersions = state.imageVersions.filter((x) => x.id !== img.id);
  syncImagesAlias(state);
  pushAudit(state, ctx, { action: 'image.delete_draft', actionLabel: '删除推理镜像草稿', objectType: 'imageVersion', objectId: img.id, objectName: img.name });
  return ok({ imageVersionId: img.id });
}