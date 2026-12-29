import type {
  BaselineRecord, DeviceSpec, ImageVersion, RecipeRecord, RecipeTemplate, ScenarioKey, V3State,
  FormExamples, UserRecord, ModelRecord, Center, Factory, NodeRecord, Cluster,
  ResourceGroup, LineRecord, ServiceRecord, AppRecord, GrantRecord, GuaranteeRecord,
  OccupancySegment, LineBindingSegment, PolicyVersion, RequestRecord, BorrowRecord,
} from './types';
import { syncSeq } from './actions-utils';

const T0 = '2026-12-01T00:00:00+08:00';
const YDAY = '2027-01-01';
const TODAY = '2027-01-02';
const CLOCK_START = '2027-01-02T08:00:00+08:00';
const LEASE_END = '2027-12-31T23:59:59+08:00';

export const SCENARIO_STORAGE_KEYS: Record<ScenarioKey, string> = {
  ops: 'tf.v3.mock.v1.scenario.ops',
  fresh: 'tf.v3.mock.v1.scenario.fresh',
};
export const ACTIVE_SCENARIO_KEY = 'tf.v3.mock.v1.active';
export const IDENTITY_STORAGE_KEY = 'tf.v3.mock.v1.identity';
export const STORAGE_PREFIX = 'tf.v3.mock.v1.';

export const DEVICE_CATALOG: DeviceSpec[] = [
  { vendor: 'NVIDIA', model: 'H800', chipLabel: 'NVIDIA H800', cards: 8, hourlyRate: 80, engines: ['vLLM', 'TensorRT-LLM'] },
  { vendor: 'Ascend', model: '910B', chipLabel: '昇腾 910B', cards: 8, hourlyRate: 50, engines: ['MindIE'] },
  { vendor: 'NVIDIA', model: 'A100', chipLabel: 'NVIDIA A100', cards: 8, hourlyRate: 60, engines: ['vLLM'] },
];

export const IMAGE_PRESETS: ImageVersion[] = [
  {
    id: 'IV-01', name: 'NVIDIA H800 vLLM 运行时',
    repoUrl: 'harbor.mock.local/token-factory/vllm-runtime', tag: 'v1.4.2-h800-cu124',
    version: '1.4.2', vendor: 'NVIDIA', chipModel: 'H800',
    engine: 'vLLM', engineVersion: '0.7.2', runtime: 'CUDA', runtimeVersion: '12.4',
    status: 'enabled', validationMessage: '预置镜像校验通过：仓库地址与 tag 可拉取（模拟）', source: 'preset',
    createdAt: '2026-12-01T00:00:00+08:00', updatedAt: '2026-12-01T00:00:00+08:00',
  },
  {
    id: 'IV-02', name: '昇腾 910B MindIE 运行时',
    repoUrl: 'harbor.mock.local/token-factory/mindie-runtime', tag: 'v2.0.1-910b-cann80',
    version: '2.0.1', vendor: '华为', chipModel: '910B',
    engine: 'MindIE', engineVersion: '2.0.RC1', runtime: 'CANN', runtimeVersion: '8.0',
    status: 'enabled', validationMessage: '预置镜像校验通过：仓库地址与 tag 可拉取（模拟）', source: 'preset',
    createdAt: '2026-12-01T00:00:00+08:00', updatedAt: '2026-12-01T00:00:00+08:00',
  },
];

export const RECIPE_TEMPLATES: RecipeTemplate[] = [
  {
    id: 'TPL-R01',
    name: '预置 · Qwen3-32B / H800 / vLLM / 混合',
    source: 'preset',
    vendor: 'NVIDIA',
    chipModel: 'H800',
    chipLabel: 'NVIDIA H800',
    engine: 'vLLM',
    engineVersion: '0.7.2',
    imageVersionId: 'IV-01',
    runtime: 'CUDA',
    runtimeVersion: '12.4',
    imageRef: 'harbor.mock.local/token-factory/vllm-runtime:v1.4.2-h800-cu124',
    topology: 'mixed',
    roleSpec: { mixed: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 } },
    inference: { precision: 'BF16', maxConcurrency: 256, maxContext: 32768, kvCache: 'paged', gpuMemUtil: 0.9 },
    description: '预置混合部署模板，1 台 8 卡为 1 个标准单元；复制产生新配方后需独立录入并发布 QA 基线。',
    recommendedBaseline: {
      inputThroughput: 50000, hitRatePct: 70, outputThroughput: 10000,
      testScale: { label: '1 台 8 卡', nodes: 1, cards: 8 },
    },
  },
  {
    id: 'TPL-R04',
    name: '预置 · Qwen3-8B / H800 / vLLM / 混合',
    source: 'preset',
    vendor: 'NVIDIA',
    chipModel: 'H800',
    chipLabel: 'NVIDIA H800',
    engine: 'vLLM',
    engineVersion: '0.7.2',
    imageVersionId: 'IV-01',
    runtime: 'CUDA',
    runtimeVersion: '12.4',
    imageRef: 'harbor.mock.local/token-factory/vllm-runtime:v1.4.2-h800-cu124',
    topology: 'mixed',
    roleSpec: { mixed: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 } },
    inference: { precision: 'BF16', maxConcurrency: 512, maxContext: 32768, kvCache: 'paged', gpuMemUtil: 0.88 },
    description: '预置轻量模型混合部署模板，1 台 8 卡为 1 个标准单元。',
    recommendedBaseline: {
      inputThroughput: 70000, hitRatePct: 70, outputThroughput: 14000,
      testScale: { label: '1 台 8 卡', nodes: 1, cards: 8 },
    },
  },
];

