import type { ImageVersion, ModelCategory, V3State } from './types';
import { IMAGE_PRESETS } from './seed';
import { deptForAppId } from './depts';
import { deriveFromImage, findMatchingImage } from './image-utils';
import { syncSeq } from './actions-utils';
import { MODEL_CATEGORY_VALUES } from './selectors';

/**
 * 纯函数：将本地旧 v1/v2 Mock 状态迁移为 v3（模型类别 + 去应用 + 推理镜像底座），不读写 localStorage、不重置用户数据。
 * - 模型缺 category 或取值非法时归一为 text_generation（含 M01/M02/M03 与用户自定义旧模型），保留全部用户数据；
 * - 补齐预置推理镜像（imageVersions/images）并按机型/推理框架回填旧配方 imageVersionId 与派生字段；
 * - 为缺 dept 的 grants/guarantees/demands/requests/borrows/usageDays 按 appId 映射补齐部门（保留旧 appId）；
 * - 保留时钟、既有对象、请求、需求、保障、开关、审计、告警不变；仅保证后续新 ID 不冲突（syncSeq）。
 * - 幂等：对已迁移状态再次调用不产生变化。
 */
export function migrateState<T extends V3State>(raw: T): T {
  if (!raw || typeof raw !== 'object') return raw;
  const s = JSON.parse(JSON.stringify(raw)) as T & V3State;
  const apps = Array.isArray(s.apps) ? s.apps : [];

  // 0) 模型类别：旧模型缺 category（或非法值）时归一为 text_generation，保留其它字段与用户数据。
  if (Array.isArray(s.models)) {
    for (const m of s.models) {
      const cat = (m as { category?: unknown }).category;
      if (cat === undefined || cat === null || cat === '' || !(MODEL_CATEGORY_VALUES as string[]).includes(String(cat))) {
        (m as { category: ModelCategory }).category = 'text_generation';
      }
    }
  }

  // 1) 推理镜像：缺 images/imageVersions 时补齐预置镜像（全部已启用）。
  const existing = Array.isArray(s.imageVersions)
    ? s.imageVersions
    : (Array.isArray(s.images) ? s.images : null);
  let imageVersions: ImageVersion[];
  if (!existing || existing.length === 0) {
    imageVersions = JSON.parse(JSON.stringify(IMAGE_PRESETS)) as ImageVersion[];
  } else {
    imageVersions = existing.map((img) => ({
      ...img,
      source: img.source || ((img.id === 'IV-01' || img.id === 'IV-02') ? 'preset' : 'custom'),
    })) as ImageVersion[];
  }
  s.imageVersions = imageVersions;
  s.images = JSON.parse(JSON.stringify(imageVersions)) as ImageVersion[];

  // 2) 配方模板 / 配方：按既有 vendor/chipModel/engine 匹配已启用镜像并回填派生字段。
  if (Array.isArray(s.recipeTemplates)) {
    for (const tpl of s.recipeTemplates) {
      if (!tpl.imageVersionId) {
        const img = findMatchingImage(imageVersions, tpl, { requireEngineVersion: false });
        if (img) {
          tpl.imageVersionId = img.id;
          const d = deriveFromImage(img);
          tpl.engine = img.engine;
          tpl.engineVersion = img.engineVersion;
          tpl.runtime = tpl.runtime || d.runtime;
          tpl.runtimeVersion = tpl.runtimeVersion || d.runtimeVersion;
        }
      } else {
        const img = imageVersions.find((i) => i.id === tpl.imageVersionId);
        if (img) {
          if (!tpl.runtime) tpl.runtime = img.runtime;
          if (!tpl.runtimeVersion) tpl.runtimeVersion = img.runtimeVersion;
        }
      }
    }
  }
  if (Array.isArray(s.recipes)) {
    for (const recipe of s.recipes) {
      if (!recipe.imageVersionId) {
        const img = findMatchingImage(imageVersions, recipe, { requireEngineVersion: false });
        if (img) {
          recipe.imageVersionId = img.id;
          const d = deriveFromImage(img);
          recipe.engine = d.engine;
          recipe.engineVersion = d.engineVersion;
          recipe.runtime = recipe.runtime || d.runtime;
          recipe.runtimeVersion = recipe.runtimeVersion || d.runtimeVersion;
        } else {
          recipe.imageVersionId = null;
        }
      } else {
        const img = imageVersions.find((i) => i.id === recipe.imageVersionId);
        if (img) {
          if (!recipe.runtime) recipe.runtime = img.runtime;
          if (!recipe.runtimeVersion) recipe.runtimeVersion = img.runtimeVersion;
          if (!recipe.engine) recipe.engine = img.engine;
          if (!recipe.engineVersion) recipe.engineVersion = img.engineVersion;
        }
      }
    }
  }

  // 3) 旧 grants / guarantees / demands / requests / borrows 缺 dept 时按 appId 兜底补齐（保留原 appId）。
  if (Array.isArray(s.grants)) {
    for (const g of s.grants) {
      if (!g.dept || !String(g.dept).trim()) g.dept = deptForAppId(g.appId, apps);
    }
  }
  if (Array.isArray(s.guarantees)) {
    for (const g of s.guarantees) {
      if (!g.dept || !String(g.dept).trim()) g.dept = deptForAppId(g.appId, apps);
    }
  }
  if (Array.isArray(s.demands)) {
    for (const d of s.demands) {
      if (!d.dept || !String(d.dept).trim()) d.dept = d.appId ? deptForAppId(d.appId, apps) : '未分配部门';
    }
  }
  if (Array.isArray(s.requests)) {
    for (const r of s.requests) {
      if (!r.dept || !String(r.dept).trim()) r.dept = deptForAppId(r.appId, apps);
    }
  }
  if (Array.isArray(s.borrows)) {
    for (const b of s.borrows) {
      if (!b.lenderDept || !String(b.lenderDept).trim()) b.lenderDept = deptForAppId(b.lenderAppId, apps);
      if (!b.borrowerDept || !String(b.borrowerDept).trim()) b.borrowerDept = deptForAppId(b.borrowerAppId, apps);
    }
  }
  if (s.usageDays && typeof s.usageDays === 'object') {
    for (const day of Object.values(s.usageDays)) {
      if (!day || !Array.isArray(day.rows)) continue;
      for (const row of day.rows) {
        if (!row.dept || !String(row.dept).trim()) row.dept = deptForAppId(row.appId, apps);
      }
    }
  }

  // 4) 实时用量：旧 appId 键补齐部门别名（客服部），保留原键。
  if (!s.realtimeUsage || typeof s.realtimeUsage !== 'object') s.realtimeUsage = {};
  for (const [key, val] of Object.entries({ ...s.realtimeUsage })) {
    if (/^A\d+$/.test(key)) {
      const dept = deptForAppId(key, apps);
      if (dept && !s.realtimeUsage[dept]) s.realtimeUsage[dept] = { ...val };
    }
  }

  // 5) 用户范围：旧 app_owner 的 appIds 范围补齐 depts。
  if (Array.isArray(s.users)) {
    for (const u of s.users) {
      if (u.scope && u.scope !== 'all') {
        if (!Array.isArray(u.scope.depts) || u.scope.depts.length === 0) {
          const depts: string[] = [];
          for (const aid of u.scope.appIds || []) {
            const d = deptForAppId(aid, apps);
            if (d && !depts.includes(d)) depts.push(d);
          }
          if (u.dept && !depts.includes(u.dept) && depts.length === 0) depts.push(u.dept);
          u.scope.depts = depts;
        }
      }
    }
  }

  // 6) version 升级为 3（兼容读取 v1/v2），对齐 seq（只增不减、不破坏旧重复 ID）。
  s.version = 3;
  if (!s.seq || typeof s.seq !== 'object') s.seq = {};
  try { syncSeq(s); } catch { /* noop */ }
  return s;
}