/**
 * 模型域 Mock（基线 stub，由「算力与模型」Track 替换扩展）。
 * 当前最小实现：模型/版本/权重/镜像/配方/QA/基线的 seed 读取与基础登记动作。
 */
import type { ImageVersion, Model, ModelCategory, ModelVersion, QaBaseline, QaRecord, RecipeVersion, V4State, WeightVersion } from './types';
import { tx } from './store';

export const modelsSelectors = {
  models: (s: V4State) => s.models,
  modelVersions: (s: V4State) => s.modelVersions,
  weights: (s: V4State) => s.weights,
  images: (s: V4State) => s.images,
  recipes: (s: V4State) => s.recipes,
  qaRecords: (s: V4State) => s.qaRecords,
  qaBaselines: (s: V4State) => s.qaBaselines,
  sceneBaselines: (s: V4State) => s.sceneBaselines,
  versionsOfModel: (s: V4State, modelId: string) => s.modelVersions.filter((v) => v.modelId === modelId),
  weightsOfVersion: (s: V4State, versionId: string) => s.weights.filter((w) => w.modelVersionId === versionId),
  standardBaselineOfRecipe: (s: V4State, recipeId: string) => s.qaBaselines.find((b) => b.recipeVersionId === recipeId && b.kind === 'standard' && b.status === '生效') || null,
  isTextModel: (s: V4State, modelId: string) => s.models.find((m) => m.id === modelId)?.category === '文本生成',
};