export const FORM_EXAMPLES: FormExamples = {
  center: { name: '杭州算力中心', code: 'DC01', region: '华东 · 杭州', room: '滨江机房 A', operator: '杭州算力运营有限公司' },
  factory: { name: '杭州一厂', code: 'F01', centerId: 'DC01', owner: '张明', timezone: 'Asia/Shanghai', gatewayUrl: 'mock://gateway/hangzhou-f01' },
  node: { name: 'NV-01', ip: '10.0.1.101', vendor: 'NVIDIA', model: 'H800', cards: 8, hourlyRate: 80, leaseStart: '2026-12-01', leaseEnd: '2027-12-31' },
  model: { name: 'Qwen3-32B', category: 'text_generation', provider: '阿里云通义', params: '32B', maxContext: 32768, description: '通用中文推理模型' },
  modelVersion: { version: 'V1', weightUri: 'mock://weights/M01/V1', format: 'safetensors', sizeGb: 64, precision: 'BF16' },
  recipe: { name: 'Qwen3-32B H800 混合 v1', templateId: 'TPL-R01', engine: 'vLLM', precision: 'BF16', maxConcurrency: 256, maxContext: 32768 },
  baseline: { testScale: '1 台 8 卡', inputThroughput: 50000, hitRatePct: 70, outputThroughput: 10000, concurrency: 64, cacheCondition: '前缀缓存命中 70%', reportRef: 'mock://reports/QA-新.pdf' },
  demand: { name: '办公室 S01 时段保障', dept: '办公室', modelId: 'M01', versionId: 'V1', serviceId: 'S01', input: 120000, output: 24000, hitRatePct: 70, dailyStart: '09:00', dailyEnd: '18:00' },
  app: { name: '新业务助手', dept: '运营部', owner: '部门负责人', description: '旧应用示例（兼容保留）' },
  imageVersion: { name: 'H800 vLLM 运行时（新版本）', repoUrl: 'harbor.mock.local/token-factory/vllm-runtime', tag: 'v1.4.3-h800-cu124', version: '1.4.3', vendor: 'NVIDIA', chipModel: 'H800', engine: 'vLLM', engineVersion: '0.7.2', runtime: 'CUDA', runtimeVersion: '12.4' },
  service: { name: 'qwen3-32b', displayName: 'Qwen3-32B 推理服务', callId: 'qwen3-32b', modelId: 'M01', versionId: 'V1' },
  line: { name: 'L04', modelId: 'M01', versionId: 'V1', recipeId: 'R01', clusterId: 'K-NV', assignments: [{ nodeId: 'NV-01', role: 'mixed' }] },
  prompt: '你好，请介绍一下 Token 工厂 V3 演示。',
};

const USERS: UserRecord[] = [
  { id: 'u-operator', name: '综合操作员', dept: '平台运营', email: 'operator@demo.mock', roles: ['admin', 'compute_admin', 'model_engineer', 'qa', 'planner', 'ops', 'app_owner', 'sys_admin'], scope: 'all', status: 'active', createdAt: T0 },
  { id: 'u-appowner', name: '林晓', dept: '客服部', email: 'linxiao@demo.mock', roles: ['app_owner'], scope: { appIds: ['A01'], depts: ['客服部'] }, status: 'active', createdAt: T0 },
  { id: 'u-zhou', name: '周琳', dept: '产品部', email: 'zhoulin@demo.mock', roles: ['app_owner'], scope: { appIds: ['A02'], depts: ['产品部'] }, status: 'active', createdAt: T0 },
  { id: 'u-chen', name: '陈昊', dept: '办公室', email: 'chenhao@demo.mock', roles: ['app_owner'], scope: { appIds: ['A03'], depts: ['办公室'] }, status: 'active', createdAt: T0 },
  { id: 'u-li', name: '李娜', dept: '质量部', email: 'lina@demo.mock', roles: ['qa'], scope: 'all', status: 'active', createdAt: T0 },
  { id: 'u-wang', name: '王强', dept: '算力运维', email: 'wangqiang@demo.mock', roles: ['compute_admin'], scope: 'all', status: 'active', createdAt: T0 },
  { id: 'u-zhao', name: '赵敏', dept: '生产计划', email: 'zhaomin@demo.mock', roles: ['planner'], scope: 'all', status: 'active', createdAt: T0 },
];

function mixedRole(nodesPerUnit = 1) {
  return { mixed: { nodesPerUnit, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 } };
}
function pdRole(): NonNullable<RecipeRecord['roleSpec']['pd']> {
  return {
    prefill: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 },
    decode: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 },
    kvSupportedUnits: 1,
  };
}

