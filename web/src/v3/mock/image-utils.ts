import type { ImageVersion, RecipeRecord, RecipeTemplate, V3State } from './types';
import { normalizeChipModel, normalizeEngine, normalizeVendor } from './depts';

export type RecipeLike = Partial<Pick<RecipeRecord | RecipeTemplate, 'vendor' | 'chipModel' | 'engine' | 'engineVersion' | 'imageVersionId'>>;

/** 镜像与配方机型/厂商/推理框架是否一致（不检查状态）。 */
export function imageMatchesRecipe(image: ImageVersion, recipe: RecipeLike): boolean {
  if (!recipe || !recipe.vendor || !recipe.chipModel) return false;
  if (normalizeVendor(image.vendor) !== normalizeVendor(recipe.vendor)) return false;
  if (normalizeChipModel(image.chipModel) !== normalizeChipModel(recipe.chipModel)) return false;
  if (recipe.engine && normalizeEngine(image.engine) !== normalizeEngine(recipe.engine)) return false;
  if (recipe.engineVersion && image.engineVersion.trim() !== recipe.engineVersion.trim()) return false;
  return true;
}

/** 仅按机型（厂商+具体加速卡型号）匹配，用于“先选机型再选镜像”下拉。 */
export function imageMatchesChip(image: ImageVersion, recipe: RecipeLike): boolean {
  if (!recipe || !recipe.vendor || !recipe.chipModel) return false;
  return normalizeVendor(image.vendor) === normalizeVendor(recipe.vendor)
    && normalizeChipModel(image.chipModel) === normalizeChipModel(recipe.chipModel);
}

export interface ImageDerivedFields {
  engine: string;
  engineVersion: string;
  runtime: string;
  runtimeVersion: string;
}

export function deriveFromImage(image: ImageVersion): ImageDerivedFields {
  return {
    engine: image.engine,
    engineVersion: image.engineVersion,
    runtime: image.runtime,
    runtimeVersion: image.runtimeVersion,
  };
}

export function syncImagesAlias(state: V3State): void {
  state.images = JSON.parse(JSON.stringify(state.imageVersions || []));
}

export const EMPTY_DERIVED: ImageDerivedFields = { engine: '', engineVersion: '', runtime: '', runtimeVersion: '' };

type DerivedCarrier = {
  engine?: string;
  engineVersion?: string;
  runtime?: string;
  runtimeVersion?: string;
  imageVersionId?: string | null;
  imageRef?: string;
};

export function applyImageDerived<T extends DerivedCarrier>(target: T, image: ImageVersion): T {
  return { ...target, ...deriveFromImage(image), imageVersionId: image.id, imageRef: `${image.repoUrl}:${image.tag}` };
}

export function clearImageDerived<T extends DerivedCarrier>(target: T): T {
  return { ...target, ...EMPTY_DERIVED, imageRef: '' };
}

/** 从镜像集合中按配方机型/框架找一条已启用镜像（旧数据回填用，engineVersion 省略时忽略版本）。 */
export function findMatchingImage(images: ImageVersion[], recipe: RecipeLike, opts: { requireEngineVersion?: boolean } = {}): ImageVersion | null {
  if (!Array.isArray(images)) return null;
  const candidates = images.filter((img) => img && img.status === 'enabled' && imageMatchesRecipe(img, {
    vendor: recipe.vendor,
    chipModel: recipe.chipModel,
    engine: recipe.engine,
    engineVersion: opts.requireEngineVersion === false ? undefined : recipe.engineVersion,
  }));
  if (candidates.length) return candidates[0];
  if (opts.requireEngineVersion === false) {
    const chipOnly = images.filter((img) => img && img.status === 'enabled' && imageMatchesChip(img, recipe) && (!recipe.engine || normalizeEngine(img.engine) === normalizeEngine(recipe.engine)));
    if (chipOnly.length) return chipOnly.find((img) => normalizeEngine(img.engine) === normalizeEngine(recipe.engine)) || chipOnly[0];
  }
  return null;
}