export const modelsActions = {
  /** 新增模型（可选同时登记首个版本与 BF16 权重）。 */
  addModel(payload: {
    name: string;
    category?: ModelCategory;
    vendor?: string;
    paramScale?: string;
    architecture?: string;
    license?: string;
    description?: string;
    version?: string;
    precision?: string;
    maxContext?: number;
    maxOutput?: number;
  }): Model {
    return tx(
      (draft) => {
        const name = (payload?.name || '').trim();
        if (!name) throw new Error('模型名称必填');
        const category = payload.category || '文本生成';
        const seq = draft.models.length + 1;
        const id = `M${String(seq).padStart(2, '0')}`;
        const model: Model = {
          id,
          name,
          vendor: payload.vendor || '待补充',
          category,
          paramScale: payload.paramScale || '7B',
          architecture: payload.architecture,
          license: payload.license,
          description: payload.description,
          createdAt: draft.clock,
          status: '已登记',
        };
        draft.models.push(model);
        if (payload.version) {
          const mvId = `MV${String(draft.modelVersions.length + 1).padStart(2, '0')}`;
          const mv: ModelVersion = {
            id: mvId,
            modelId: id,
            version: payload.version,
            releaseDate: draft.clock.slice(0, 10),
            capabilities: category === '文本生成' ? ['对话', '长上下文'] : [category],
            maxContext: payload.maxContext ?? (category === '文本生成' ? 32768 : undefined),
            maxOutput: payload.maxOutput ?? (category === '文本生成' ? 8192 : undefined),
            status: '已发布',
          };
          draft.modelVersions.push(mv);
          const w: WeightVersion = {
            id: `W${String(draft.weights.length + 1).padStart(2, '0')}`,
            modelVersionId: mvId,
            code: `W-${id}-${(payload.precision || 'BF16').toUpperCase()}`,
            precision: payload.precision || 'BF16',
            quantization: '无',
            format: 'safetensors',
            sizeGb: 16,
            storageRef: `s3://tf-weights/${id.toLowerCase()}/${mv.version}/bf16`,
            checksum: `sha256:${id}${mvId}`,
            status: '已校验',
          };
          draft.weights.push(w);
        }
        return model;
      },
      { action: '新增模型', objectType: 'model', objectName: payload?.name, after: '模型已登记' },
    );
  },

  /** 登记推理镜像（草稿）。 */
  addImage(payload: { repo: string; tag: string; models: string[]; framework: string; frameworkVersion?: string; runtime?: string; digest?: string; status?: ImageVersion['status'] }): ImageVersion {
    return tx(
      (draft) => {
        if (!payload?.repo || !payload?.tag) throw new Error('镜像仓库与标签必填');
        if (!payload.models || payload.models.length === 0) throw new Error('适配机型必填');
        const id = `IMG-${String(draft.images.length + 1).padStart(2, '0')}`;
        const img: ImageVersion = {
          id,
          repo: payload.repo,
          tag: payload.tag,
          digest: payload.digest || `sha256:${id.toLowerCase()}`,
          models: payload.models,
          framework: payload.framework || 'vLLM',
          frameworkVersion: payload.frameworkVersion || '0.7.2',
          runtime: payload.runtime || 'CUDA 12.4',
          status: payload.status || '草稿',
          createdAt: draft.clock,
        };
        draft.images.push(img);
        return img;
      },
      { action: '登记推理镜像', objectType: 'image', objectName: `${payload?.repo}:${payload?.tag}`, after: '镜像已登记' },
    );
  },

  /** 新建配方草稿（需权重与已启用匹配镜像）。 */
  addRecipe(payload: { code?: string; name: string; modelVersionId: string; weightId: string; imageId: string; nodeModel?: string; maxContext?: number }): RecipeVersion {
    return tx(
      (draft) => {
        const mv = draft.modelVersions.find((v) => v.id === payload.modelVersionId);
        if (!mv) throw new Error('模型版本不存在');
        const model = draft.models.find((m) => m.id === mv.modelId);
        if (model && model.category !== '文本生成') throw new Error(`非文本模型（${model.category}）当前仅登记，不开放配方与投产`);
        const w = draft.weights.find((x) => x.id === payload.weightId);
        if (!w) throw new Error('权重版本不存在');
        const img = draft.images.find((x) => x.id === payload.imageId);
        if (!img) throw new Error('推理镜像不存在');
        if (img.status !== '已启用') throw new Error('推理镜像未启用');
        const nodeModel = payload.nodeModel || img.models[0];
        if (!img.models.includes(nodeModel)) throw new Error('镜像不适配该机型');
        const seq = draft.recipes.length + 1;
        const code = (payload.code || `R${String(seq).padStart(2, '0')}`).toUpperCase();
        if (draft.recipes.some((r) => r.code === code)) throw new Error(`配方编码重复：${code}`);
        const recipe: RecipeVersion = {
          id: code,
          code,
          name: payload.name || `${nodeModel} 混合配方`,
          version: 'v1',
          modelVersionId: mv.id,
          weightId: w.id,
          imageId: img.id,
          nodeModel,
          instanceSpec: { role: '混合', topology: '混合', nodesPerInstance: 1, cardsPerNode: 8 },
          parallel: { tp: 8, pp: 1, dp: 1, ep: 1 },
          inference: {
            maxContext: payload.maxContext || mv.maxContext || 32768,
            maxConcurrency: 32,
            batchSize: 16,
            gpuMemUtil: 0.9,
            prefixCache: true,
            chunkedPrefill: true,
            speculativeDecoding: false,
          },
          status: '草稿',
          createdAt: draft.clock,
          updatedAt: draft.clock,
        };
        draft.recipes.push(recipe);
        return recipe;
      },
      { action: '新建生产配方', objectType: 'recipe', objectName: payload?.name, after: '配方草稿已创建' },
    );
  },

  /** 登记 QA 评测记录。 */
  addQaRecord(payload: { recipeVersionId: string; reviewer?: string; environment?: string; throughput?: { in: number; out: number }; hitRate?: number; conclusion?: QaRecord['conclusion']; scale?: string; scene?: string; reportRef?: string }): QaRecord {
    return tx(
      (draft) => {
        const r = draft.recipes.find((x) => x.id === payload.recipeVersionId);
        if (!r) throw new Error('配方版本不存在');
        const id = `QA-${String(draft.qaRecords.length + 1).padStart(2, '0')}`;
        const rec: QaRecord = {
          id,
          recipeVersionId: r.id,
          environment: payload.environment || '标准测试环境',
          reviewer: payload.reviewer || 'QA-值班',
          testedAt: draft.clock,
          scale: payload.scale || '1 节点 8 卡',
          scene: payload.scene || '标准文本场景',
          load: '输入 5,000 / 输出 1,000 Token/请求，命中率 60%',
          throughput: payload.throughput || { in: 50000, out: 10000 },
          hitRate: payload.hitRate ?? 60,
          quality: '待人工确认',
          stability: '待人工确认',
          conclusion: payload.conclusion || '通过',
          reportRef: payload.reportRef,
        };
        draft.qaRecords.push(rec);
        return rec;
      },
      { action: '登记QA评测', objectType: 'qaRecord', objectId: payload?.recipeVersionId, after: 'QA 评测记录已登记' },
    );
  },

  /** 发布标准基线（同时发布配方）。 */
  publishStandardBaseline(payload: { recipeVersionId: string; name?: string; throughput?: { in: number; out: number }; hitRate?: number }): QaBaseline {
    return tx(
      (draft) => {
        const r = draft.recipes.find((x) => x.id === payload.recipeVersionId);
        if (!r) throw new Error('配方版本不存在');
        const mv = draft.modelVersions.find((v) => v.id === r.modelVersionId);
        if (mv && !draft.models.find((m) => m.id === mv.modelId && m.category === '文本生成')) {
          throw new Error('非文本模型不支持发布标准基线');
        }
        draft.qaBaselines.forEach((b) => {
          if (b.recipeVersionId === r.id && b.kind === 'standard' && b.status === '生效') b.status = '历史';
        });
        const id = `QB-${String(draft.qaBaselines.length + 1).padStart(2, '0')}`;
        const baseline: QaBaseline = {
          id,
          recipeVersionId: r.id,
          kind: 'standard',
          name: payload.name || `标准基线 ${r.code}`,
          points: [
            {
              id: `${id}-P1`,
              scaleNodes: 1,
              cards: 8,
              throughput: payload.throughput || { in: 50000, out: 10000 },
              hitRate: payload.hitRate ?? 60,
              method: '实测',
              effectiveFrom: draft.clock,
              effectiveTo: null,
            },
          ],
          status: '生效',
          publishedAt: draft.clock,
          effectiveFrom: draft.clock,
        };
        draft.qaBaselines.push(baseline);
        r.status = '已发布';
        r.updatedAt = draft.clock;
        return baseline;
      },
      { action: '发布QA标准基线', objectType: 'qaBaseline', objectName: payload?.name, after: '基线发布并生效，配方已发布' },
    );
  },
};

export const modelsStubsNote = 'models.ts 为基线最小实现，后续由算力与模型 Track 扩展。';