function buildOpsSeed(): V3State {
  const center: Center = {
    id: 'DC01', name: '杭州算力中心', code: 'DC01', region: '华东 · 杭州', room: '滨江机房 A',
    operator: '杭州算力运营有限公司', createdAt: '2026-11-20T10:00:00+08:00', factoryId: 'F01',
  };
  const factory: Factory = {
    id: 'F01', name: '杭州一厂', code: 'F01', centerId: 'DC01', owner: '张明',
    timezone: 'Asia/Shanghai', gatewayUrl: 'mock://gateway/hangzhou-f01', status: 'operating',
    createdAt: T0, updatedAt: T0, ownershipLocked: true, timezoneLocked: true,
  };

  const mkNode = (
    id: string, ip: string, vendor: string, model: string, chipLabel: string, rate: number,
    clusterId: string, groupId: string,
  ): NodeRecord => ({
    id, name: id, centerId: 'DC01', ip, vendor, model, chipLabel, cards: 8, hourlyRate: rate,
    leaseStart: T0, leaseEnd: LEASE_END, factoryId: 'F01', assignedAt: T0,
    clusterId, groupId, health: 'healthy', fault: false, isolated: false, faultNote: null, maintenance: false,
    createdAt: T0,
    history: [{ at: T0, action: '分配并初始化', detail: `分配至 F01，加入 ${clusterId} / ${groupId} 并投产`, actor: '系统初始化' }],
  });

  const nodes: NodeRecord[] = [
    mkNode('NV-01', '10.0.1.101', 'NVIDIA', 'H800', 'NVIDIA H800', 80, 'K-NV', 'G-A'),
    mkNode('NV-02', '10.0.1.102', 'NVIDIA', 'H800', 'NVIDIA H800', 80, 'K-NV', 'G-A'),
    mkNode('NV-03', '10.0.1.103', 'NVIDIA', 'H800', 'NVIDIA H800', 80, 'K-NV', 'G-B'),
    mkNode('NV-04', '10.0.1.104', 'NVIDIA', 'H800', 'NVIDIA H800', 80, 'K-NV', 'G-B'),
    mkNode('AS-01', '10.0.2.101', 'Ascend', '910B', '昇腾 910B', 50, 'K-AS', 'G-C'),
    mkNode('AS-02', '10.0.2.102', 'Ascend', '910B', '昇腾 910B', 50, 'K-AS', 'G-C'),
    mkNode('AS-03', '10.0.2.103', 'Ascend', '910B', '昇腾 910B', 50, 'K-AS', 'G-D'),
    mkNode('AS-04', '10.0.2.104', 'Ascend', '910B', '昇腾 910B', 50, 'K-AS', 'G-D'),
  ];

  const initSteps = (ok: boolean) => [
    { name: '环境准备', status: ok ? 'success' as const : 'pending' as const },
    { name: '加入节点', status: ok ? 'success' as const : 'pending' as const },
    { name: '健康检查', status: ok ? 'success' as const : 'pending' as const },
  ];
  const clusters: Cluster[] = [
    { id: 'K-NV', name: 'NVIDIA 推理集群', vendor: 'NVIDIA', model: 'H800', chipLabel: 'NVIDIA H800', factoryId: 'F01', status: 'ready', envTemplate: 'CUDA 12.4 · vLLM 0.6 模拟环境', createdAt: T0, initializedAt: '2026-12-01T01:00:00+08:00', initSteps: initSteps(true), initError: null },
    { id: 'K-AS', name: '昇腾推理集群', vendor: 'Ascend', model: '910B', chipLabel: '昇腾 910B', factoryId: 'F01', status: 'ready', envTemplate: 'CANN 8.0 · MindIE 1.0 模拟环境', createdAt: T0, initializedAt: '2026-12-01T01:00:00+08:00', initSteps: initSteps(true), initError: null },
  ];
  const groups: ResourceGroup[] = [
    { id: 'G-A', name: 'G-A', clusterId: 'K-NV', createdAt: T0 },
    { id: 'G-B', name: 'G-B', clusterId: 'K-NV', createdAt: T0 },
    { id: 'G-C', name: 'G-C', clusterId: 'K-AS', createdAt: T0 },
    { id: 'G-D', name: 'G-D', clusterId: 'K-AS', createdAt: T0 },
  ];

  const models: ModelRecord[] = [
    {
      id: 'M01', name: 'Qwen3-32B', category: 'text_generation', provider: '阿里云通义', params: '32B', maxContext: 32768,
      description: '通用中文大语言模型（演示）', createdAt: '2026-12-10T09:00:00+08:00',
      versions: [{ id: 'V1', version: 'V1', weightUri: 'mock://weights/M01/V1', format: 'safetensors', sizeGb: 64, precision: 'BF16', status: 'valid', validatedAt: '2026-12-10T10:00:00+08:00', validateNote: '模拟校验通过：权重地址可读', createdAt: '2026-12-10T09:00:00+08:00' }],
    },
    {
      id: 'M02', name: 'DeepSeek-V3', category: 'text_generation', provider: '深度求索', params: '671B (MoE 37B 激活)', maxContext: 65536,
      description: 'MoE 推理模型（演示）', createdAt: '2026-12-10T09:10:00+08:00',
      versions: [{ id: 'V1', version: 'V1', weightUri: 'mock://weights/M02/V1', format: 'safetensors', sizeGb: 1024, precision: 'FP8', status: 'valid', validatedAt: '2026-12-10T10:10:00+08:00', validateNote: '模拟校验通过：权重地址可读', createdAt: '2026-12-10T09:10:00+08:00' }],
    },
    {
      id: 'M03', name: 'Qwen3-8B', category: 'text_generation', provider: '阿里云通义', params: '8B', maxContext: 32768,
      description: '轻量中文推理模型（演示）', createdAt: '2026-12-10T09:20:00+08:00',
      versions: [{ id: 'V1', version: 'V1', weightUri: 'mock://weights/M03/V1', format: 'safetensors', sizeGb: 16, precision: 'BF16', status: 'valid', validatedAt: '2026-12-10T10:20:00+08:00', validateNote: '模拟校验通过：权重地址可读', createdAt: '2026-12-10T09:20:00+08:00' }],
    },
  ];

  const baseInf = { precision: 'BF16', maxConcurrency: 256, maxContext: 32768, kvCache: 'paged', gpuMemUtil: 0.9 };
  const recipes: RecipeRecord[] = [
    {
      id: 'R01', name: 'Qwen3-32B H800 混合 v1', modelId: 'M01', versionId: 'V1', source: 'preset', templateId: 'TPL-R01',
      vendor: 'NVIDIA', chipModel: 'H800', chipLabel: 'NVIDIA H800', engine: 'vLLM', engineVersion: '0.7.2',
      imageVersionId: 'IV-01', runtime: 'CUDA', runtimeVersion: '12.4', imageRef: 'harbor.mock.local/token-factory/vllm-runtime:v1.4.2-h800-cu124', topology: 'mixed', roleSpec: mixedRole(1), inference: { ...baseInf },
      status: 'published', baselineId: 'QA-01', version: 1, description: '预置混合配方，已发布并投产 L01。',
      createdAt: '2026-12-11T09:00:00+08:00', updatedAt: '2026-12-12T16:00:00+08:00',
    },
    {
      id: 'R02', name: 'Qwen3-32B 910B 混合 v1', modelId: 'M01', versionId: 'V1', source: 'custom',
      vendor: 'Ascend', chipModel: '910B', chipLabel: '昇腾 910B', engine: 'MindIE', engineVersion: '2.0.RC1',
      imageVersionId: 'IV-02', runtime: 'CANN', runtimeVersion: '8.0', imageRef: 'harbor.mock.local/token-factory/mindie-runtime:v2.0.1-910b-cann80', topology: 'mixed', roleSpec: mixedRole(1), inference: { ...baseInf, precision: 'FP16' },
      status: 'published', baselineId: 'QA-02', version: 1, description: '自定义昇腾混合配方，已发布并投产 L02。',
      createdAt: '2026-12-11T14:00:00+08:00', updatedAt: '2026-12-13T11:00:00+08:00',
    },
    {
      id: 'R03', name: 'DeepSeek-V3 H800 PD 分离 v1', modelId: 'M02', versionId: 'V1', source: 'custom',
      vendor: 'NVIDIA', chipModel: 'H800', chipLabel: 'NVIDIA H800', engine: 'vLLM', engineVersion: '0.7.2',
      imageVersionId: 'IV-01', runtime: 'CUDA', runtimeVersion: '12.4', imageRef: 'harbor.mock.local/token-factory/vllm-runtime:v1.4.2-h800-cu124', topology: 'pd', roleSpec: { pd: pdRole() },
      inference: { ...baseInf, precision: 'FP8', maxContext: 65536, maxConcurrency: 128 },
      status: 'published', baselineId: 'QA-03', version: 1, description: 'DeepSeek-V3 分离部署，1P+1D 为一个标准单元。',
      createdAt: '2026-12-14T09:00:00+08:00', updatedAt: '2026-12-15T10:00:00+08:00',
    },
    {
      id: 'R04', name: 'Qwen3-8B H800 混合 v1', modelId: 'M03', versionId: 'V1', source: 'preset', templateId: 'TPL-R04',
      vendor: 'NVIDIA', chipModel: 'H800', chipLabel: 'NVIDIA H800', engine: 'vLLM', engineVersion: '0.7.2',
      imageVersionId: 'IV-01', runtime: 'CUDA', runtimeVersion: '12.4', imageRef: 'harbor.mock.local/token-factory/vllm-runtime:v1.4.2-h800-cu124', topology: 'mixed', roleSpec: mixedRole(1),
      inference: { ...baseInf, maxConcurrency: 512, gpuMemUtil: 0.88 },
      status: 'published', baselineId: 'QA-04', version: 1, description: '预置轻量模型配方，已发布，尚未部署产线。',
      createdAt: '2026-12-11T09:30:00+08:00', updatedAt: '2026-12-12T16:30:00+08:00',
    },
    {
      id: 'R05', name: 'Qwen3-8B 910B 混合 v1', modelId: 'M03', versionId: 'V1', source: 'custom',
      vendor: 'Ascend', chipModel: '910B', chipLabel: '昇腾 910B', engine: 'MindIE', engineVersion: '2.0.RC1',
      imageVersionId: 'IV-02', runtime: 'CANN', runtimeVersion: '8.0', imageRef: 'harbor.mock.local/token-factory/mindie-runtime:v2.0.1-910b-cann80', topology: 'mixed', roleSpec: mixedRole(1), inference: { ...baseInf, precision: 'FP16' },
      status: 'draft', baselineId: null, version: 1, description: '草稿，待录入 QA 基线。',
      createdAt: '2026-12-14T15:00:00+08:00', updatedAt: '2026-12-14T15:00:00+08:00',
    },
  ];

  const mkBase = (id: string, recipe: Pick<RecipeRecord, 'id' | 'version' | 'modelId' | 'versionId' | 'topology'>, input: number, output: number, scale: BaselineRecord['testScale'], report: string, at: string): BaselineRecord => ({
    id, code: id, recipeId: recipe.id, recipeVersion: recipe.version, modelId: recipe.modelId, versionId: recipe.versionId,
    topology: recipe.topology, testScale: scale, inputThroughput: input, hitRatePct: 70, outputThroughput: output,
    loadConditions: { inputLen: 1024, outputLen: 256, concurrency: 64, cacheCondition: '模拟场景：输入 1024 / 输出 256，缓存命中率 70%' },
    qualityResult: 'pass', reportRef: report, status: 'published', testedBy: '李娜', testedAt: at,
    publishedBy: '李娜', publishedAt: at, createdAt: at, updatedAt: at,
  });
  const baselines: BaselineRecord[] = [
    mkBase('QA-01', { id: 'R01', version: 1, modelId: 'M01', versionId: 'V1', topology: 'mixed' }, 50000, 10000, { label: '1 台 8 卡', nodes: 1, cards: 8 }, 'mock://reports/QA-01.pdf', '2026-12-12T14:00:00+08:00'),
    mkBase('QA-02', { id: 'R02', version: 1, modelId: 'M01', versionId: 'V1', topology: 'mixed' }, 40000, 8000, { label: '1 台 8 卡', nodes: 1, cards: 8 }, 'mock://reports/QA-02.pdf', '2026-12-13T09:00:00+08:00'),
    mkBase('QA-03', { id: 'R03', version: 1, modelId: 'M02', versionId: 'V1', topology: 'pd' }, 60000, 12000, { label: '1P+1D 共 2 台 16 卡', nodes: 2, cards: 16, pNodes: 1, dNodes: 1 }, 'mock://reports/QA-03.pdf', '2026-12-15T08:00:00+08:00'),
    mkBase('QA-04', { id: 'R04', version: 1, modelId: 'M03', versionId: 'V1', topology: 'mixed' }, 70000, 14000, { label: '1 台 8 卡', nodes: 1, cards: 8 }, 'mock://reports/QA-04.pdf', '2026-12-12T14:30:00+08:00'),
  ];

  const lines: LineRecord[] = [
    {
      id: 'L01', name: 'L01', modelId: 'M01', versionId: 'V1', recipeId: 'R01', recipeVersion: 1, baselineId: 'QA-01',
      baselineSnapshot: { code: 'QA-01', version: 1, inputThroughput: 50000, hitRatePct: 70, outputThroughput: 10000 },
      clusterId: 'K-NV', topology: 'mixed', status: 'running',
      assignments: [
        { nodeId: 'NV-01', role: 'mixed', groupId: 'G-A' },
        { nodeId: 'NV-03', role: 'mixed', groupId: 'G-B' },
      ],
      serviceId: 'S01', standardInput: 100000, standardOutput: 20000,
      endpoints: [{ id: 'EP-L01', lineId: 'L01', url: 'mock://endpoint/L01', status: 'healthy' }],
      createdAt: T0, deployedAt: T0, stoppedAt: null, offlineAt: null, pendingScale: null, failure: null,
      scaleHistory: [{ at: T0, action: '初始投产', nodeIds: ['NV-01', 'NV-03'], detail: '2 台 16 卡，混合部署' }],
    },
    {
      id: 'L02', name: 'L02', modelId: 'M01', versionId: 'V1', recipeId: 'R02', recipeVersion: 1, baselineId: 'QA-02',
      baselineSnapshot: { code: 'QA-02', version: 1, inputThroughput: 40000, hitRatePct: 70, outputThroughput: 8000 },
      clusterId: 'K-AS', topology: 'mixed', status: 'running',
      assignments: [
        { nodeId: 'AS-01', role: 'mixed', groupId: 'G-C' },
        { nodeId: 'AS-02', role: 'mixed', groupId: 'G-C' },
      ],
      serviceId: 'S01', standardInput: 80000, standardOutput: 16000,
      endpoints: [{ id: 'EP-L02', lineId: 'L02', url: 'mock://endpoint/L02', status: 'healthy' }],
      createdAt: T0, deployedAt: T0, stoppedAt: null, offlineAt: null, pendingScale: null, failure: null,
      scaleHistory: [{ at: T0, action: '初始投产', nodeIds: ['AS-01', 'AS-02'], detail: '2 台 16 卡，混合部署' }],
    },
    {
      id: 'L03', name: 'L03', modelId: 'M02', versionId: 'V1', recipeId: 'R03', recipeVersion: 1, baselineId: 'QA-03',
      baselineSnapshot: { code: 'QA-03', version: 1, inputThroughput: 60000, hitRatePct: 70, outputThroughput: 12000 },
      clusterId: 'K-NV', topology: 'pd', status: 'running',
      assignments: [
        { nodeId: 'NV-02', role: 'prefill', groupId: 'G-A' },
        { nodeId: 'NV-04', role: 'decode', groupId: 'G-B' },
      ],
      serviceId: 'S02', standardInput: 60000, standardOutput: 12000,
      endpoints: [{ id: 'EP-L03', lineId: 'L03', url: 'mock://endpoint/L03', status: 'healthy' }],
      createdAt: T0, deployedAt: T0, stoppedAt: null, offlineAt: null, pendingScale: null, failure: null,
      scaleHistory: [{ at: T0, action: '初始投产', nodeIds: ['NV-02', 'NV-04'], detail: '1P+1D，2 台 16 卡' }],
    },
  ];

  const services: ServiceRecord[] = [
    {
      id: 'S01', name: 'qwen3-32b', displayName: 'Qwen3-32B 推理服务', callId: 'qwen3-32b',
      modelId: 'M01', versionId: 'V1', lineIds: ['L01', 'L02'], status: 'enabled',
      policy: { type: 'capacity', weights: {}, pinnedLineId: null, version: 1, updatedAt: T0 },
      gatewayUrl: 'mock://gateway/v1/qwen3-32b', description: 'Qwen3-32B 统一调用入口（演示）', createdAt: '2026-12-16T09:00:00+08:00',
    },
    {
      id: 'S02', name: 'deepseek-v3', displayName: 'DeepSeek-V3 推理服务', callId: 'deepseek-v3',
      modelId: 'M02', versionId: 'V1', lineIds: ['L03'], status: 'enabled',
      policy: { type: 'pinned', weights: {}, pinnedLineId: 'L03', version: 1, updatedAt: T0 },
      gatewayUrl: 'mock://gateway/v1/deepseek-v3', description: 'DeepSeek-V3 统一调用入口（演示）', createdAt: '2026-12-16T09:30:00+08:00',
    },
  ];

  const apps: AppRecord[] = [
    {
      id: 'A01', name: '智能客服', dept: '客服部', owner: '林晓', ownerUserId: 'u-appowner',
      description: '面向终端用户的智能客服问答', status: 'enabled', createdAt: '2026-12-16T10:00:00+08:00',
      keys: [{ id: 'KEY-A01-1', name: '演示 Key', prefix: 'tf-demo-a01', tail: 'k9f2', value: 'tf-demo-a01-7f3c9a2e-k9f2', status: 'active', createdAt: '2026-12-16T10:05:00+08:00', revealedOnce: false }],
    },
    {
      id: 'A02', name: '知识问答', dept: '产品部', owner: '周琳', ownerUserId: 'u-zhou',
      description: '面向产品资料的知识问答', status: 'enabled', createdAt: '2026-12-16T10:10:00+08:00',
      keys: [{ id: 'KEY-A02-1', name: '演示 Key', prefix: 'tf-demo-a02', tail: 'm4p7', value: 'tf-demo-a02-2b8d1c6f-m4p7', status: 'active', createdAt: '2026-12-16T10:15:00+08:00', revealedOnce: false }],
    },
    {
      id: 'A03', name: '智能办公', dept: '办公室', owner: '陈昊', ownerUserId: 'u-chen',
      description: '办公文档与会议助手', status: 'enabled', createdAt: '2026-12-16T10:20:00+08:00',
      keys: [{ id: 'KEY-A03-1', name: '演示 Key', prefix: 'tf-demo-a03', tail: 'q2x8', value: 'tf-demo-a03-9e5a3b1d-q2x8', status: 'active', createdAt: '2026-12-16T10:25:00+08:00', revealedOnce: false }],
    },
  ];

  const grants: GrantRecord[] = [
    {
      id: 'GR-A01-S01', appId: 'A01', dept: '客服部', serviceId: 'S01', mode: 'guarantee', allowBorrow: true,
      limits: { rpm: 600, tpm: 6_000_000, maxConcurrency: 64 }, status: 'active',
      validFrom: '2026-12-16T00:00:00+08:00', validTo: null, createdAt: '2026-12-16T11:00:00+08:00', updatedAt: '2026-12-16T11:00:00+08:00',
    },
    {
      id: 'GR-A02-S01', appId: 'A02', dept: '产品部', serviceId: 'S01', mode: 'guarantee', allowBorrow: false,
      limits: { rpm: 360, tpm: 3_600_000, maxConcurrency: 48 }, status: 'active',
      validFrom: '2026-12-16T00:00:00+08:00', validTo: null, createdAt: '2026-12-16T11:10:00+08:00', updatedAt: '2026-12-16T11:10:00+08:00',
    },
    {
      id: 'GR-A03-S01', appId: 'A03', dept: '办公室', serviceId: 'S01', mode: 'shared', allowBorrow: false,
      limits: { rpm: 240, tpm: 2_400_000, maxConcurrency: 32 }, status: 'active',
      validFrom: '2026-12-16T00:00:00+08:00', validTo: null, createdAt: '2026-12-16T11:20:00+08:00', updatedAt: '2026-12-16T11:20:00+08:00',
    },
    {
      id: 'GR-A03-S02', appId: 'A03', dept: '办公室', serviceId: 'S02', mode: 'shared', allowBorrow: false,
      limits: { rpm: 200, tpm: 2_400_000, maxConcurrency: 24 }, status: 'active',
      validFrom: '2026-12-16T00:00:00+08:00', validTo: null, createdAt: '2026-12-16T11:30:00+08:00', updatedAt: '2026-12-16T11:30:00+08:00',
    },
  ];

  const guarantees: GuaranteeRecord[] = [
    {
      id: 'G-01', appId: 'A01', dept: '客服部', serviceId: 'S01', grantId: 'GR-A01-S01', mode: 'guarantee',
      input: 50000, output: 10000, hitRatePct: 70, allDay: true, dailyStart: '00:00', dailyEnd: '24:00',
      startDate: '2026-12-16', endDate: null, status: 'active', allowBorrow: true, demandId: null,
      version: 1, createdAt: '2026-12-16T11:00:00+08:00', updatedAt: '2026-12-16T11:00:00+08:00',
    },
    {
      id: 'G-02', appId: 'A02', dept: '产品部', serviceId: 'S01', grantId: 'GR-A02-S01', mode: 'guarantee',
      input: 30000, output: 6000, hitRatePct: 70, allDay: true, dailyStart: '00:00', dailyEnd: '24:00',
      startDate: '2026-12-16', endDate: null, status: 'active', allowBorrow: false, demandId: null,
      version: 1, createdAt: '2026-12-16T11:10:00+08:00', updatedAt: '2026-12-16T11:10:00+08:00',
    },
  ];

  const occupancy: OccupancySegment[] = [
    { id: 'OCC-1', nodeId: 'NV-01', lineId: 'L01', role: 'mixed', start: T0, end: null },
    { id: 'OCC-2', nodeId: 'NV-03', lineId: 'L01', role: 'mixed', start: T0, end: null },
    { id: 'OCC-3', nodeId: 'NV-02', lineId: 'L03', role: 'prefill', start: T0, end: null },
    { id: 'OCC-4', nodeId: 'NV-04', lineId: 'L03', role: 'decode', start: T0, end: null },
    { id: 'OCC-5', nodeId: 'AS-01', lineId: 'L02', role: 'mixed', start: T0, end: null },
    { id: 'OCC-6', nodeId: 'AS-02', lineId: 'L02', role: 'mixed', start: T0, end: null },
  ];

  const lineBindings: LineBindingSegment[] = [
    { id: 'LB-1', lineId: 'L01', serviceId: 'S01', from: T0, to: null },
    { id: 'LB-2', lineId: 'L02', serviceId: 'S01', from: T0, to: null },
    { id: 'LB-3', lineId: 'L03', serviceId: 'S02', from: T0, to: null },
  ];

  const policyVersions: PolicyVersion[] = [
    { id: 'PV-S01-1', serviceId: 'S01', version: 1, policy: { type: 'capacity', weights: {}, pinnedLineId: null, version: 1 }, effectiveFrom: '2026-12-16T09:00:00+08:00', createdBy: '系统初始化', note: '默认按产能分配' },
    { id: 'PV-S02-1', serviceId: 'S02', version: 1, policy: { type: 'pinned', weights: {}, pinnedLineId: 'L03', version: 1 }, effectiveFrom: '2026-12-16T09:30:00+08:00', createdBy: '系统初始化', note: '指定产线 L03' },
  ];

  const sample = (id: string, dept: string, serviceId: string, lineId: string, accepted: number, success: number, input: number, hit: number, output: number): RequestRecord => ({
    id, requestNo: `SAMPLE-${id}`, traceId: `TRACE-${id}`, appId: '', dept, serviceId, lineId, endpointId: `EP-${lineId}`, endpointUrl: `mock://endpoint/${lineId}`,
    keyTail: 'sample', timestamp: `${YDAY}T12:00:00+08:00`, status: 'success', inputTokens: input, hitTokens: hit, outputTokens: output,
    usageKnown: true, firstTokenLatencyMs: 180, durationMs: 2400, policyVersion: 1, policyType: serviceId === 'S02' ? 'pinned' : 'capacity',
    routeBasis: '昨日汇总样本（已计入汇总）', authInfo: '汇总样本鉴权通过', isSample: true, inAggregate: true,
    sampleMeta: `昨日汇总样本：受理结束 ${accepted.toLocaleString()} / 成功 ${success.toLocaleString()}（含 ${(accepted - success).toLocaleString()} 条失败），展示为汇总记录；已计入昨日汇总，不重复计量。`,
  });

  const requests: RequestRecord[] = [
    sample('SA01S01', '客服部', 'S01', 'L01', 400000, 399920, 2_500_000_000, 1_750_000_000, 500_000_000),
    sample('SA02S01', '产品部', 'S01', 'L02', 250000, 249950, 1_500_000_000, 1_050_000_000, 300_000_000),
    sample('SA03S01', '办公室', 'S01', 'L02', 150000, 149970, 1_000_000_000, 700_000_000, 200_000_000),
    sample('SA03S02', '办公室', 'S02', 'L03', 200000, 199960, 2_200_000_000, 1_540_000_000, 440_000_000),
  ];

  const borrows: BorrowRecord[] = [
    {
      id: 'BR-01', lenderAppId: 'A01', lenderDept: '客服部', lenderGuaranteeId: 'G-01', borrowerAppId: 'A03', borrowerDept: '办公室', borrowerGrantId: 'GR-A03-S01',
      serviceId: 'S01', input: 10000, output: 2000, startedAt: '2027-01-02T07:00:00+08:00',
      status: 'active', reclaimStartedAt: null, returnedInput: 0, returnedOutput: 0, returnedAt: null,
    },
  ];

  const imageVersions = deepClone(IMAGE_PRESETS);
  return {
    version: 3,
    scenario: 'ops',
    clock: CLOCK_START,
    factory,
    centers: [center],
    nodes,
    clusters,
    groups,
    models,
    recipes,
    recipeTemplates: deepClone(RECIPE_TEMPLATES),
    imageVersions,
    images: deepClone(imageVersions),
    baselines,
    lines,
    services,
    apps,
    grants,
    guarantees,
    demands: [],
    requests,
    occupancy,
    lineBindings,
    policyVersions,
    borrows,
    realtimeUsage: { '客服部': { input: 20000, output: 4000, updatedAt: CLOCK_START }, A01: { input: 20000, output: 4000, updatedAt: CLOCK_START } },
    faults: { l02Fault: false, weightUnreachable: false, warmupFail: false, endpointFail: false, guaranteeRecover: false },
    alerts: [],
    users: USERS,
    audit: [
      { id: 'AUD-SEED-1', at: T0, actor: '系统初始化', actorRole: '系统', action: 'seed', actionLabel: '初始化运行中工厂', objectType: 'factory', objectId: 'F01', objectName: '杭州一厂', result: 'ok' },
      { id: 'AUD-SEED-2', at: '2026-12-16T09:00:00+08:00', actor: '综合操作员', actorRole: '管理员', action: 'service.publish', actionLabel: '发布模型服务', objectType: 'service', objectId: 'S01', objectName: 'qwen3-32b', result: 'ok' },
      { id: 'AUD-SEED-3', at: '2026-12-16T11:00:00+08:00', actor: '综合操作员', actorRole: '管理员', action: 'guarantee.create', actionLabel: '开通部门保障', objectType: 'guarantee', objectId: 'G-01', objectName: '客服部 · S01 保障', result: 'ok' },
    ],
    tasks: [],
    usageDays: {
      [YDAY]: {
        day: YDAY,
        simulated: false,
        rows: [
          { appId: '', dept: '客服部', serviceId: 'S01', accepted: 400000, success: 399920, input: 2_500_000_000, hit: 1_750_000_000, output: 500_000_000 },
          { appId: '', dept: '产品部', serviceId: 'S01', accepted: 250000, success: 249950, input: 1_500_000_000, hit: 1_050_000_000, output: 300_000_000 },
          { appId: '', dept: '办公室', serviceId: 'S01', accepted: 150000, success: 149970, input: 1_000_000_000, hit: 700_000_000, output: 200_000_000 },
          { appId: '', dept: '办公室', serviceId: 'S02', accepted: 200000, success: 199960, input: 2_200_000_000, hit: 1_540_000_000, output: 440_000_000 },
        ],
      },
    },
    deviceCatalog: DEVICE_CATALOG,
    formExamples: FORM_EXAMPLES,
    settings: {
      timezone: 'Asia/Shanghai',
      gatewayUrl: 'mock://gateway/hangzhou-f01',
      simulated: true,
      timezoneLocked: true,
      ownershipLocked: true,
      factoryNote: '演示工厂：所有数据为模拟结果，不调用真实后端。',
    },
    config: { extensionEfficiency: 1, sampleRequest: { inputTokens: 1000, hitTokens: 700, outputTokens: 200 } },
    guide: { open: true, dismissed: false, completed: {}, manualClosedScript: null },
    routeCursors: {},
    seq: { request: 0, task: 0, alert: 0, demand: 0, recipe: 0, baseline: 0, line: 0, service: 0, app: 0, grant: 0, guarantee: 0, audit: 0, center: 0, node: 0, cluster: 0, group: 0, model: 0, user: 0, key: 0, imageVersion: 2 },
    updatedAt: CLOCK_START,
  };
}

function buildFreshSeed(): V3State {
  const imageVersions = deepClone(IMAGE_PRESETS);
  return {
    version: 3,
    scenario: 'fresh',
    clock: CLOCK_START,
    factory: null,
    centers: [],
    nodes: [],
    clusters: [],
    groups: [],
    models: [],
    recipes: [],
    recipeTemplates: deepClone(RECIPE_TEMPLATES),
    imageVersions,
    images: deepClone(imageVersions),
    baselines: [],
    lines: [],
    services: [],
    apps: [],
    grants: [],
    guarantees: [],
    demands: [],
    requests: [],
    occupancy: [],
    lineBindings: [],
    policyVersions: [],
    borrows: [],
    realtimeUsage: {},
    faults: { l02Fault: false, weightUnreachable: false, warmupFail: false, endpointFail: false, guaranteeRecover: false },
    alerts: [],
    users: USERS,
    audit: [
      { id: 'AUD-FRESH-1', at: CLOCK_START, actor: '系统初始化', actorRole: '系统', action: 'seed', actionLabel: '初始化从零建厂场景', objectType: 'scenario', objectId: 'fresh', objectName: '从零建厂', result: 'ok' },
    ],
    tasks: [],
    usageDays: {},
    deviceCatalog: DEVICE_CATALOG,
    formExamples: FORM_EXAMPLES,
    settings: {
      timezone: 'Asia/Shanghai',
      gatewayUrl: 'mock://gateway',
      simulated: true,
      timezoneLocked: false,
      ownershipLocked: false,
      factoryNote: '从零建厂：仅提供身份、机型字典、配方模板与表单示例，所有业务对象由用户创建。',
    },
    config: { extensionEfficiency: 1, sampleRequest: { inputTokens: 1000, hitTokens: 700, outputTokens: 200 } },
    guide: { open: true, dismissed: false, completed: {}, manualClosedScript: null },
    routeCursors: {},
    seq: { request: 0, task: 0, alert: 0, demand: 0, recipe: 0, baseline: 0, line: 0, service: 0, app: 0, grant: 0, guarantee: 0, audit: 0, center: 0, node: 0, cluster: 0, group: 0, model: 0, user: 0, key: 0, imageVersion: 2 },
    updatedAt: CLOCK_START,
  };
}

export function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

export function createSeed(scenario: ScenarioKey): V3State {
  const seed = scenario === 'fresh' ? buildFreshSeed() : buildOpsSeed();
  syncSeq(seed);
  return seed;
}

export const OPS_YESTERDAY = YDAY;
export const OPS_TODAY = TODAY;
export const OPS_CLOCK_START = CLOCK_START;
export const OPS_LEASE_START = T0;